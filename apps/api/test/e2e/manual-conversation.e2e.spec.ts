import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/client.js';
import {
  kakaoMessages,
  monitoringRooms,
  monitoringSettings,
  nativeEvidenceReferences,
  nativeWorkerOffsets,
} from '../../src/db/schema.js';
import { EvidenceRepository } from '../../src/modules/evidence/evidence.repository.js';
import { ManualConversations } from '../../src/modules/monitoring/manual-conversations.js';
import { config } from '../../src/shared/config/index.js';

describe('manual conversations from stored Kakao messages', () => {
  let container: StartedPostgreSqlContainer, evidence: EvidenceRepository;
  const prior = config.DATABASE_URL;
  const roomId = '81234';
  const at = Date.parse('2026-11-29T06:00:00Z');
  const message = (logId: string, text: string, offset: number, extra = {}) => {
    const sortAt = at + offset * 60_000;
    return {
      roomId,
      logId,
      orderId: logId,
      intakePk: null,
      body: {
        roomId,
        logId,
        authorId: String(100 + (offset % 3)),
        authorName: `합성 참가자 ${offset % 3}`,
        text,
        type: 1,
        own: false,
        sentAt: new Date(sortAt).toISOString(),
        observedAt: new Date(sortAt).toISOString(),
        sortAt,
        timeSource: 'native' as const,
        prevId: null,
        replyTo: null,
        wireStatus: 'verified' as const,
        source: 'live' as const,
        ...extra,
      },
    };
  };
  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    config.DATABASE_URL = container.getConnectionUri();
    const c = createDatabase(config.DATABASE_URL, true);
    try {
      await migrate(c.db, { migrationsFolder: path.resolve('drizzle') });
    } finally {
      await c.pool.end();
    }
    evidence = new EvidenceRepository();
    await evidence.db.insert(monitoringSettings).values({
      key: 'keywords',
      value: {
        keywords: ['합성룰루'],
        keyword_groups: [
          { id: 'synthetic', name: '합성서비스', kind: 'service', keywords: ['합성룰루'] },
        ],
        exclude_keywords: [],
      },
    });
    await evidence.db.insert(monitoringRooms).values({
      roomId,
      body: { name: '합성 방' },
      metrics: {},
      excluded: false,
      joined: true,
      snapshotId: randomUUID(),
    });
    await evidence.db
      .insert(kakaoMessages)
      .values([
        message('9001', '오늘 저녁 일정 확인했어요', 0),
        message('9002', '이제 공장 슬슬 돌려도 될듯', 1),
        message('9003', '점수 하루만에 많이 올랐네요', 2),
        message('9004', '다들 같은 방에 모여 있어요', 3),
        message('9005', '내가 보낸 합성 메시지', 4, { own: true }),
      ]);
  }, 120000);
  afterAll(async () => {
    await evidence?.close();
    config.DATABASE_URL = prior;
    await container?.stop();
  });

  it('saves an unreviewed conversation without moving the live checkpoint', async () => {
    const manual = new ManualConversations(evidence);
    const result = await manual.create({
      room_id: roomId,
      anchor_log_ids: ['9002', '9003'],
      targets: ['합성서비스'],
    });
    expect(result).toMatchObject({ created: true, anchors: 2, targets: ['합성서비스'] });
    const detail = await evidence.detail(result.conversation_id);
    expect(detail.conversation.room).toBe('합성 방');
    expect(detail.conversation.targets).toEqual(['합성서비스']);
    expect(detail.messages.filter((row) => row.anchor).map((row) => row.id)).toEqual([
      '9002',
      '9003',
    ]);
    expect(detail.messages.map((row) => row.id)).toContain('9001');
    expect((await evidence.options(result.conversation_id))[0]?.label).toBe('unreviewed');
    const [reference] = await evidence.db
      .select({ body: nativeEvidenceReferences.body })
      .from(nativeEvidenceReferences)
      .where(eq(nativeEvidenceReferences.roomId, roomId));
    expect(reference?.body.source).toBe('manual');
    const offsets = await evidence.db
      .select()
      .from(nativeWorkerOffsets)
      .where(eq(nativeWorkerOffsets.consumer, 'native-context-publish'));
    expect(offsets).toEqual([]);
  });

  it('refuses anchors already in a conversation, unknown targets and own messages', async () => {
    const manual = new ManualConversations(evidence);
    await expect(
      manual.create({ room_id: roomId, anchor_log_ids: ['9003', '9004'], targets: ['합성서비스'] }),
    ).rejects.toMatchObject({ code: 'ALREADY_PUBLISHED', statusCode: 409 });
    await expect(
      manual.create({ room_id: roomId, anchor_log_ids: ['9004'], targets: ['없는대상'] }),
    ).rejects.toMatchObject({ code: 'INVALID_TARGET' });
    await expect(
      manual.create({ room_id: roomId, anchor_log_ids: ['9005'], targets: ['합성서비스'] }),
    ).rejects.toMatchObject({ code: 'INVALID_ANCHOR' });
    await expect(
      manual.create({ room_id: roomId, anchor_log_ids: ['9999'], targets: ['합성서비스'] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const [{ count }] = (
      await evidence.db.execute(sql`select count(*)::int as count from evidence_conversations`)
    ).rows as [{ count: number }];
    expect(count).toBe(1);
  });
});
