import { sharedPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  evidenceConversations,
  kakaoMessages,
  monitoringRooms,
  monitoringSettings,
  nativeEpisodeReferences,
} from '../../db/schema.js';
import { AppError } from '../../shared/errors/app-error.js';
import { nativeKeywords } from '../context/native-conversation.js';
import {
  loadNativeEpisode,
  storeNativeConversation,
} from '../context/native-conversation-store.js';
import { type NativeEpisode, nativeOrder } from '../context/native-groups.js';
import { nativeId } from '../context/native-message.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';

const kakaoId = z
  .string()
  .refine((value) => nativeId(value) === value, 'Kakao ID 형식이 아닙니다.');
const inputSchema = z.object({
  room_id: kakaoId,
  anchor_log_ids: z.array(kakaoId).min(1).max(20),
  targets: z.array(z.string().trim().min(1).max(100)).min(1).max(5),
});

/**
 * Builds a Mention conversation from stored Kakao messages that the live publisher skipped,
 * for example because no keyword matched at the time. It never moves the live checkpoint.
 */
@Injectable()
export class ManualConversations {
  constructor(private readonly evidence: EvidenceRepository) {}

  async create(raw: unknown) {
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success)
      throw new AppError(
        'INVALID_MANUAL_CONVERSATION',
        parsed.error.issues[0]?.message ?? '방, 기준 메시지, 대상을 확인해 주세요.',
        400,
      );
    const input = parsed.data;
    const anchorIds = [...new Set(input.anchor_log_ids)];
    const targets = [...new Set(input.targets)];
    const stored = await this.evidence.db.transaction(async (tx) => {
      // Same lock as the live publisher, so the two never claim one anchor concurrently.
      await tx.execute(sql`select pg_advisory_xact_lock(271823,2)`);
      const [settings] = await tx
        .select()
        .from(monitoringSettings)
        .where(eq(monitoringSettings.key, 'keywords'));
      if (!settings) throw Error('NATIVE_KEYWORD_SETTINGS_REQUIRED');
      const policy = sharedPolicy(settings.value);
      const groups = new Set(policy.keyword_groups.map(({ name }) => name));
      const unknown = targets.filter((target) => !groups.has(target));
      if (unknown.length)
        throw new AppError(
          'INVALID_TARGET',
          `키워드 설정에 없는 대상입니다: ${unknown.join(', ')}`,
        );
      const exclude = Array.isArray(settings.value.exclude_keywords)
        ? settings.value.exclude_keywords.filter((term): term is string => typeof term === 'string')
        : [];
      const [room] = await tx
        .select()
        .from(monitoringRooms)
        .where(eq(monitoringRooms.roomId, input.room_id));
      if (!room) throw new AppError('NOT_FOUND', '방을 찾지 못했습니다.', 404);
      const rows = await tx
        .select({ body: kakaoMessages.body })
        .from(kakaoMessages)
        .where(
          and(eq(kakaoMessages.roomId, input.room_id), inArray(kakaoMessages.logId, anchorIds)),
        );
      const missing = anchorIds.filter((logId) => !rows.some(({ body }) => body.logId === logId));
      if (missing.length)
        throw new AppError(
          'NOT_FOUND',
          `저장된 원본 메시지가 없습니다: ${missing.join(', ')}`,
          404,
        );
      const anchors = rows.map(({ body }) => body).sort(nativeOrder);
      if (anchors.some((anchor) => anchor.own === true))
        throw new AppError('INVALID_ANCHOR', '내가 보낸 메시지는 기준으로 쓸 수 없습니다.');
      const claimed = await tx
        .select({
          logId: sql<string>`${nativeEpisodeReferences.body}->>'anchor_log_id'`,
          conversationId: evidenceConversations.sourceId,
        })
        .from(nativeEpisodeReferences)
        .innerJoin(
          evidenceConversations,
          eq(evidenceConversations.pk, nativeEpisodeReferences.conversationPk),
        )
        .where(
          and(
            sql`${nativeEpisodeReferences.body}->>'kind' = 'mention'`,
            sql`${nativeEpisodeReferences.body}->>'room_id' = ${input.room_id}`,
            inArray(sql<string>`${nativeEpisodeReferences.body}->>'anchor_log_id'`, anchorIds),
          ),
        );
      if (claimed.length)
        throw new AppError(
          'ALREADY_PUBLISHED',
          '이미 Mention 대화에 들어간 기준 메시지가 있습니다.',
          409,
          { claimed },
        );
      const match = { keywords: [], targets };
      const group: NativeEpisode[] = [];
      for (const anchor of anchors)
        group.push(await loadNativeEpisode(tx, { anchor, match, exclude }));
      const saved = await storeNativeConversation(tx, {
        group,
        roomId: input.room_id,
        roomName: typeof room.body.name === 'string' ? room.body.name : room.roomId,
        matchText: nativeKeywords(policy),
        exclude,
        source: 'manual',
      });
      if (!saved) throw new AppError('ALREADY_PUBLISHED', '같은 대화가 이미 저장돼 있습니다.', 409);
      await tx.execute(sql`select pg_notify('mention_projection_refresh', '')`);
      return saved;
    });
    return { created: true, conversation_id: stored.id, anchors: anchorIds.length, targets };
  }
}
