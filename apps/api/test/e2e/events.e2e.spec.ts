import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/client.js';
import {
  evidenceClassifications,
  evidenceConversations,
  forumPosts,
  intakeGaps,
  kakaoMessages,
  monitoringRooms,
  nativeEvidenceReferences,
} from '../../src/db/schema.js';
import { EvidenceRepository } from '../../src/modules/evidence/evidence.repository.js';
import { EventOpinions } from '../../src/modules/monitoring/event-opinions.js';
import { EventSettingsRepository } from '../../src/modules/settings/event-settings.repository.js';
import { KeywordSettingsRepository } from '../../src/modules/settings/keyword-settings.repository.js';
import { config } from '../../src/shared/config/index.js';

// Every record below is synthetic.
const policy = {
  version: 1,
  keywords: ['APL', '포커룰루'],
  keyword_groups: [
    { id: 'apl', name: 'APL', kind: 'event', keywords: ['APL'] },
    { id: 'lulu', name: '포커룰루', kind: 'service', keywords: ['포커룰루'] },
  ],
  sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
};
const definitions = {
  series: [
    {
      id: 'synthetic',
      name: '합성 대회',
      targets: ['APL', '포커룰루'],
      occurrences: [
        { id: 'first', name: '합성 1회', start: '2026-11-01', end: '2026-11-02' },
        { id: 'second', name: '합성 2회', start: '2026-11-10', end: '2026-11-12' },
      ],
    },
  ],
  collectedFrom: { kakao: '2026-11-05', pokergosu: '2026-11-06' },
};
const at = (stamp: string) => new Date(`${stamp}+09:00`);

describe('event phase opinions on PostgreSQL', () => {
  let container: StartedPostgreSqlContainer,
    evidence: EvidenceRepository,
    keywords: KeywordSettingsRepository,
    events: EventSettingsRepository,
    opinions: EventOpinions;
  const previous = config.DATABASE_URL;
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
    keywords = new KeywordSettingsRepository();
    events = new EventSettingsRepository();
    opinions = new EventOpinions(evidence, events, keywords);
    await keywords.importSnapshot({
      keyword_policy: policy,
      keyword_policy_token: 'synthetic-token',
      exclude_keywords: [],
    });
    const db = evidence.db;
    await db.insert(monitoringRooms).values([
      { roomId: '101', body: { name: '합성방1' }, metrics: {}, excluded: false, joined: true },
      { roomId: '109', body: { name: '제외방' }, metrics: {}, excluded: true, joined: true },
    ]);
    const messages: [string, string][] = [
      ['101', '2026-11-04T12:00:00'],
      ...Array.from({ length: 3 }, () => ['101', '2026-11-05T09:00:00'] as [string, string]),
      ...Array.from({ length: 2 }, () => ['101', '2026-11-06T23:59:59'] as [string, string]),
      ...Array.from({ length: 5 }, () => ['109', '2026-11-06T10:00:00'] as [string, string]),
      ...Array.from({ length: 4 }, () => ['102', '2026-11-11T00:00:00'] as [string, string]),
    ];
    await db.insert(kakaoMessages).values(
      messages.map(([roomId, stamp], index) => ({
        roomId,
        logId: String(1000 + index),
        orderId: String(1000 + index),
        body: { sortAt: at(stamp).getTime(), text: '합성' } as never,
      })),
    );
    const conversation = async (id: string, roomId: string, room: string) => {
      const [row] = await db
        .insert(evidenceConversations)
        .values({
          active: true,
          sourceId: id,
          detail: { conversation: { room, keywords: {} }, messages: [] } as never,
          sourceDigest: 'a'.repeat(64),
        })
        .returning({ pk: evidenceConversations.pk });
      if (!row) throw Error('insert failed');
      await db
        .insert(nativeEvidenceReferences)
        .values({ conversationPk: row.pk, roomId, body: {} });
      return row.pk;
    };
    const judge = async (
      pk: number,
      sourceId: string,
      target: string,
      label: string,
      stamp: string,
      body: Record<string, unknown>,
    ) =>
      db.insert(evidenceClassifications).values({
        conversationPk: pk,
        sourceId,
        target,
        label,
        reviewState: label === 'unreviewed' ? 'unclassified' : 'classified',
        day: stamp.slice(0, 10),
        occurredAt: at(stamp),
        body: { label, summary: `${label} 요지`, ...body } as never,
      });
    const c1 = await conversation('c1', '101', '합성방1');
    const c2 = await conversation('c2', '101', '합성방1');
    const c3 = await conversation('c3', '102', '합성방2');
    const c4 = await conversation('c4', '102', '합성방2');
    const c5 = await conversation('c5', '101', '합성방1');
    const c6 = await conversation('c6', '102', '합성방2');
    await judge(c1, 'c1', 'APL', 'negative', '2026-11-04T10:00:00', { origin: 'ai' });
    await judge(c2, 'c2', 'APL', 'negative', '2026-11-06T09:00:00', { origin: 'human' });
    await judge(c2, 'c2', '포커룰루', 'positive', '2026-11-06T09:00:00', { origin: 'ai' });
    await judge(c3, 'c3', 'APL', 'unreviewed', '2026-11-07T09:00:00', { origin: null });
    await judge(c4, 'c4', 'APL', 'positive', '2026-11-08T09:00:00', { origin: 'ai', stale: true });
    await judge(c5, 'c5', 'APL', 'excluded', '2026-11-11T09:00:00', { origin: 'ai' });
    await judge(c6, 'c6', 'APL', 'mixed', '2026-11-11T08:00:00', {
      origin: 'ai',
      aspect: 'operation',
    });
    const post = (
      id: string,
      publishedAt: string,
      label: string,
      origin: string,
      aspect?: string,
    ) => ({
      sourceId: id,
      orderId: id,
      detail: { post: { id, publishedAt } } as never,
      evaluations: [
        { target: 'APL', targetId: 'apl', label, origin, stale: false, summary: '합성', aspect },
      ] as never,
      keywords: ['APL'],
      matched: true,
      searchText: '합성',
      checkedDay: '2026-11-06',
    });
    await db
      .insert(forumPosts)
      .values([
        post('9001', '2026.11.05 10:00:00', 'negative', 'ai'),
        post('9002', '2026.11.07 12:00:00', 'negative', 'human', 'operation'),
        post('9003', '2026.11.14 12:00:00', 'neutral', 'ai'),
      ]);
    await db.insert(intakeGaps).values({
      consumer: 'synthetic',
      ownerInstance: 'synthetic',
      cursor: 'synthetic:1',
      reason: 'owner_boundary',
      createdAt: at('2026-11-11T03:00:00'),
    });
  }, 120000);
  afterAll(async () => {
    await evidence?.close();
    await keywords?.close();
    await events?.close();
    config.DATABASE_URL = previous;
    await container?.stop();
  });

  it('reads the code default until a definition is saved, then guards saves by revision', async () => {
    const list = await opinions.list(at('2026-12-21T12:00:00'));
    expect(list).toMatchObject({ stored: 'default', revision: 0 });
    expect(list.series[0]?.occurrences.at(-1)?.phases.before).toEqual({
      key: 'before',
      from: '2026-10-26',
      to: '2026-12-22',
    });
    await expect(
      opinions.save({
        revision: 0,
        definitions: {
          ...definitions,
          series: [{ ...definitions.series[0], targets: ['없는대상'] }],
        },
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_EVENT_TARGET' });
    expect(await opinions.save({ revision: 0, definitions })).toEqual({ ok: true, revision: 1 });
    await expect(opinions.save({ revision: 0, definitions })).rejects.toMatchObject({
      code: 'EVENT_SETTINGS_CONFLICT',
    });
    expect(await events.read()).toMatchObject({ stored: 'saved', revision: 1 });
  });

  it('counts each phase only on collected days, keeping human, stale and uncounted apart', async () => {
    const read = await opinions.read('synthetic', 'second', at('2026-11-15T12:00:00'));
    const [before, during, after] = read.phases;
    expect(before).toMatchObject({ key: 'before', from: '2026-11-03', to: '2026-11-09', days: 7 });
    expect(before?.sources.kakao).toMatchObject({
      collectedDays: 2,
      uncounted: 1,
      window: { dataFrom: '2026-11-05', dataDays: 5, missingDays: 2 },
    });
    expect(before?.sources.pokergosu).toMatchObject({ uncounted: 1, collectedDays: 1 });
    // The excluded room's five messages and the pre-collection message stay out.
    expect(before?.messages).toBe(5);
    const apl = before?.targets.find(({ name }) => name === 'APL');
    expect(apl?.kakao).toMatchObject({
      total: 3,
      opinions: 3,
      stale: 1,
      counts: { negative: 1, unreviewed: 2, positive: 0 },
      human: { negative: 1 },
    });
    expect(apl?.kakao.completion).toBeCloseTo(1 / 3);
    expect(apl?.pokergosu).toMatchObject({
      total: 1,
      counts: { negative: 1 },
      human: { negative: 1 },
    });
    expect(apl?.all).toMatchObject({ total: 4, counts: { negative: 2, unreviewed: 2 } });
    expect(apl?.perDay.kakao).toBe(1.5);
    expect(apl?.per10kMessages).toBe(6000);
    expect(
      before?.rooms.map(({ room, total, negative, positive }) => [room, total, negative, positive]),
    ).toEqual([
      ['합성방1', 1, 1, 1],
      ['합성방2', 2, 0, 0],
      ['포커고수', 1, 1, 0],
    ]);
    expect(before?.records.map(({ id, label }) => `${id}:${label}`)).toEqual([
      '9002:negative',
      'c2:negative',
      'c2:positive',
      'c4:unreviewed',
      'c3:unreviewed',
    ]);

    expect(during).toMatchObject({ status: 'past', days: 3, recordTotal: 1, messages: 4 });
    expect(during?.targets[0]?.kakao.counts).toMatchObject({ excluded: 1, mixed: 1 });
    expect(during?.targets[0]?.kakao.completion).toBe(1);
    expect(during?.targets[0]?.aspects).toEqual([
      { aspect: 'operation', negative: 0, mixed: 1, positive: 0 },
    ]);
    expect(during?.gaps).toHaveLength(1);

    expect(after).toMatchObject({ status: 'ongoing', from: '2026-11-13', to: '2026-11-15' });
    expect(after?.targets[0]?.pokergosu.counts.neutral).toBe(1);

    expect(read.days).toHaveLength(13);
    expect(read.days[0]).toMatchObject({ day: '2026-11-03', phase: 'before', messages: null });
    expect(read.days.find(({ day }) => day === '2026-11-05')).toMatchObject({
      messages: 3,
      forumPosts: null,
    });
    expect(read.rules.some((rule) => rule.includes('합성 1회'))).toBe(true);
    expect(read.unknownTargets).toEqual([]);
  });

  it('answers 404 for an occurrence that is not defined', async () => {
    await expect(opinions.read('synthetic', 'third')).rejects.toMatchObject({ statusCode: 404 });
  });
});
