import { z } from 'zod';

/**
 * Issues: one specific matter whose opinions are read on their own page. Two kinds share one
 * definition:
 * - `tournament`: one occurrence of a recurring tournament (APL and the like) read before,
 *   during and after it. The phases come from the neighbouring occurrences of the same
 *   schedule, so adding the next occurrence moves this one's "after" by itself. Schedules are
 *   reference data only; they are never listed as issues.
 * - `period`: a stretch of days (open-ended until today when it has no end) read through some
 *   keyword groups, optionally narrowed to sub-keywords or search words, with an optional
 *   comparison period of the same length right before it.
 */
const day = z.iso.date();
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u, '영문 소문자·숫자·하이픈 id');
const name = z.string().trim().min(1).max(100);
const target = z.string().trim().min(1).max(80);

export const eventOccurrenceSchema = z
  .object({
    id: slug,
    name,
    /** Korean-time days, both included. */
    start: day,
    end: day,
    venue: z.string().trim().max(100).optional(),
  })
  .refine(({ start, end }) => start <= end, '대회 시작일이 종료일보다 늦습니다.');
export type EventOccurrence = z.infer<typeof eventOccurrenceSchema>;

/** A tournament schedule: only used to derive the phases of a tournament issue. */
export const eventSeriesSchema = z
  .object({
    id: slug,
    name,
    occurrences: z.array(eventOccurrenceSchema).min(1).max(200),
  })
  .superRefine((series, context) => {
    if (new Set(series.occurrences.map(({ id }) => id)).size !== series.occurrences.length)
      context.addIssue({ code: 'custom', message: '회차 id가 중복됐습니다.' });
    const sorted = sortOccurrences(series.occurrences);
    for (let index = 1; index < sorted.length; index++)
      if ((sorted[index]?.start ?? '') <= (sorted[index - 1]?.end ?? ''))
        context.addIssue({ code: 'custom', message: '같은 시리즈의 회차 기간이 겹칩니다.' });
  });
export type EventSeries = z.infer<typeof eventSeriesSchema>;

const issueBase = {
  id: slug,
  name,
  description: z.string().trim().max(300).optional(),
  /**
   * Keyword-group names (keyword settings) the issue is narrowed to. Empty: every keyword group,
   * including ones added later, without editing the issue.
   */
  targets: z.array(target).max(20),
};
export const tournamentIssueSchema = z.object({
  ...issueBase,
  kind: z.literal('tournament'),
  /** Schedule id and occurrence id in `series`. */
  series: slug,
  occurrence: slug,
});
export const periodIssueSchema = z.object({
  ...issueBase,
  kind: z.literal('period'),
  start: day,
  /** Null: open, read until today. */
  end: day.nullable(),
  /**
   * Sub-keywords: only conversations and posts that matched one of these words count. Empty:
   * every conversation and post with a judgement of the targets.
   */
  keywords: z.array(target).max(50),
  /** Search words that must also appear in the messages or the post; empty for none. */
  query: z.string().trim().max(100),
  /** Also read the same number of days right before `start`, for comparison. */
  compare: z.boolean(),
});
export const issueSchema = z.discriminatedUnion('kind', [tournamentIssueSchema, periodIssueSchema]);
export type TournamentIssue = z.infer<typeof tournamentIssueSchema>;
export type PeriodIssue = z.infer<typeof periodIssueSchema>;
export type Issue = z.infer<typeof issueSchema>;
export type IssueKind = Issue['kind'];
export const issueKindNames: Record<IssueKind, string> = {
  tournament: '대회형',
  period: '기간형',
};

/**
 * Where opinions are collected. Issues never name a source in code: every count, table and
 * sentence is made by walking this list, so a new source needs an entry here (and a reader on
 * the server) and nothing on the issues page.
 */
export const issueSourceSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u, '영문 소문자로 시작하는 id'),
  /** Full name, as in "포커고수". */
  name: z.string().trim().min(1).max(40),
  /** Short name used when sources are listed together, as in "카톡·포고 합산". */
  short: z.string().trim().min(1).max(20),
  /** What the source's daily volume counts (messages, posts); the per-10,000 denominator. */
  unit: z.string().trim().min(1).max(20),
  /** Path of a record's detail page without the id, as in "/posts/". */
  detail: z.string().regex(/^\/[a-z0-9/-]*\/$/u),
  /**
   * First Korean day the source was collected. Days before it have no data, so they are shown
   * as missing instead of counted as zero.
   */
  collectedFrom: day,
});
export type IssueSource = z.infer<typeof issueSourceSchema>;
export const issueDefinitionsSchema = z
  .object({
    /** The issues people registered; only these are listed. */
    issues: z.array(issueSchema).max(100),
    /** Tournament schedules, read only to place the phases of tournament issues. */
    series: z.array(eventSeriesSchema).max(50),
    sources: z.array(issueSourceSchema).min(1).max(20),
  })
  .superRefine((value, context) => {
    if (new Set(value.sources.map(({ id }) => id)).size !== value.sources.length)
      context.addIssue({ code: 'custom', message: '출처 id가 중복됐습니다.' });
    if (new Set(value.series.map(({ id }) => id)).size !== value.series.length)
      context.addIssue({ code: 'custom', message: '시리즈 id가 중복됐습니다.' });
    if (new Set(value.issues.map(({ id }) => id)).size !== value.issues.length)
      context.addIssue({ code: 'custom', message: '이슈 id가 중복됐습니다.' });
    for (const issue of value.issues) {
      if (new Set(issue.targets).size !== issue.targets.length)
        context.addIssue({ code: 'custom', message: `${issue.name}: 대상이 중복됐습니다.` });
      if (issue.kind === 'tournament') {
        const series = value.series.find(({ id }) => id === issue.series);
        if (!series?.occurrences.some(({ id }) => id === issue.occurrence))
          context.addIssue({
            code: 'custom',
            message: `${issue.name}: 없는 대회 회차입니다 (${issue.series}/${issue.occurrence}).`,
          });
      } else if (issue.end !== null && issue.start > issue.end)
        context.addIssue({ code: 'custom', message: `${issue.name}: 시작일이 끝일보다 늦습니다.` });
    }
  });
export type IssueDefinitions = z.infer<typeof issueDefinitionsSchema>;

/** Body of the save request: the whole definition plus the revision it was edited from. */
export const issueDefinitionsSaveSchema = z.object({
  revision: z.number().int().min(0),
  definitions: issueDefinitionsSchema,
});

/**
 * Used until a definition is saved. APL's 2026 schedule from acepokerleague.com/series is kept
 * only to place the Winter Games phases; the 2027 schedule is not announced yet, so its "after"
 * phase stays open. Kakao collection began 2026-11-03 and Pokergosu collection 2026-11-12
 * (first checked day in the DB).
 */
export const defaultIssueDefinitions: IssueDefinitions = {
  issues: [
    {
      id: 'apl-winter-games-2026',
      kind: 'tournament',
      name: 'APL 윈터 게임즈 2026',
      description: 'APL WINTER GAMES 전·중·후 여론 비교',
      targets: [],
      series: 'apl',
      occurrence: '2026-winter-games',
    },
    {
      id: 'team-abuse',
      kind: 'period',
      name: '팀전 어뷰징',
      description:
        '포커룰루 팀전·길드·수집 이야기. 같은 팀 칩 몰아주기, 대리 플레이, 점수 몰이 같은 공정성 문제를 봅니다.',
      targets: ['포커룰루'],
      start: '2026-11-03',
      end: null,
      keywords: ['팀전', '길드', '수집'],
      query: '',
      compare: false,
    },
  ],
  series: [
    {
      id: 'apl',
      name: 'APL',
      occurrences: [
        { id: '2026-osaka', name: 'APL OSAKA', start: '2026-02-19', end: '2026-02-23' },
        { id: '2026-taipei', name: 'APL TAIPEI', start: '2026-04-03', end: '2026-04-12' },
        { id: '2026-jeju', name: 'APL JEJU', start: '2026-06-19', end: '2026-06-28' },
        { id: '2026-osaka-2', name: 'APL OSAKA Ⅱ', start: '2026-08-12', end: '2026-08-16' },
        {
          id: '2026-winter-prelims-1',
          name: 'APL WINTER PRELIMS Circuit Ⅰ',
          start: '2026-10-23',
          end: '2026-10-25',
          venue: '구로 G Stadium',
        },
        {
          id: '2026-winter-games',
          name: 'APL WINTER GAMES',
          start: '2026-12-23',
          end: '2026-12-27',
          venue: '세종대 광개토관',
        },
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
      collectedFrom: '2026-11-03',
    },
    {
      id: 'pokergosu',
      name: '포커고수',
      short: '포고',
      unit: '글',
      detail: '/posts/',
      collectedFrom: '2026-11-12',
    },
  ],
};

export function shiftDay(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
/** Days from `from` to `to`, both included; 0 when `to` is before `from`. */
export function dayCount(from: string, to: string) {
  return Math.max(
    0,
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1,
  );
}
export function sortOccurrences<T extends { start: string; id: string }>(items: readonly T[]) {
  return [...items].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

export const eventPhaseKeys = ['before', 'during', 'after'] as const;
export type EventPhaseKey = (typeof eventPhaseKeys)[number];
export const eventPhaseNames: Record<EventPhaseKey, string> = {
  before: '전',
  during: '중',
  after: '후',
};
/** A phase by the rule alone; `null` ends are open (no earlier or later occurrence). */
export interface EventPhaseRule {
  key: EventPhaseKey;
  from: string | null;
  to: string | null;
}
/**
 * Before: the day after the previous occurrence of the series ended, to the day before this one
 * starts (open-ended at the start when there is no previous one). During: the occurrence.
 * After: the day after it ends, to the day before the next occurrence starts (open when none).
 * A phase squeezed to nothing by back-to-back occurrences is `null`.
 */
export function eventPhaseRules(
  series: Pick<EventSeries, 'occurrences'>,
  occurrenceId: string,
): {
  occurrence: EventOccurrence;
  previous: EventOccurrence | null;
  next: EventOccurrence | null;
  phases: Record<EventPhaseKey, EventPhaseRule | null>;
} {
  const sorted = sortOccurrences(series.occurrences);
  const index = sorted.findIndex(({ id }) => id === occurrenceId);
  const occurrence = sorted[index];
  if (!occurrence) throw Error('EVENT_OCCURRENCE_NOT_FOUND');
  const previous = sorted[index - 1] ?? null,
    next = sorted[index + 1] ?? null;
  const phase = (key: EventPhaseKey, from: string | null, to: string | null) =>
    from && to && from > to ? null : { key, from, to };
  return {
    occurrence,
    previous,
    next,
    phases: {
      before: phase(
        'before',
        previous ? shiftDay(previous.end, 1) : null,
        shiftDay(occurrence.start, -1),
      ),
      during: phase('during', occurrence.start, occurrence.end),
      after: phase('after', shiftDay(occurrence.end, 1), next ? shiftDay(next.start, -1) : null),
    },
  };
}

/** Every window an issue is read in: tournament phases, or a period and its comparison. */
export const issueWindowKeys = ['before', 'during', 'after', 'baseline', 'period'] as const;
export type IssueWindowKey = (typeof issueWindowKeys)[number];
export const issueWindowNames: Record<IssueWindowKey, string> = {
  ...eventPhaseNames,
  baseline: '비교 기간',
  period: '이슈 기간',
};
export interface IssueWindowRule {
  key: IssueWindowKey;
  from: string | null;
  to: string | null;
}
/**
 * A period issue's windows. The comparison period has as many days as have arrived of the
 * issue period (an open period grows every day, and so does its comparison) and ends the day
 * before it starts.
 */
export function periodWindowRules(
  issue: Pick<PeriodIssue, 'start' | 'end' | 'compare'>,
  today: string,
): IssueWindowRule[] {
  const period: IssueWindowRule = { key: 'period', from: issue.start, to: issue.end };
  if (!issue.compare || issue.start > today) return [period];
  const end = issue.end !== null && issue.end < today ? issue.end : today;
  const length = dayCount(issue.start, end);
  return [
    {
      key: 'baseline',
      from: shiftDay(issue.start, -length),
      to: shiftDay(issue.start, -1),
    },
    period,
  ];
}
/** The days an issue covers by its rule; null ends are open. */
export function issueRange(
  issue: Issue,
  series: readonly Pick<EventSeries, 'id' | 'occurrences'>[],
): { from: string | null; to: string | null } {
  if (issue.kind === 'period') return { from: issue.start, to: issue.end };
  const schedule = series.find(({ id }) => id === issue.series);
  if (!schedule) return { from: null, to: null };
  const { phases } = eventPhaseRules(schedule, issue.occurrence);
  return {
    from: phases.before ? phases.before.from : (phases.during?.from ?? null),
    to: phases.after ? phases.after.to : (phases.during?.to ?? null),
  };
}
/** Whether an issue shares at least one day with what was collected up to today. */
export function issueOverlapsCollection(
  range: { from: string | null; to: string | null },
  { collectedFrom, today }: { collectedFrom: string; today: string },
) {
  return (
    (range.to === null || range.to >= collectedFrom) && (range.from === null || range.from <= today)
  );
}

export type EventPhaseStatus = 'past' | 'ongoing' | 'upcoming';
/** A phase cut to what can be read today and to when one source was collected. */
export interface EventPhaseWindow {
  /** The days that have arrived (`to` never after today); null when the phase has not begun. */
  from: string | null;
  to: string | null;
  status: EventPhaseStatus;
  /** Days that have arrived; for an open start, counted from the source's first collected day. */
  days: number;
  /** The days of `from`..`to` with data: on or after the collection start. */
  dataFrom: string | null;
  dataDays: number;
  /** Days of the phase before the source was collected; shown as "no data", never as zero. */
  missingDays: number;
}
export function eventPhaseWindow(
  rule: Pick<EventPhaseRule, 'from' | 'to'>,
  { today, collectedFrom }: { today: string; collectedFrom: string },
): EventPhaseWindow {
  // An open start has no first day of its own; it begins when anything could be seen.
  const start = rule.from ?? collectedFrom;
  if (start > today)
    return {
      from: null,
      to: null,
      status: 'upcoming',
      days: 0,
      dataFrom: null,
      dataDays: 0,
      missingDays: 0,
    };
  const end = rule.to !== null && rule.to < today ? rule.to : today;
  const status: EventPhaseStatus = rule.to !== null && rule.to < today ? 'past' : 'ongoing';
  const days = dayCount(start, end);
  const dataFrom = collectedFrom > start ? collectedFrom : start;
  const dataDays = dataFrom > end ? 0 : dayCount(dataFrom, end);
  return {
    from: start,
    to: end,
    status,
    days,
    dataFrom: dataDays ? dataFrom : null,
    dataDays,
    missingDays: days - dataDays,
  };
}

/** Every label a stored judgement can carry; stale judgements count as `unreviewed`. */
export const eventLabels = [
  'positive',
  'negative',
  'mixed',
  'neutral',
  'uncertain',
  'excluded',
  'unreviewed',
] as const;
export type EventLabel = (typeof eventLabels)[number];
/** Labels that end the judgement; `uncertain` and `unreviewed` still wait for one. */
export const eventJudgedLabels: readonly EventLabel[] = [
  'positive',
  'negative',
  'mixed',
  'neutral',
  'excluded',
];
export type EventCounts = Record<EventLabel, number>;
export const emptyEventCounts = (): EventCounts => ({
  positive: 0,
  negative: 0,
  mixed: 0,
  neutral: 0,
  uncertain: 0,
  excluded: 0,
  unreviewed: 0,
});

/** One source's or both sources' judgements of one target in one phase. */
export interface EventTally {
  /** Every judgement, by label (people's labels win: a person's label replaces the AI's). */
  counts: EventCounts;
  /** The same, only the labels a person set. The AI share is `counts` minus this. */
  human: EventCounts;
  /** Labels that were set but went stale after the conversation changed; inside `unreviewed`. */
  stale: number;
  total: number;
  /** Total minus excluded: the records that are opinions or may still be. */
  opinions: number;
  /** Judged (positive, negative, mixed, neutral, excluded) over total; null without records. */
  completion: number | null;
}
export interface EventAspect {
  aspect: string | null;
  negative: number;
  /** Negative opinions judged clear (`strong`), not a passing reaction. */
  strongNegative: number;
  mixed: number;
  positive: number;
}
export interface EventTargetSummary {
  name: string;
  /** Per source id. */
  bySource: Record<string, EventTally>;
  all: EventTally;
  /** Opinions (not excluded) per collected day, per source; null without collected days. */
  perDay: Record<string, number | null>;
  /** Opinions per 10,000 units (messages, posts) of the same source on its collected days. */
  per10k: Record<string, number | null>;
  /** Aspects with a negative or mixed opinion, most negative first. */
  aspects: EventAspect[];
}
export interface EventRoom {
  source: string;
  /** The room id where the source has one (a Kakao room); null otherwise. */
  roomId: string | null;
  room: string;
  /** Conversations or posts with an opinion (not excluded) on any series target. */
  total: number;
  /** Of those, the ones with a negative or a positive label on some target. */
  negative: number;
  positive: number;
  /** The room's first opinion in the phase, epoch milliseconds. */
  firstAt: number;
}
export interface EventRecord {
  source: string;
  /** Conversation or post id, for the detail page. */
  id: string;
  target: string;
  label: EventLabel;
  origin: 'ai' | 'human' | null;
  aspect: string | null;
  /** `strong` or `light` on a positive, negative or mixed judgement. */
  strength: string | null;
  /** What the judgement is about ("티켓 시상·남발"); null where none was named. */
  topic: string | null;
  summary: string | null;
  room: string | null;
  day: string;
  at: number;
  /** The issue's sub-keywords this conversation or post matched; empty without sub-keywords. */
  matched: string[];
}
export interface EventPhaseSource {
  /** The first collected day of the source (event settings). */
  collectedFrom: string;
  /** Null when the phase does not exist (back-to-back occurrences). */
  window: EventPhaseWindow | null;
  /** Days of the window on which the source collected anything at all. */
  collectedDays: number;
  /** Records dated inside the phase but before the source was collected; not counted. */
  uncounted: number;
}
export interface EventPhaseSummary {
  key: IssueWindowKey;
  /** The phase by the rule; null ends are open. */
  rule: IssueWindowRule | null;
  /** The days that have arrived, independent of collection; null before the phase begins. */
  from: string | null;
  to: string | null;
  status: EventPhaseStatus | 'none';
  days: number;
  sources: Record<string, EventPhaseSource>;
  /** Per source: everything it collected on its collected days (messages, posts). */
  volume: Record<string, number>;
  targets: EventTargetSummary[];
  /** Where the series targets were talked about, in order of first appearance. */
  rooms: EventRoom[];
  /** Collection breaks a source recorded in the phase: records around them may be missing. */
  gaps: { source: string; at: number; reason: string }[];
  /**
   * The records behind the numbers: negative, mixed, positive, then the rest, clear opinions and
   * fairness first, newest first. Excluded records are listed only for period issues (last),
   * and never counted as opinions.
   */
  records: EventRecord[];
  /** All records `records` was taken from; it stops at the cap. */
  recordTotal: number;
}
export interface EventDay {
  day: string;
  phase: IssueWindowKey | null;
  /** Null on a day before the source was collected (no data, not zero). */
  /** Per source: what it collected that day; null before the source was collected. */
  volume: Record<string, number | null>;
  counts: { target: string; source: string; label: EventLabel; count: number }[];
  /** Negative judgements of the day by aspect (null: no aspect). */
  negativeAspects: { target: string; source: string; aspect: string | null; count: number }[];
}
export interface IssueView {
  id: string;
  name: string;
  kind: IssueKind;
  description: string | null;
  /** The keyword groups read: the issue's own, or every group when it names none. */
  targets: string[];
  /** The issue names no targets, so every keyword group is read. */
  allTargets: boolean;
  /** The days the issue covers by its rule; null ends are open. */
  from: string | null;
  to: string | null;
  /** Tournament issues: the occurrence and its phases. */
  tournament: {
    series: { id: string; name: string };
    occurrence: EventOccurrence;
    phases: Record<EventPhaseKey, EventPhaseRule | null>;
  } | null;
  /** Period issues: what narrows the records. */
  period: Pick<PeriodIssue, 'start' | 'end' | 'keywords' | 'query' | 'compare'> | null;
}
export interface IssueListPayload {
  /** `default` until a definition is saved. */
  stored: 'default' | 'saved';
  revision: number;
  today: string;
  /** The sources that can be read, in order. */
  sources: IssueSource[];
  /** Registered issues that share a day with the collection. */
  issues: IssueView[];
  /** Registered issues left out because none of their days were collected. */
  hidden: { id: string; name: string; from: string | null; to: string | null }[];
  /** The raw definition, for an editor to send back with `revision`. */
  definitions: IssueDefinitions;
}
export interface IssueOpinionsPayload {
  readAt: number;
  /** The sources that were read, in order; every per-source record is keyed by their ids. */
  sources: IssueSource[];
  today: string;
  stored: 'default' | 'saved';
  revision: number;
  issue: IssueView;
  /** Tournament issues: the neighbouring occurrences that place the phases. */
  previous: EventOccurrence | null;
  next: EventOccurrence | null;
  /** The rules in words, as the page shows them next to the numbers. */
  rules: string[];
  /** Targets that are not keyword groups now; nothing can be counted for them. */
  unknownTargets: string[];
  /** Sub-keywords that no target's keyword group has; they can never match. */
  unknownKeywords: string[];
  phases: EventPhaseSummary[];
  days: EventDay[];
}
