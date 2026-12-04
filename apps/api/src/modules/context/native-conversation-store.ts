import { createHash } from 'node:crypto';
import { koreanDay, reviewState } from '@app/shared/monitoring/domain/model';
import {
  evidenceAliases,
  evidenceClassifications,
  evidenceConversations,
  nativeEpisodeReferences,
  nativeEvidenceReferences,
  nativePhotoJobs,
} from '../../db/schema.js';
import { matchingExclusions } from '../../shared/monitoring/exclusion-rules.js';
import type { EvidenceRepository } from '../evidence/evidence.repository.js';
import { nativeConversation, nativeEpisodeId, type nativeKeywords } from './native-conversation.js';
import type { NativeEpisode } from './native-groups.js';
import type { NativeMessage } from './native-message.js';
import type { KeywordMatch, PromotionReference } from './native-promotion.js';
import { StoredContextSource } from './stored-context-source.js';
import { collectUsefulContext } from './useful-context.js';

const CONTEXT_WINDOW = 15 * 60 * 1000;

export type EvidenceTransaction = Parameters<
  Parameters<EvidenceRepository['db']['transaction']>[0]
>[0];

/** Reads up to 30 useful stored messages on each side of an anchor within 15 minutes. */
export async function loadNativeEpisode(
  tx: EvidenceTransaction,
  input: {
    anchor: NativeMessage;
    match: KeywordMatch;
    promotion?: PromotionReference;
    exclude: readonly string[];
  },
): Promise<NativeEpisode> {
  const { anchor, exclude } = input;
  const load = (direction: 'before' | 'after') =>
    collectUsefulContext({
      source: new StoredContextSource(tx, {
        roomId: anchor.roomId,
        anchorId: anchor.logId,
        direction,
        from: anchor.sortAt - CONTEXT_WINDOW,
        until: anchor.sortAt + CONTEXT_WINDOW,
        exclude,
      }),
      roomId: anchor.roomId,
      anchorId: anchor.logId,
      direction,
      cursor: null,
      additional: 30,
      budget: { maxPages: 3, maxScanned: 300 },
    });
  const before = await load('before');
  const after = await load('after');
  return {
    anchor,
    match: input.match,
    promotion: input.promotion,
    before: before.messages,
    after: after.messages,
  };
}

/**
 * Saves one grouped Kakao conversation with its unreviewed classifications.
 * Returns null when the conversation already exists, so replays never overwrite evidence.
 */
export async function storeNativeConversation(
  tx: EvidenceTransaction,
  input: {
    group: readonly NativeEpisode[];
    roomId: string;
    roomName: string;
    matchText: ReturnType<typeof nativeKeywords>;
    exclude: readonly string[];
    source: 'live' | 'manual';
  },
) {
  const { group, roomId, matchText, exclude, source } = input;
  const anchor = group[0]?.anchor;
  if (!anchor) throw Error('NATIVE_GROUP_EMPTY');
  const { detail, classifications } = nativeConversation(group, input.roomName, matchText);
  const { id } = detail.conversation;
  const [added] = await tx
    .insert(evidenceConversations)
    .values({
      sourceId: id,
      detail,
      sourceDigest: createHash('sha256').update(JSON.stringify(detail)).digest('hex'),
      active: true,
    })
    .onConflictDoNothing()
    .returning({ pk: evidenceConversations.pk });
  if (!added) return null;
  const photos = new Map(
    group
      .flatMap(({ anchor, before, after }) => [anchor, ...before, ...after])
      .filter(
        (message) =>
          [2, 27].includes(message.type) && !matchingExclusions(message.text, exclude).length,
      )
      .map((message) => [message.logId, { roomId, logId: message.logId, text: message.text }]),
  );
  if (photos.size)
    await tx
      .insert(nativePhotoJobs)
      .values([...photos.values()])
      .onConflictDoNothing();
  await tx.insert(nativeEvidenceReferences).values({
    conversationPk: added.pk,
    roomId,
    body: {
      room_id: roomId,
      anchor_log_id: anchor.logId,
      anchor_ms: detail.conversation.at,
      services: detail.conversation.targets,
      source,
      members: detail.episodes,
    },
  });
  await tx.insert(nativeEpisodeReferences).values(
    group.map(({ anchor, match, promotion }, index) => ({
      sourceId: nativeEpisodeId(anchor),
      conversationPk: added.pk,
      body: {
        kind: 'mention',
        room_id: anchor.roomId,
        anchor_log_id: anchor.logId,
        anchor_ms: anchor.sortAt,
        title: detail.episodes?.[index]?.title ?? detail.conversation.title,
        services: JSON.stringify(match.targets),
        promotion,
        source,
      },
    })),
  );
  await tx
    .insert(evidenceAliases)
    .values(
      group.map(({ anchor }) => ({ alias: nativeEpisodeId(anchor), conversationPk: added.pk })),
    );
  await tx.insert(evidenceClassifications).values(
    classifications.map((item) => ({
      conversationPk: added.pk,
      sourceId: item.id,
      target: item.target,
      label: item.label,
      reviewState: reviewState(item),
      day: koreanDay(item.at),
      occurredAt: new Date(item.at),
      body: item,
    })),
  );
  return { pk: added.pk, id };
}
