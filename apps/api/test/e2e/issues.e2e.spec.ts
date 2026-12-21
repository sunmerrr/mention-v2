import path from 'node:path';
import {
  issueBriefing,
  issueTableRows,
  sourceLabel,
} from '@app/shared/monitoring/domain/issue-report';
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
import { IssueOpinions } from '../../src/modules/monitoring/issue-opinions.js';
import {
  defaultIssueSourceReaders,
  type IssueRow,
  type IssueSourceReader,
} from '../../src/modules/monitoring/issue-sources.js';
import { IssueSettingsRepository } from '../../src/modules/settings/issue-settings.repository.js';
import { KeywordSettingsRepository } from '../../src/modules/settings/keyword-settings.repository.js';
import { config } from '../../src/shared/config/index.js';

// Every record below is synthetic.
const policy = {
  version: 1,
  keywords: ['APL', '포커룰루', '팀전', '길드', '소예'],
  keyword_groups: [
    { id: 'apl', name: 'APL', kind: 'event', keywords: ['APL'] },
    { id: 'lulu', name: '포커룰루', kind: 'service', keywords: ['포커룰루', '팀전', '길드'] },
    { id: 'sent', name: 'SENT', kind: 'person', keywords: ['소예'] },
  ],
  sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
};
const team = {
  kind: 'period' as const,
  targets: ['포커룰루'],
  start: '2026-11-08',
  end: null,
  keywords: ['팀전'],
  query: '',
  compare: true,
};
const definitions = {
  issues: [
    {
      id: 'second-issue',
      kind: 'tournament' as const,
      name: '합성 2회 이슈',
      targets: ['APL', '포커룰루'],
      series: 'synthetic',
      occurrence: 'second',
    },
    { ...team, id: 'team', name: '합성 팀전' },
    { ...team, id: 'team-q', name: '합성 팀전 검색', query: '몰아', compare: false },
    { ...team, id: 'old', name: '수집 전 이슈', start: '2026-10-01', end: '2026-10-20' },
    // No targets: every keyword group of the policy, however many there are.
    {
      ...team,
      id: 'all-groups',
      name: '모든 그룹',
      targets: [],
      keywords: [],
      compare: false,
    },
  ],
  series: [
    {
      id: 'synthetic',
      name: '합성 대회',
      occurrences: [
        { id: 'first', name: '합성 1회', start: '2026-11-01', end: '2026-11-02' },
        { id: 'second', name: '합성 2회', start: '2026-11-10', end: '2026-11-12' },
      ],
    },
  ],
  sources: [
    {
      id: 'kakao',
      name: '카톡',
      short: '카톡',
      unit: '메시지',
      detail: '/conversations/',
      collectedFrom: '2026-11-05',
    },
    {
      id: 'pokergosu',
      name: '포커고수',
      short: '포고',
      unit: '글',
      detail: '/posts/',
      collectedFrom: '2026-11-06',
    },
  ],
};
const at = (stamp: string) => new Date(`${stamp}+09:00`);

describe('issue opinions on PostgreSQL', () => {
  let container: StartedPostgreSqlContainer,
    evidence: EvidenceRepository,
    keywords: KeywordSettingsRepository,
    issues: IssueSettingsRepository,
    opinions: IssueOpinions;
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
    issues = new IssueSettingsRepository();
    opinions = new IssueOpinions(evidence, issues, keywords);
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
    const conversation = async (
      id: string,
      roomId: string,
      room: string,
      words: string[] = [],
      text = '합성',
    ) => {
      const [row] = await db
        .insert(evidenceConversations)
        .values({
          active: true,
          sourceId: id,
          detail: {
            conversation: { room, keywords: Object.fromEntries(words.map((word) => [word, 1])) },
            messages: [{ text }],
          } as never,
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
    // Team-play conversations: only the ones that matched 팀전 belong to the period issues.
    const c7 = await conversation('c7', '101', '합성방1', ['팀전'], '같은 팀끼리 칩 몰아주기');
    const c8 = await conversation('c8', '102', '합성방2', ['팀전', '포커룰루']);
    const c9 = await conversation('c9', '101', '합성방1', ['길드']);
    const c10 = await conversation('c10', '102', '합성방2', ['팀전']);
    await judge(c7, 'c7', '포커룰루', 'negative', '2026-11-09T21:00:00', {
      origin: 'ai',
      aspect: 'fairness',
      strength: 'strong',
    });
    await judge(c8, 'c8', '포커룰루', 'excluded', '2026-11-10T15:00:00', { origin: 'ai' });
    await judge(c9, 'c9', '포커룰루', 'negative', '2026-11-09T12:00:00', {
      origin: 'ai',
      aspect: 'reward',
    });
    await judge(c10, 'c10', '포커룰루', 'neutral', '2026-11-06T12:00:00', { origin: 'ai' });
    const post = (
      id: string,
      publishedAt: string,
      label: string,
      origin: string,
      aspect?: string,
      target = 'APL',
      words = ['APL'],
    ) => ({
      sourceId: id,
      orderId: id,
      detail: { post: { id, publishedAt } } as never,
      evaluations: [
        { target, targetId: target, label, origin, stale: false, summary: '합성', aspect },
      ] as never,
      keywords: words,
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
        post('9004', '2026.11.09 08:00:00', 'negative', 'human', 'fairness', '포커룰루', ['팀전']),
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
    await issues?.close();
    config.DATABASE_URL = previous;
    await container?.stop();
  });

  it('reads the code default until a definition is saved, then guards saves by revision', async () => {
    const list = await opinions.list(at('2026-12-21T12:00:00'));
    expect(list).toMatchObject({ stored: 'default', revision: 0, hidden: [] });
    expect(list.issues.map(({ id, kind }) => `${id}:${kind}`)).toEqual([
      'apl-winter-games-2026:tournament',
      'team-abuse:period',
    ]);
    expect(list.issues[0]?.tournament?.phases.before).toEqual({
      key: 'before',
      from: '2026-10-26',
      to: '2026-12-22',
    });
    expect(list.issues[1]?.period).toMatchObject({ keywords: ['팀전', '길드', '수집'], end: null });
    await expect(
      opinions.save({
        revision: 0,
        definitions: {
          ...definitions,
          issues: [{ ...definitions.issues[1], targets: ['없는대상'] }],
        },
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_ISSUE_TARGET' });
    expect(await opinions.save({ revision: 0, definitions })).toEqual({ ok: true, revision: 1 });
    await expect(opinions.save({ revision: 0, definitions })).rejects.toMatchObject({
      code: 'ISSUE_SETTINGS_CONFLICT',
    });
    expect(await issues.read()).toMatchObject({ stored: 'saved', revision: 1 });
    const saved = await opinions.list(at('2026-11-15T12:00:00'));
    expect(saved.issues.map(({ id }) => id)).toEqual([
      'second-issue',
      'team',
      'team-q',
      'all-groups',
    ]);
    expect(saved.issues.at(-1)).toMatchObject({
      allTargets: true,
      targets: ['APL', '포커룰루', 'SENT'],
    });
    expect(saved.hidden).toEqual([
      { id: 'old', name: '수집 전 이슈', from: '2026-10-01', to: '2026-10-20' },
    ]);
    expect(await opinions.findTournament('synthetic', 'second')).toBe('second-issue');
    expect(await opinions.findTournament('synthetic', 'first')).toBeUndefined();
  });

  it('counts each phase only on collected days, keeping human, stale and uncounted apart', async () => {
    const read = await opinions.read('second-issue', at('2026-11-15T12:00:00'));
    const [before, during, after] = read.phases;
    expect(before).toMatchObject({ key: 'before', from: '2026-11-03', to: '2026-11-09', days: 7 });
    expect(before?.sources.kakao).toMatchObject({
      collectedDays: 2,
      uncounted: 1,
      window: { dataFrom: '2026-11-05', dataDays: 5, missingDays: 2 },
    });
    // Posts on 11/07 and 11/09 (the team-play post) make two collected days.
    expect(before?.sources.pokergosu).toMatchObject({ uncounted: 1, collectedDays: 2 });
    // The excluded room's five messages and the pre-collection message stay out.
    expect(before?.volume.kakao).toBe(5);
    const apl = before?.targets.find(({ name }) => name === 'APL');
    expect(apl?.bySource.kakao).toMatchObject({
      total: 3,
      opinions: 3,
      stale: 1,
      counts: { negative: 1, unreviewed: 2, positive: 0 },
      human: { negative: 1 },
    });
    expect(apl?.bySource.kakao?.completion).toBeCloseTo(1 / 3);
    expect(apl?.bySource.pokergosu).toMatchObject({
      total: 1,
      counts: { negative: 1 },
      human: { negative: 1 },
    });
    expect(apl?.all).toMatchObject({ total: 4, counts: { negative: 2, unreviewed: 2 } });
    expect(apl?.perDay.kakao).toBe(1.5);
    expect(apl?.per10k.kakao).toBe(6000);
    expect(
      before?.rooms.map(({ room, total, negative, positive }) => [room, total, negative, positive]),
    ).toEqual([
      ['합성방1', 3, 3, 1],
      ['합성방2', 3, 0, 0],
      ['포커고수', 2, 2, 0],
    ]);
    // Clear opinions, then fairness, then newest; a tournament never lists excluded records.
    expect(before?.records.map(({ id, label }) => `${id}:${label}`)).toEqual([
      'c7:negative',
      '9004:negative',
      'c9:negative',
      '9002:negative',
      'c2:negative',
      'c2:positive',
      'c10:neutral',
      'c4:unreviewed',
      'c3:unreviewed',
    ]);

    expect(during).toMatchObject({ status: 'past', days: 3, recordTotal: 1 });
    expect(during?.volume).toEqual({ kakao: 4, pokergosu: 0 });
    expect(during?.targets[0]?.bySource.kakao?.counts).toMatchObject({ excluded: 1, mixed: 1 });
    expect(during?.targets[0]?.bySource.kakao?.completion).toBe(1);
    expect(during?.targets[0]?.aspects).toEqual([
      { aspect: 'operation', negative: 0, strongNegative: 0, mixed: 1, positive: 0 },
    ]);
    expect(during?.gaps).toHaveLength(1);

    expect(after).toMatchObject({ status: 'ongoing', from: '2026-11-13', to: '2026-11-15' });
    expect(after?.targets[0]?.bySource.pokergosu?.counts.neutral).toBe(1);

    expect(read.days).toHaveLength(13);
    expect(read.days[0]).toMatchObject({
      day: '2026-11-03',
      phase: 'before',
      volume: { kakao: null, pokergosu: null },
    });
    expect(read.days.find(({ day }) => day === '2026-11-05')).toMatchObject({
      volume: { kakao: 3, pokergosu: null },
    });
    expect(read.rules.some((rule) => rule.includes('합성 1회'))).toBe(true);
    expect(read.unknownTargets).toEqual([]);
  });

  it('reads a period issue only through its sub-keywords, with a comparison before it', async () => {
    const read = await opinions.read('team', at('2026-11-15T12:00:00'));
    expect(read.issue).toMatchObject({ kind: 'period', from: '2026-11-08', to: null });
    expect(read.previous).toBeNull();
    expect(read.unknownKeywords).toEqual([]);
    const [baseline, period] = read.phases;
    // 11/08..11/15 is 8 days, so the comparison is 10/31..11/07.
    expect(baseline).toMatchObject({ key: 'baseline', from: '2026-10-31', to: '2026-11-07' });
    expect(baseline?.sources.kakao.window).toMatchObject({
      dataFrom: '2026-11-05',
      missingDays: 5,
    });
    expect(baseline?.targets[0]?.all).toMatchObject({ total: 1, counts: { neutral: 1 } });
    expect(period).toMatchObject({ key: 'period', from: '2026-11-08', to: '2026-11-15', days: 8 });
    const lulu = period?.targets[0];
    // c9 matched only 길드 and c2 matched nothing, so neither counts.
    expect(lulu?.bySource.kakao).toMatchObject({
      total: 2,
      opinions: 1,
      counts: { negative: 1, excluded: 1 },
      completion: 1,
    });
    expect(lulu?.bySource.pokergosu).toMatchObject({ total: 1, human: { negative: 1 } });
    expect(lulu?.aspects).toEqual([
      { aspect: 'fairness', negative: 2, strongNegative: 1, mixed: 0, positive: 0 },
    ]);
    expect(period?.rooms.map(({ room, total }) => `${room}:${total}`)).toEqual([
      '포커고수:1',
      '합성방1:1',
    ]);
    // The excluded record is listed last as evidence but never counted as an opinion.
    expect(
      period?.records.map(({ id, label, matched }) => `${id}:${label}:${matched.join('')}`),
    ).toEqual(['c7:negative:팀전', '9004:negative:팀전', 'c8:excluded:팀전']);
    expect(period?.records[0]).toMatchObject({ strength: 'strong', aspect: 'fairness' });
    expect(read.days.map(({ phase }) => phase)).toContain('baseline');
    expect(read.rules.some((rule) => rule.includes('하위 키워드(팀전)'))).toBe(true);
  });

  it('narrows a period issue further by search words in the messages', async () => {
    const read = await opinions.read('team-q', at('2026-11-15T12:00:00'));
    expect(read.phases.map(({ key }) => key)).toEqual(['period']);
    expect(read.phases[0]?.records.map(({ id }) => id)).toEqual(['c7']);
  });

  it('reads a third source through its reader alone, with nothing named in code', async () => {
    // A synthetic source that only exists in this test: its settings entry and its reader.
    const row = (id: string, day: string, label: string, extra: Partial<IssueRow> = {}) => ({
      source: 'discord',
      id,
      target: '포커룰루',
      label,
      day,
      at: at(`${day}T12:00:00`).getTime(),
      aspect: null,
      strength: null,
      summary: `${id} 요지 팀전`,
      origin: 'ai',
      stale: false,
      roomId: null,
      room: '합성 디스코드',
      words: ['팀전'],
      hit: true,
      ...extra,
    });
    const discordRows: IssueRow[] = [
      row('d1', '2026-11-10', 'negative', { aspect: 'fairness', strength: 'strong' }),
      row('d2', '2026-11-11', 'positive'),
      row('d0', '2026-11-07', 'negative'),
    ];
    const volume: Record<string, number> = { '2026-11-09': 10, '2026-11-10': 30, '2026-11-11': 0 };
    const discord: IssueSourceReader = {
      id: 'discord',
      rows: async ({ from, to }) => discordRows.filter(({ day }) => day >= from && day <= to),
      volume: async (from, to) =>
        new Map(Object.entries(volume).filter(([day]) => day >= from && day <= to)),
    };
    const three = {
      ...definitions,
      sources: [
        ...definitions.sources,
        {
          id: 'discord',
          name: '디스코드',
          short: '디코',
          unit: '메시지',
          detail: '/discord/',
          collectedFrom: '2026-11-09',
        },
      ],
    };
    const reader = new IssueOpinions(
      evidence,
      {
        read: async () => ({ definitions: three, revision: 1, stored: 'saved' as const }),
        save: async () => ({ ok: true, revision: 2 }),
      },
      keywords,
      [...defaultIssueSourceReaders(evidence.db), discord],
    );
    const list = await reader.list(at('2026-11-15T12:00:00'));
    expect(list.sources.map(({ id }) => id)).toEqual(['kakao', 'pokergosu', 'discord']);
    const read = await reader.read('team', at('2026-11-15T12:00:00'));
    expect(read.sources.map(({ id }) => id)).toEqual(['kakao', 'pokergosu', 'discord']);
    const [baseline, period] = read.phases;
    // d0 is dated before the source was collected: noted, never counted.
    expect(baseline?.sources.discord).toMatchObject({ uncounted: 1, collectedDays: 0 });
    expect(period?.sources.discord).toMatchObject({ collectedDays: 2, uncounted: 0 });
    expect(period?.volume.discord).toBe(40);
    const lulu = period?.targets[0];
    expect(lulu?.bySource.discord).toMatchObject({
      total: 2,
      counts: { negative: 1, positive: 1 },
    });
    expect(lulu?.all.counts.negative).toBe(3);
    expect(lulu?.per10k.discord).toBe(500);
    expect(lulu?.aspects[0]).toMatchObject({ aspect: 'fairness', negative: 3, strongNegative: 2 });
    expect(period?.rooms.map(({ source }) => source)).toContain('discord');
    expect(read.days.find(({ day }) => day === '2026-11-08')?.volume.discord).toBeNull();
    expect(read.days.find(({ day }) => day === '2026-11-11')?.volume.discord).toBe(0);
    expect(read.rules.some((rule) => rule.includes('디스코드 수집 시작 2026-11-09'))).toBe(true);

    // The page's words and table come from the same list.
    expect(sourceLabel(read.sources, '')).toBe('카톡·포고·디코 합산');
    expect(sourceLabel(read.sources, 'discord')).toBe('디스코드');
    const rows = issueTableRows(read, '');
    expect(rows.find(({ key }) => key === 'period')?.per10k.map(({ source }) => source)).toEqual([
      'kakao',
      'pokergosu',
      'discord',
    ]);
    const alone = issueBriefing(read, '포커룰루', 'discord');
    expect(alone.footnote).toContain('디스코드 수집 2/8일');
    expect(alone.footnote).not.toContain('카톡');
    expect(
      alone.notes.some((note) => note.includes('디스코드 0건인 날(수집 끊김 추정) 11/11')),
    ).toBe(true);
    expect(alone.lines.find(({ key }) => key === 'evidence')?.evidence?.record.source).toBe(
      'discord',
    );
  });

  it('reads every keyword group when an issue names none, a quiet one as 0', async () => {
    const read = await opinions.read('all-groups', at('2026-11-15T12:00:00'));
    expect(read.issue).toMatchObject({ allTargets: true, targets: ['APL', '포커룰루', 'SENT'] });
    const [period] = read.phases;
    expect(period?.targets.map(({ name }) => name)).toEqual(['APL', '포커룰루', 'SENT']);
    expect(period?.targets.find(({ name }) => name === 'SENT')?.all.total).toBe(0);
    expect(period?.targets.find(({ name }) => name === 'APL')?.all.total).toBeGreaterThan(0);
    const lines = issueBriefing(read, '', '').lines.map(({ text }) => text);
    expect(
      lines.some((line) => line.startsWith('SENT: 의견 0건') && line.includes('0건(조용함)')),
    ).toBe(true);
    expect(read.rules.some((rule) => rule.includes('모든 키워드 그룹'))).toBe(true);
  });

  it('answers 404 for an issue or an old event address that is not defined', async () => {
    await expect(opinions.read('nope')).rejects.toMatchObject({ statusCode: 404 });
    expect(await opinions.findTournament('synthetic', 'third')).toBeUndefined();
  });
});
