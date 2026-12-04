import { sharedPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import { koreanDay } from '@app/shared/monitoring/domain/model';
import { Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { and, asc, eq, gt, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import {
  intakeEvents,
  kakaoMessages,
  monitoringRooms,
  monitoringSettings,
  nativeEpisodeReferences,
  nativeWorkerOffsets,
} from '../../db/schema.js';
import { config } from '../../shared/config/index.js';
import { SystemErrorService } from '../../shared/services/system-error.service.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';
import { nativeKeywords, nativeMatch } from './native-conversation.js';
import { loadNativeEpisode, storeNativeConversation } from './native-conversation-store.js';
import {
  GROUP_WINDOW,
  groupNativeEpisodes,
  type NativeEpisode,
  nativeOrder,
} from './native-groups.js';
import { couldBePromotionReaction, promotionReferences } from './native-promotion.js';

const CONSUMER = 'native-context-publish';
const WINDOW = 15 * 60 * 1000;

@Injectable()
export class NativeContextPublisher implements OnModuleDestroy {
  private flight?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly evidence: EvidenceRepository,
    @Optional() private readonly errors?: SystemErrorService,
  ) {}

  @Interval('kakao-context-publish', 5_000)
  tick() {
    if (
      this.stopping ||
      !config.KAKAO_CONTEXT_ENABLED ||
      config.MONITORING_EVIDENCE_BACKEND !== 'postgres'
    )
      return;
    this.flight ??= this.processBatch()
      .then(() => undefined)
      .catch((error: unknown) => this.errors?.log('native_context_publish_failed', error))
      .finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }

  async processBatch(now = Date.now()) {
    return this.evidence.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(271823,2)`);
      const [settings] = await tx
        .select()
        .from(monitoringSettings)
        .where(eq(monitoringSettings.key, 'keywords'));
      if (!settings) throw Error('NATIVE_KEYWORD_SETTINGS_REQUIRED');
      const matchText = nativeKeywords(sharedPolicy(settings.value));
      const exclude = Array.isArray(settings.value.exclude_keywords)
        ? settings.value.exclude_keywords.filter((term): term is string => typeof term === 'string')
        : [];
      await tx.insert(nativeWorkerOffsets).values({ consumer: CONSUMER }).onConflictDoNothing();
      const [checkpoint] = await tx
        .select()
        .from(nativeWorkerOffsets)
        .where(eq(nativeWorkerOffsets.consumer, CONSUMER))
        .for('update');
      if (!checkpoint) throw Error('NATIVE_CONTEXT_CHECKPOINT_REQUIRED');
      const [normalization] = await tx
        .select({ lastPk: nativeWorkerOffsets.lastPk })
        .from(nativeWorkerOffsets)
        .where(eq(nativeWorkerOffsets.consumer, 'native-normalize'));
      const [waiting] = await tx
        .select({ pk: intakeEvents.pk })
        .from(intakeEvents)
        .where(
          and(eq(intakeEvents.source, 'kakao'), gt(intakeEvents.pk, normalization?.lastPk ?? 0)),
        )
        .limit(1);
      // A normalizer backlog can contain replies needed by the current anchor.
      if (waiting) return { published: 0, lastPk: checkpoint.lastPk };
      const rows = await tx
        .select({
          body: kakaoMessages.body,
          intakePk: kakaoMessages.intakePk,
          room: monitoringRooms,
        })
        .from(kakaoMessages)
        .leftJoin(monitoringRooms, eq(monitoringRooms.roomId, kakaoMessages.roomId))
        .where(gt(kakaoMessages.intakePk, checkpoint.lastPk))
        .orderBy(asc(kakaoMessages.intakePk))
        .limit(100);
      let lastPk = checkpoint.lastPk;
      let published = 0;
      for (const { body, room, intakePk } of rows) {
        if (intakePk === null) continue;
        if (
          !room?.joined ||
          room.excluded ||
          (!nativeMatch(body, matchText, exclude) && !couldBePromotionReaction(body))
        ) {
          lastPk = intakePk;
          continue;
        }
        // Delay publication until every potential member and its follow-up can be evaluated.
        if (body.sortAt > now - GROUP_WINDOW - WINDOW) break;
        lastPk = intakePk;
        const sortTime = sql<number>`((${kakaoMessages.body}->>'sortAt')::bigint)`;
        const neighborhood = (
          await tx
            .select({ body: kakaoMessages.body })
            .from(kakaoMessages)
            .where(
              and(
                eq(kakaoMessages.roomId, body.roomId),
                isNotNull(kakaoMessages.intakePk),
                gte(sortTime, body.sortAt - GROUP_WINDOW),
                lte(sortTime, body.sortAt + GROUP_WINDOW),
              ),
            )
            .orderBy(asc(kakaoMessages.orderId))
        ).map((record) => record.body);
        const promotions = promotionReferences(neighborhood, exclude, matchText);
        const possible = neighborhood.flatMap((message) => {
          if (
            nativeOrder(message, body) < 0 ||
            koreanDay(message.sortAt) !== koreanDay(body.sortAt)
          )
            return [];
          const promotion = promotions.get(message.logId);
          const match = nativeMatch(message, matchText, exclude) ?? promotion;
          return match ? [{ message, match, promotion }] : [];
        });
        if (!possible.some(({ message }) => message.logId === body.logId)) continue;
        const claimed = new Set(
          (
            await tx
              .select({ logId: sql<string>`${nativeEpisodeReferences.body}->>'anchor_log_id'` })
              .from(nativeEpisodeReferences)
              .where(
                and(
                  sql`${nativeEpisodeReferences.body}->>'kind' = 'mention'`,
                  sql`${nativeEpisodeReferences.body}->>'room_id' = ${body.roomId}`,
                  inArray(
                    sql<string>`${nativeEpisodeReferences.body}->>'anchor_log_id'`,
                    possible.map(({ message }) => message.logId),
                  ),
                ),
              )
          ).map(({ logId }) => logId),
        );
        if (claimed.has(body.logId)) continue;
        const unclaimed = possible.filter(({ message }) => !claimed.has(message.logId));
        const episodes: NativeEpisode[] = [];
        for (const { message, match, promotion } of unclaimed)
          episodes.push(
            await loadNativeEpisode(tx, { anchor: message, match, promotion, exclude }),
          );
        const group = groupNativeEpisodes(episodes).find((members) =>
          members.some(({ anchor }) => anchor.logId === body.logId),
        );
        if (!group) throw Error('NATIVE_GROUP_MISSING');
        const roomName = typeof room.body.name === 'string' ? room.body.name : room.roomId;
        const stored = await storeNativeConversation(tx, {
          group,
          roomId: body.roomId,
          roomName,
          matchText,
          exclude,
          source: 'live',
        });
        // Live replay must never overwrite evidence or human corrections.
        if (!stored) continue;
        published++;
      }
      if (lastPk !== checkpoint.lastPk)
        await tx
          .update(nativeWorkerOffsets)
          .set({ lastPk })
          .where(eq(nativeWorkerOffsets.pk, checkpoint.pk));
      if (published) await tx.execute(sql`select pg_notify('mention_projection_refresh', '')`);
      return { published, lastPk };
    });
  }

  async onModuleDestroy() {
    this.stopping = true;
    await this.flight;
  }
}
