import { z } from 'zod';
import type { HourlySource } from './hourly';

/**
 * Events: a series of recurring tournaments (APL and the like) whose opinions are compared
 * before, during and after one occurrence. Only the occurrences are stored; the three phases
 * are always derived from the neighbouring occurrences of the same series, so adding the next
 * occurrence moves the previous one's "after" and the new one's "before" by itself.
 */
const day = z.iso.date();
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u, '영문 소문자·숫자·하이픈 id');

export const eventOccurrenceSchema = z
  .object({
    id: slug,
    name: z.string().trim().min(1).max(100),
    /** Korean-time days, both included. */
    start: day,
    end: day,
    venue: z.string().trim().max(100).optional(),
  })
  .refine(({ start, end }) => start <= end, '대회 시작일이 종료일보다 늦습니다.');
export type EventOccurrence = z.infer<typeof eventOccurrenceSchema>;

export const eventSeriesSchema = z
  .object({
    id: slug,
    name: z.string().trim().min(1).max(100),
    /** Keyword-group names (keyword settings) whose opinions this series is read through. */
    targets: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
    occurrences: z.array(eventOccurrenceSchema).min(1).max(200),
  })
  .superRefine((series, context) => {
    if (new Set(series.targets).size !== series.targets.length)
      context.addIssue({ code: 'custom', message: '대상이 중복됐습니다.' });
    if (new Set(series.occurrences.map(({ id }) => id)).size !== series.occurrences.length)
      context.addIssue({ code: 'custom', message: '회차 id가 중복됐습니다.' });
    const sorted = sortOccurrences(series.occurrences);
    for (let index = 1; index < sorted.length; index++)
      if ((sorted[index]?.start ?? '') <= (sorted[index - 1]?.end ?? ''))
        context.addIssue({ code: 'custom', message: '같은 시리즈의 회차 기간이 겹칩니다.' });
  });
export type EventSeries = z.infer<typeof eventSeriesSchema>;

export const eventSourceSchema = z.enum(['kakao', 'pokergosu']);
export const eventDefinitionsSchema = z
  .object({
    series: z.array(eventSeriesSchema).max(50),
    /**
     * First Korean day each source was collected. Days before it have no data, so they are
     * shown as missing instead of counted as zero.
     */
    collectedFrom: z.object({ kakao: day, pokergosu: day }),
  })
  .superRefine((value, context) => {
    if (new Set(value.series.map(({ id }) => id)).size !== value.series.length)
      context.addIssue({ code: 'custom', message: '시리즈 id가 중복됐습니다.' });
  });
export type EventDefinitions = z.infer<typeof eventDefinitionsSchema>;

/** Body of the save request: the whole definition plus the revision it was edited from. */
export const eventDefinitionsSaveSchema = z.object({
  revision: z.number().int().min(0),
  definitions: eventDefinitionsSchema,
});

/**
 * Used until a definition is saved. APL's 2026 schedule from acepokerleague.com/series; the
 * 2027 schedule is not announced yet, so the Winter Games "after" phase stays open. Kakao
 * collection began 2026-11-03 and Pokergosu collection 2026-11-12 (first checked day in the DB).
 */
export const defaultEventDefinitions: EventDefinitions = {
  series: [
    {
      id: 'apl',
      name: 'APL',
      targets: ['APL', '포커룰루'],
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
  collectedFrom: { kakao: '2026-11-03', pokergosu: '2026-11-12' },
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
  mixed: number;
  positive: number;
}
export interface EventTargetSummary {
  name: string;
  kakao: EventTally;
  pokergosu: EventTally;
  all: EventTally;
  /** Opinions (not excluded) per collected day, per source; null without collected days. */
  perDay: Record<HourlySource, number | null>;
  /** Kakao opinions per 10,000 Kakao messages of the collected days. */
  per10kMessages: number | null;
  /** Aspects with a negative or mixed opinion, most negative first. */
  aspects: EventAspect[];
}
export interface EventRoom {
  source: HourlySource;
  /** Kakao room id; null for Pokergosu. */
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
  source: HourlySource;
  /** Conversation or post id, for the detail page. */
  id: string;
  target: string;
  label: EventLabel;
  origin: 'ai' | 'human' | null;
  aspect: string | null;
  summary: string | null;
  room: string | null;
  day: string;
  at: number;
}
export interface EventPhaseSource {
  /** The first collected day of the source (event settings). */
  collectedFrom: string;
  /** Null when the phase does not exist (back-to-back occurrences). */
  window: EventPhaseWindow | null;
  /** Days of the window that actually have collected Kakao messages or Pokergosu posts. */
  collectedDays: number;
  /** Records dated inside the phase but before the source was collected; not counted. */
  uncounted: number;
}
export interface EventPhaseSummary {
  key: EventPhaseKey;
  /** The phase by the rule; null ends are open. */
  rule: EventPhaseRule | null;
  /** The days that have arrived, independent of collection; null before the phase begins. */
  from: string | null;
  to: string | null;
  status: EventPhaseStatus | 'none';
  days: number;
  sources: Record<HourlySource, EventPhaseSource>;
  /** Kakao messages of every collected room (excluded rooms left out) on the collected days. */
  messages: number;
  /** Pokergosu posts captured with a publish time on the collected days, keyword or not. */
  forumPosts: number;
  targets: EventTargetSummary[];
  /** Where the series targets were talked about, in order of first appearance. */
  rooms: EventRoom[];
  /** Kakao connection breaks recorded in the phase: messages around them may be missing. */
  gaps: { at: number; reason: string }[];
  /** Opinion records (not excluded): negative, mixed, positive first, then the rest, newest first. */
  records: EventRecord[];
  /** All opinion records of the phase; `records` stops at the cap. */
  recordTotal: number;
}
export interface EventDay {
  day: string;
  phase: EventPhaseKey | null;
  /** Null on a day before the source was collected (no data, not zero). */
  messages: number | null;
  forumPosts: number | null;
  counts: { target: string; source: HourlySource; label: EventLabel; count: number }[];
}
export interface EventSeriesView {
  id: string;
  name: string;
  targets: string[];
  occurrences: (EventOccurrence & {
    phases: Record<EventPhaseKey, EventPhaseRule | null>;
  })[];
}
export interface EventListPayload {
  /** `default` until a definition is saved. */
  stored: 'default' | 'saved';
  revision: number;
  today: string;
  collectedFrom: Record<HourlySource, string>;
  series: EventSeriesView[];
  /** The raw definition, for an editor to send back with `revision`. */
  definitions: EventDefinitions;
}
export interface EventOpinionsPayload {
  readAt: number;
  today: string;
  stored: 'default' | 'saved';
  revision: number;
  series: { id: string; name: string; targets: string[] };
  occurrence: EventOccurrence;
  previous: EventOccurrence | null;
  next: EventOccurrence | null;
  /** The rules in words, as the page shows them next to the numbers. */
  rules: string[];
  /** Series targets that are not keyword groups now; nothing can be counted for them. */
  unknownTargets: string[];
  phases: EventPhaseSummary[];
  days: EventDay[];
}
