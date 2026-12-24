import {
  type EventDay,
  type EventLabel,
  type EventOccurrence,
  type EventPhaseSummary,
  type EventRecord,
  type EventRoom,
  type EventTally,
  type EventTargetSummary,
  emptyEventCounts,
  eventJudgedLabels,
  eventLabels,
  eventPhaseKeys,
  eventPhaseRules,
  eventPhaseWindow,
  type Issue,
  type IssueDefinitions,
  type IssueListPayload,
  type IssueOpinionsPayload,
  type IssueSource,
  type IssueView,
  type IssueWindowKey,
  type IssueWindowRule,
  issueDefinitionsSaveSchema,
  issueOverlapsCollection,
  issueRange,
  type PeriodIssue,
  periodWindowRules,
  shiftDay,
} from '@app/shared/monitoring/contracts/issues';
import { koreanDay } from '@app/shared/monitoring/domain/time';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppError } from '../../shared/errors/app-error.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';
import { IssueSettingsRepository } from '../settings/issue-settings.repository.js';
import { KeywordSettingsRepository } from '../settings/keyword-settings.repository.js';
import {
  defaultIssueSourceReaders,
  ISSUE_SOURCE_READERS,
  type IssueRow,
  type IssueSourceReader,
} from './issue-sources.js';

/**
 * Records a window lists; the counts always cover every record. A period issue also lists its
 * excluded records, so its evidence list is longer.
 */
const RECORD_CAP = { tournament: 2000, period: 2000 } as const;
const labelOrder: Record<string, number> = {
  negative: 0,
  mixed: 1,
  positive: 2,
  neutral: 3,
  uncertain: 4,
  unreviewed: 5,
  excluded: 6,
};
const dayStart = (day: string) => Date.parse(`${day}T00:00:00+09:00`);
type PhaseWindow = ReturnType<typeof eventPhaseWindow>;
const stance = (label: EventLabel) =>
  label === 'negative' || label === 'mixed' || label === 'positive';

const tally = (): EventTally => ({
  counts: emptyEventCounts(),
  human: emptyEventCounts(),
  stale: 0,
  total: 0,
  opinions: 0,
  completion: null,
});
function finish(value: EventTally) {
  value.total = eventLabels.reduce((sum, label) => sum + value.counts[label], 0);
  value.opinions = value.total - value.counts.excluded;
  const judged = eventJudgedLabels.reduce((sum, label) => sum + value.counts[label], 0);
  value.completion = value.total ? judged / value.total : null;
  return value;
}
function add(into: EventTally, from: EventTally) {
  for (const label of eventLabels) {
    into.counts[label] += from.counts[label];
    into.human[label] += from.human[label];
  }
  into.stale += from.stale;
  return finish(into);
}
/** A stale label waits for a new judgement, as everywhere else in Mention. */
function labelOf(row: Pick<IssueRow, 'label' | 'stale'>): EventLabel {
  if (row.stale) return 'unreviewed';
  return (eventLabels as readonly string[]).includes(row.label)
    ? (row.label as EventLabel)
    : 'unreviewed';
}

/**
 * One registered issue read through its windows: a tournament before, during and after one
 * occurrence, or a period (and the same number of days before it). Per target and source the
 * stored labels (people's labels replace the AI's), how much is judged, how many days were
 * really collected, which rooms carried it first, and the records behind the numbers.
 */
@Injectable()
export class IssueOpinions {
  constructor(
    @Inject(EvidenceRepository) private readonly evidence: Pick<EvidenceRepository, 'db'>,
    @Inject(IssueSettingsRepository)
    private readonly issues: Pick<IssueSettingsRepository, 'read' | 'save'>,
    @Inject(KeywordSettingsRepository)
    private readonly keywords: Pick<KeywordSettingsRepository, 'policy'>,
    @Optional()
    @Inject(ISSUE_SOURCE_READERS)
    private readonly readers?: IssueSourceReader[],
  ) {}

  /** The configured sources that have a reader, in the configured order. */
  private sources(definitions: IssueDefinitions) {
    const readers = this.readers ?? defaultIssueSourceReaders(this.evidence.db);
    return definitions.sources.flatMap((source) => {
      const reader = readers.find(({ id }) => id === source.id);
      return reader ? [{ source, reader }] : [];
    });
  }

  async list(now = new Date()): Promise<IssueListPayload> {
    const { definitions, revision, stored } = await this.issues.read();
    const today = koreanDay(now.getTime());
    const sources = this.sources(definitions).map(({ source }) => source);
    const collectedFrom = earliestCollection(sources);
    const { policy } = await this.keywords.policy();
    const groupNames = policy.keyword_groups.map(({ name }) => name);
    const views = definitions.issues.map((issue) => view(definitions, issue, groupNames));
    return {
      stored,
      revision,
      today,
      sources,
      issues: views.filter((issue) => issueOverlapsCollection(issue, { collectedFrom, today })),
      hidden: views
        .filter((issue) => !issueOverlapsCollection(issue, { collectedFrom, today }))
        .map(({ id, name, from, to }) => ({ id, name, from, to })),
      definitions,
    };
  }

  async save(input: unknown) {
    const parsed = issueDefinitionsSaveSchema.safeParse(input);
    if (!parsed.success)
      throw new AppError(
        'INVALID_ISSUE_DEFINITIONS',
        parsed.error.issues[0]?.message ?? '이슈 정의를 확인해 주세요.',
        400,
      );
    const { policy } = await this.keywords.policy();
    const groups = new Set(policy.keyword_groups.map(({ name }) => name));
    const unknown = parsed.data.definitions.issues.flatMap(({ targets }) =>
      targets.filter((name) => !groups.has(name)),
    );
    if (unknown.length)
      throw new AppError(
        'UNKNOWN_ISSUE_TARGET',
        `키워드 관리에 없는 대상입니다: ${[...new Set(unknown)].join(', ')}`,
        400,
      );
    return this.issues.save(parsed.data);
  }

  /** The tournament issue registered for one schedule occurrence (the old event address). */
  async findTournament(seriesId: string, occurrenceId: string) {
    const { definitions } = await this.issues.read();
    return definitions.issues.find(
      (issue) =>
        issue.kind === 'tournament' &&
        issue.series === seriesId &&
        issue.occurrence === occurrenceId,
    )?.id;
  }

  async read(issueId: string, now = new Date()): Promise<IssueOpinionsPayload> {
    const { definitions, revision, stored } = await this.issues.read();
    const issue = definitions.issues.find(({ id }) => id === issueId);
    if (!issue) throw new AppError('NOT_FOUND', '없는 이슈입니다.', 404);
    const today = koreanDay(now.getTime());
    const readable = this.sources(definitions);
    const sources = readable.map(({ source }) => source);
    const { policy } = await this.keywords.policy();
    const groupNames = policy.keyword_groups.map(({ name }) => name);
    const groups = new Set(groupNames);
    // No targets: every keyword group, so a group added later is read without editing the issue.
    const shown = view(definitions, issue, groupNames);
    const targets = shown.targets;
    const ids = sources.map(({ id }) => id);
    const collectedFrom = Object.fromEntries(sources.map((s) => [s.id, s.collectedFrom]));
    const earliest = earliestCollection(sources);
    const perSource = <T>(make: (id: string) => T) =>
      Object.fromEntries(ids.map((id) => [id, make(id)])) as Record<string, T>;

    // A tournament phase squeezed to nothing by back-to-back occurrences has no rule.
    let rules: { key: IssueWindowKey; rule: IssueWindowRule | null }[];
    let previous: EventOccurrence | null = null,
      next: EventOccurrence | null = null;
    if (issue.kind === 'tournament') {
      const schedule = definitions.series.find(({ id }) => id === issue.series);
      if (!schedule) throw new AppError('NOT_FOUND', '없는 대회 회차입니다.', 404);
      const placed = eventPhaseRules(schedule, issue.occurrence);
      previous = placed.previous;
      next = placed.next;
      rules = eventPhaseKeys.map((key) => ({ key, rule: placed.phases[key] }));
    } else rules = periodWindowRules(issue, today).map((rule) => ({ key: rule.key, rule }));

    const windows = rules.map(({ key, rule }) => {
      return {
        key,
        rule,
        all: rule ? eventPhaseWindow(rule, { today, collectedFrom: earliest }) : null,
        bySource: perSource<PhaseWindow | null>((id) =>
          rule
            ? eventPhaseWindow(rule, { today, collectedFrom: collectedFrom[id] as string })
            : null,
        ),
      };
    });
    const open = windows.flatMap(({ all }) => (all?.from && all.to ? [all] : []));
    const from = open.map((w) => w.from as string).sort()[0];
    const to = open
      .map((w) => w.to as string)
      .sort()
      .at(-1);
    const phaseOf = (day: string): IssueWindowKey | null =>
      windows.find(({ all }) => all?.from && all.to && day >= all.from && day <= all.to)?.key ??
      null;

    const period = issue.kind === 'period' ? issue : null;
    const scopeWords = new Set(period?.keywords ?? []);
    const query = period?.query.trim().toLowerCase() ?? '';
    const read =
      from && to
        ? await Promise.all(
            readable.map(async ({ reader }) => {
              const [rows, volume, gaps] = await Promise.all([
                reader.rows({ from, to, labels: eventLabels, targets, q: query }),
                reader.volume(from, to),
                reader.gaps ? reader.gaps(from, to) : [],
              ]);
              return { id: reader.id, rows, volume, gaps };
            }),
          )
        : [];
    const allRows = read.flatMap(({ rows }) => rows);
    const volumes = new Map(read.map(({ id, volume }) => [id, volume]));
    const gaps = read.flatMap(({ id, gaps }) => gaps.map((gap) => ({ source: id, ...gap })));
    const targetWords = new Set(
      policy.keyword_groups
        .filter(({ name }) => targets.includes(name))
        .flatMap(({ keywords }) => keywords),
    );
    const matchedOf = (row: IssueRow) =>
      scopeWords.size ? (row.words ?? []).filter((word) => scopeWords.has(word)) : [];
    // A period issue counts only what its sub-keywords and search words narrow it to.
    const rows = period
      ? allRows.filter((row) => row.hit && (!scopeWords.size || matchedOf(row).length > 0))
      : allRows;

    const daily = new Map<string, Map<string, number>>();
    const dailyAspects = new Map<string, Map<string, number>>();
    const summaries: EventPhaseSummary[] = windows.map(({ key, rule, all, bySource }) => {
      const collectedDays = (source: string) => {
        const window = bySource[source];
        if (!window?.dataFrom || !window.to) return 0;
        const perDay = volumes.get(source) ?? new Map<string, number>();
        let count = 0;
        for (let day = window.dataFrom; day <= window.to; day = shiftDay(day, 1))
          if ((perDay.get(day) ?? 0) > 0) count++;
        return count;
      };
      const within = (source: string) => {
        const window = bySource[source];
        const perDay = volumes.get(source) ?? new Map<string, number>();
        let total = 0;
        if (window?.dataFrom && window.to)
          for (const [day, count] of perDay)
            if (day >= window.dataFrom && day <= window.to) total += count;
        return total;
      };
      return {
        key,
        rule,
        from: all?.from ?? null,
        to: all?.to ?? null,
        status: all?.status ?? 'none',
        days: all?.days ?? 0,
        sources: perSource((id) => ({
          collectedFrom: collectedFrom[id] as string,
          window: bySource[id] ?? null,
          collectedDays: collectedDays(id),
          uncounted: 0,
        })),
        volume: perSource(within),
        targets: [],
        rooms: [],
        gaps:
          all?.from && all.to
            ? gaps.filter(
                ({ at }) =>
                  at >= dayStart(all.from as string) &&
                  at < dayStart(shiftDay(all.to as string, 1)),
              )
            : [],
        records: [],
        recordTotal: 0,
      };
    });

    type Aspect = { negative: number; strongNegative: number; mixed: number; positive: number };
    type Bucket = {
      tallies: Map<string, Record<string, EventTally>>;
      aspects: Map<string, Map<string, Aspect>>;
      rooms: Map<
        string,
        EventRoom & { ids: Set<string>; negatives: Set<string>; positives: Set<string> }
      >;
      records: EventRecord[];
    };
    const buckets = new Map<IssueWindowKey, Bucket>(
      summaries.map(({ key }) => [
        key,
        {
          tallies: new Map(targets.map((name) => [name, perSource(tally)])),
          aspects: new Map(targets.map((name) => [name, new Map()])),
          rooms: new Map(),
          records: [],
        },
      ]),
    );
    for (const row of rows) {
      const key = phaseOf(row.day);
      const summary = summaries.find((phase) => phase.key === key);
      const bucket = key && buckets.get(key);
      if (!summary || !bucket) continue;
      // Before a source was collected nothing can be compared; such records are only noted.
      const since = collectedFrom[row.source];
      const coverage = summary.sources[row.source];
      if (!since || !coverage) continue;
      if (row.day < since) {
        coverage.uncounted++;
        continue;
      }
      const label = labelOf(row);
      const own = bucket.tallies.get(row.target)?.[row.source];
      if (!own) continue;
      own.counts[label]++;
      if (row.stale) own.stale++;
      else if (row.origin === 'human') own.human[label]++;
      const dayCounts = daily.get(row.day) ?? new Map<string, number>();
      const dayKey = `${row.target}\n${row.source}\n${label}`;
      dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
      daily.set(row.day, dayCounts);
      if (label === 'negative') {
        const aspectKey = `${row.target}\n${row.source}\n${row.aspect ?? ''}`;
        const own = dailyAspects.get(row.day) ?? new Map<string, number>();
        own.set(aspectKey, (own.get(aspectKey) ?? 0) + 1);
        dailyAspects.set(row.day, own);
      }
      const record: EventRecord = {
        source: row.source,
        id: row.id,
        target: row.target,
        label,
        origin: row.stale
          ? null
          : row.origin === 'human' || row.origin === 'ai'
            ? row.origin
            : null,
        aspect: stance(label) ? row.aspect : null,
        strength: stance(label) ? row.strength : null,
        topic: stance(label) ? row.topic : null,
        summary: row.summary,
        room: row.room,
        day: row.day,
        at: row.at,
        matched: matchedOf(row),
      };
      if (label === 'excluded') {
        // Excluded records are not opinions; a period issue still lists them as evidence.
        if (period) bucket.records.push(record);
        continue;
      }
      if (stance(label)) {
        const aspects = bucket.aspects.get(row.target);
        const aspect = row.aspect ?? '';
        const entry = aspects?.get(aspect) ?? {
          negative: 0,
          strongNegative: 0,
          mixed: 0,
          positive: 0,
        };
        if (label === 'negative') {
          entry.negative++;
          if (row.strength === 'strong') entry.strongNegative++;
        } else if (label === 'mixed') entry.mixed++;
        else entry.positive++;
        aspects?.set(aspect, entry);
      }
      const roomKey = `${row.source}:${row.roomId ?? row.room ?? ''}`;
      const room = bucket.rooms.get(roomKey) ?? {
        source: row.source,
        roomId: row.roomId,
        room: row.room || '방 이름 없음',
        total: 0,
        negative: 0,
        positive: 0,
        firstAt: row.at,
        ids: new Set<string>(),
        negatives: new Set<string>(),
        positives: new Set<string>(),
      };
      room.ids.add(row.id);
      if (label === 'negative') room.negatives.add(row.id);
      if (label === 'positive') room.positives.add(row.id);
      room.firstAt = Math.min(room.firstAt, row.at);
      bucket.rooms.set(roomKey, room);
      bucket.records.push(record);
    }

    // A summary that names a sub-keyword is about the issue itself, not only said near it.
    const mentions = (record: EventRecord) =>
      record.matched.some((word) => record.summary?.includes(word));
    for (const summary of summaries) {
      const bucket = buckets.get(summary.key);
      if (!bucket) continue;
      summary.targets = targets.map((name): EventTargetSummary => {
        const own = bucket.tallies.get(name) ?? perSource(tally);
        const bySource = perSource((id) => finish(own[id] ?? tally()));
        const days = (id: string) => summary.sources[id]?.collectedDays ?? 0;
        const volume = (id: string) => summary.volume[id] ?? 0;
        return {
          name,
          bySource,
          all: ids.reduce((all, id) => add(all, bySource[id] ?? tally()), finish(tally())),
          perDay: perSource((id) => (days(id) ? (bySource[id]?.opinions ?? 0) / days(id) : null)),
          per10k: perSource((id) =>
            volume(id) ? ((bySource[id]?.opinions ?? 0) / volume(id)) * 10_000 : null,
          ),
          aspects: [...(bucket.aspects.get(name) ?? [])]
            .map(([aspect, counts]) => ({ aspect: aspect || null, ...counts }))
            .filter(({ negative, mixed }) => negative + mixed > 0)
            .sort((a, b) => b.negative - a.negative || b.mixed - a.mixed),
        };
      });
      summary.rooms = [...bucket.rooms.values()]
        .map(({ ids, negatives, positives, ...room }) => ({
          ...room,
          total: ids.size,
          negative: negatives.size,
          positive: positives.size,
        }))
        .sort((a, b) => a.firstAt - b.firstAt);
      summary.recordTotal = bucket.records.length;
      summary.records = bucket.records
        .sort(
          (a, b) =>
            (labelOrder[a.label] ?? 7) - (labelOrder[b.label] ?? 7) ||
            Number(mentions(b)) - Number(mentions(a)) ||
            Number(b.strength === 'strong') - Number(a.strength === 'strong') ||
            Number(b.aspect === 'fairness') - Number(a.aspect === 'fairness') ||
            b.at - a.at ||
            a.id.localeCompare(b.id),
        )
        .slice(0, RECORD_CAP[issue.kind]);
    }

    const days: EventDay[] = [];
    if (from && to)
      for (let day = from; day <= to; day = shiftDay(day, 1))
        days.push({
          day,
          phase: phaseOf(day),
          volume: perSource((id) =>
            day >= (collectedFrom[id] as string) ? (volumes.get(id)?.get(day) ?? 0) : null,
          ),
          counts: [...(daily.get(day) ?? [])].map(([key, count]) => {
            const [target = '', source = '', label = 'unreviewed'] = key.split('\n');
            return {
              target,
              source,
              label: label as EventLabel,
              count,
            };
          }),
          negativeAspects: [...(dailyAspects.get(day) ?? [])].map(([key, count]) => {
            const [target = '', source = '', aspect = ''] = key.split('\n');
            return { target, source, aspect: aspect || null, count };
          }),
        });

    return {
      readAt: now.getTime(),
      sources,
      today,
      stored,
      revision,
      issue: shown,
      previous,
      next,
      rules:
        issue.kind === 'tournament'
          ? tournamentRules(sources, shown, previous, next)
          : periodRules(sources, issue, shown),
      unknownTargets: issue.targets.filter((name) => !groups.has(name)),
      unknownKeywords: [...scopeWords].filter((word) => !targetWords.has(word)),
      phases: summaries,
      days,
    };
  }
}

function earliestCollection(sources: IssueSource[]) {
  return sources.map(({ collectedFrom }) => collectedFrom).sort()[0] ?? '9999-12-31';
}

function view(definitions: IssueDefinitions, issue: Issue, groupNames: string[]): IssueView {
  const range = issueRange(issue, definitions.series);
  const base = {
    id: issue.id,
    name: issue.name,
    kind: issue.kind,
    description: issue.description ?? null,
    targets: issue.targets.length ? issue.targets : groupNames,
    allTargets: issue.targets.length === 0,
    ...range,
  };
  if (issue.kind === 'period')
    return {
      ...base,
      tournament: null,
      period: {
        start: issue.start,
        end: issue.end,
        keywords: issue.keywords,
        query: issue.query,
        compare: issue.compare,
      },
    };
  const schedule = definitions.series.find(({ id }) => id === issue.series);
  if (!schedule) return { ...base, tournament: null, period: null };
  const { occurrence, phases } = eventPhaseRules(schedule, issue.occurrence);
  return {
    ...base,
    tournament: { series: { id: schedule.id, name: schedule.name }, occurrence, phases },
    period: null,
  };
}

function commonRules(sources: IssueSource[], targets: string[], all: boolean) {
  return [
    all
      ? `대상: 키워드 관리의 모든 키워드 그룹(지금 ${targets.join(', ')}). 그룹이 늘면 자동으로 들어갑니다.`
      : `대상: ${targets.join(', ')} (키워드 관리의 대상 이름)`,
    `${sources.map(({ name, collectedFrom }) => `${name} 수집 시작 ${collectedFrom}`).join(', ')}: 그 전 날짜는 '데이터 없음'이며 0으로 세지 않습니다.`,
    '날짜: 출처마다 그 기록의 한국 시간 날짜(대화는 분류 시각, 글은 게시 시각) 기준입니다.',
    '판정 완료율: (긍정·부정·혼합·중립·판단 제외) ÷ 전체. 판단 보류·미분류·재판정 대기는 미완료입니다.',
    '사람이 고친 판정은 AI 판정을 대신하며, 사람 판정은 따로 셉니다.',
    '하루 평균: 판단 제외를 뺀 건수 ÷ 실제로 수집된 날(그 출처가 1건이라도 모은 날).',
    `1만 건당: 출처별 의견 ÷ 같은 날들에 그 출처가 모은 전체 ${sources.map(({ name, unit }) => `${name} ${unit}`).join('·')} × 10,000.`,
  ];
}

function tournamentRules(
  sources: IssueSource[],
  shown: IssueView,
  previous: { name: string; end: string } | null,
  next: { name: string; start: string } | null,
) {
  const occurrence = shown.tournament?.occurrence;
  return [
    previous
      ? `전: 직전 회차(${previous.name}, ${previous.end} 종료) 다음 날 ~ 이번 대회 시작 전날`
      : '전: 직전 회차가 없어 수집 시작일부터 이번 대회 시작 전날까지',
    occurrence ? `중: 대회 기간 ${occurrence.start} ~ ${occurrence.end}` : '중: 대회 기간',
    next
      ? `후: 끝난 다음 날 ~ 다음 회차(${next.name}, ${next.start} 시작) 시작 전날`
      : '후: 다음 회차 일정이 없어 끝난 다음 날부터 오늘까지 열린 구간',
    ...commonRules(sources, shown.targets, shown.allTargets),
  ];
}

function periodRules(sources: IssueSource[], issue: PeriodIssue, shown: IssueView) {
  return [
    `이슈 기간: ${issue.start} ~ ${issue.end ?? '열림(오늘까지)'}`,
    issue.keywords.length
      ? `범위: 대상 판정이 있는 대화·글 중 하위 키워드(${issue.keywords.join(', ')}) 중 하나 이상이 잡힌 것만 셉니다.`
      : '범위: 대상 판정이 있는 대화·글 전부를 셉니다.',
    ...(issue.query ? [`검색어: 메시지·글 본문에 '${issue.query}'가 들어간 것만 셉니다.`] : []),
    issue.compare
      ? '비교 기간: 이슈 기간 바로 앞, 지금까지 지난 이슈 기간과 같은 날 수입니다(열린 기간이면 매일 함께 늘어납니다).'
      : '비교 기간: 두지 않음.',
    '부정 중 공정성: 부정 판정 가운데 주제가 공정성·확률인 비율입니다. 강한 부정은 판정 강도가 뚜렷한 의견(strong)인 것입니다.',
    '근거 목록: 부정·혼합·긍정·중립·보류·미분류 다음에 판단 제외까지 보여 줍니다. 같은 판정 안에서는 요지에 하위 키워드가 들어간 기록, 뚜렷한 의견, 공정성 순입니다. 판단 제외는 어떤 숫자에도 의견으로 세지 않습니다.',
    ...commonRules(sources, shown.targets, shown.allTargets),
  ];
}
