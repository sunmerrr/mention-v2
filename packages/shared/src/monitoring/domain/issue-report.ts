import {
  type EventPhaseSummary,
  type EventRecord,
  type EventTally,
  eventLabels,
  type IssueOpinionsPayload,
  type IssueSource,
  type IssueWindowKey,
  issueWindowNames,
} from '../contracts/issues';
import { type OpinionAspect, opinionAspectNames } from './opinion-aspect';

/**
 * The issues page's words and numbers, made from a payload by fixed rules (no AI). Nothing here
 * names a source: every per-source figure walks `payload.sources`, so a new source shows up in
 * the briefing, the table and the caveats without touching this file.
 */

/** A source id, or '' for every source together. */
export type IssueSourceFilter = string;

export const formatCount = (value: number) => value.toLocaleString('ko-KR');
export const formatDecimal = (value: number) =>
  value.toLocaleString('ko-KR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
export const formatPercent = (value: number) => `${(value * 100).toFixed(1)}%`;
export const monthDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
export const dayRange = (from: string | null, to: string | null) =>
  `${from ? monthDay(from) : '처음'} ~ ${to ? monthDay(to) : '열림'}`;
/** Korean wall-clock `M/D HH:mm` of epoch milliseconds. */
export function koreanClock(at: number) {
  const date = new Date(at + 9 * 3_600_000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}
export const windowName = (key: IssueWindowKey) => issueWindowNames[key];
const aspectName = (aspect: string | null) =>
  aspect && aspect in opinionAspectNames
    ? opinionAspectNames[aspect as OpinionAspect]
    : '주제 미지정';

/** The sources a filter covers, in the payload's order. */
export function chosenSources(sources: readonly IssueSource[], filter: IssueSourceFilter) {
  return filter ? sources.filter(({ id }) => id === filter) : [...sources];
}
/** "카톡·포고 합산" for every source, the one name for one source. */
export function sourceLabel(sources: readonly IssueSource[], filter: IssueSourceFilter) {
  const chosen = chosenSources(sources, filter);
  if (chosen.length === 1) return chosen[0]?.name ?? '';
  return `${chosen.map(({ short }) => short).join('·')} 합산`;
}
/** The options of a source picker: every source together, then each one alone. */
export function sourceOptions(sources: readonly IssueSource[]) {
  return [
    { value: '', label: sourceLabel(sources, '') },
    ...(sources.length > 1
      ? sources.map(({ id, name }) => ({ value: id, label: `${name}만` }))
      : []),
  ];
}
export function sourceOf(sources: readonly IssueSource[], id: string) {
  return sources.find((source) => source.id === id);
}
/** The detail page of a record, from its source's `detail` path. */
export function recordPath(
  sources: readonly IssueSource[],
  record: Pick<EventRecord, 'source' | 'id'>,
) {
  return `${sourceOf(sources, record.source)?.detail ?? '/'}${encodeURIComponent(record.id)}`;
}

/** '' as a target: every target of the issue together (a record on two targets counts twice). */
export const ALL_TARGETS = '';
export const matchesTarget = (target: string, name: string) => !target || name === target;

function sumTallies(tallies: EventTally[]): EventTally {
  const sum: EventTally = {
    counts: Object.fromEntries(eventLabels.map((label) => [label, 0])) as EventTally['counts'],
    human: Object.fromEntries(eventLabels.map((label) => [label, 0])) as EventTally['human'],
    stale: 0,
    total: 0,
    opinions: 0,
    completion: null,
  };
  let judged = 0;
  for (const tally of tallies) {
    for (const label of eventLabels) {
      sum.counts[label] += tally.counts[label];
      sum.human[label] += tally.human[label];
    }
    sum.stale += tally.stale;
    sum.total += tally.total;
    sum.opinions += tally.opinions;
    judged += (tally.completion ?? 0) * tally.total;
  }
  sum.completion = sum.total ? judged / sum.total : null;
  return sum;
}

export function tallyOf(
  phase: EventPhaseSummary,
  target: string,
  filter: IssueSourceFilter,
): EventTally | undefined {
  const own = phase.targets.filter(({ name }) => matchesTarget(target, name));
  if (!own.length) return undefined;
  const pick = own.map((item) => (filter ? item.bySource[filter] : item.all));
  if (pick.some((tally) => !tally)) return undefined;
  return target ? pick[0] : sumTallies(pick as EventTally[]);
}
export const humanTotal = (tally: EventTally) =>
  eventLabels.reduce((sum, label) => sum + tally.human[label], 0);
export const begun = (phase: EventPhaseSummary) =>
  phase.status === 'past' || phase.status === 'ongoing';

/** Days of a window on which a chosen source collected anything: the divisor of a daily mean. */
export function dataDays(
  payload: Pick<IssueOpinionsPayload, 'days' | 'sources'>,
  key: IssueWindowKey,
  filter: IssueSourceFilter,
) {
  const ids = chosenSources(payload.sources, filter).map(({ id }) => id);
  return payload.days.filter(
    (day) => day.phase === key && ids.some((id) => (day.volume[id] ?? 0) > 0),
  ).length;
}
const perDay = (count: number, days: number) => (days ? count / days : null);
function change(now: number | null, before: number | null) {
  if (now === null || before === null) return '-';
  if (before === 0) return now > 0 ? '새로 생김' : '변화 없음';
  const value = ((now - before) / before) * 100;
  return `${value >= 0 ? '+' : ''}${value.toFixed(0)}%`;
}

/** The coverage caveats of one window, each a few words; empty when there are none. */
export function caveats(
  payload: Pick<IssueOpinionsPayload, 'days' | 'sources'>,
  phase: EventPhaseSummary,
  filter: IssueSourceFilter,
) {
  const notes: string[] = [];
  for (const source of chosenSources(payload.sources, filter)) {
    const info = phase.sources[source.id];
    const window = info?.window;
    if (!info || !window || window.status === 'upcoming') continue;
    if (window.missingDays > 0)
      notes.push(
        `${source.name} 수집 시작(${monthDay(info.collectedFrom)}) 전 ${window.missingDays}일 데이터 없음`,
      );
    const silent = payload.days.filter(
      (day) => day.phase === phase.key && day.volume[source.id] === 0,
    );
    if (silent.length)
      notes.push(
        `${source.name} 0건인 날(수집 끊김 추정) ${silent.map(({ day }) => monthDay(day)).join(', ')}`,
      );
    if (info.uncounted) notes.push(`${source.name} 수집 전 날짜 기록 ${info.uncounted}건 제외`);
    const gaps = phase.gaps.filter((gap) => gap.source === source.id);
    if (gaps.length)
      notes.push(`${source.name} 연결 재시작 ${gaps.length}회 — 그 무렵 기록 누락 가능`);
  }
  return notes;
}

export interface BriefingLine {
  key: string;
  /** The window the line is about, for its colour mark; null for lines across windows. */
  phase: IssueWindowKey | null;
  text: string;
  /** The strongest evidence line: the quote links to `evidence`. */
  evidence?: { record: EventRecord; quote: string; tail: string };
}
export interface Briefing {
  title: string;
  lines: BriefingLine[];
  /** Completion and collection of the main window, with its caveats. */
  footnote: string | null;
  /** Completion of the main window, for a meter beside the footnote. */
  completion: number | null;
  notes: string[];
  /** Set for the every-target briefing: drawn as bars instead of the target lines. */
  bars: TargetBars | null;
}

function negatives(phase: EventPhaseSummary, target: string) {
  const merged = new Map<string | null, EventPhaseSummary['targets'][number]['aspects'][number]>();
  for (const own of phase.targets.filter(({ name }) => matchesTarget(target, name)))
    for (const row of own.aspects) {
      const entry = merged.get(row.aspect) ?? {
        aspect: row.aspect,
        negative: 0,
        strongNegative: 0,
        mixed: 0,
        positive: 0,
      };
      entry.negative += row.negative;
      entry.strongNegative += row.strongNegative;
      entry.mixed += row.mixed;
      entry.positive += row.positive;
      merged.set(row.aspect, entry);
    }
  const aspects = [...merged.values()].sort((a, b) => b.negative - a.negative);
  return {
    aspects,
    total: aspects.reduce((sum, row) => sum + row.negative, 0),
    strong: aspects.reduce((sum, row) => sum + row.strongNegative, 0),
    fairness: aspects.find(({ aspect }) => aspect === 'fairness')?.negative ?? 0,
  };
}

function tournamentLines(payload: IssueOpinionsPayload, target: string, filter: string) {
  const lines: BriefingLine[] = [];
  const started = payload.phases.filter(begun);
  const current = started.at(-1);
  const previous = started.at(-2);
  if (current) {
    const tally = tallyOf(current, target, filter);
    const negative = tally?.counts.negative ?? 0;
    const now = perDay(negative, dataDays(payload, current.key, filter));
    const nowText = now === null ? '-' : formatDecimal(now);
    if (previous) {
      const before = perDay(
        tallyOf(previous, target, filter)?.counts.negative ?? 0,
        dataDays(payload, previous.key, filter),
      );
      lines.push({
        key: 'mean',
        phase: current.key,
        text: `${windowName(current.key)} 구간 하루 평균 부정 ${nowText}건 — ${windowName(previous.key)}(${before === null ? '-' : formatDecimal(before)}건) 대비 ${change(now, before)}`,
      });
    } else
      lines.push({
        key: 'mean',
        phase: current.key,
        text: `${windowName(current.key)} 구간 하루 평균 부정 ${nowText}건 · 의견 ${formatCount(tally?.opinions ?? 0)}건 중 부정 ${tally?.opinions ? formatPercent(negative / tally.opinions) : '-'}`,
      });
    const own = negatives(current, target);
    if (previous) {
      const then = negatives(previous, target);
      const daysNow = dataDays(payload, current.key, '') || 1;
      const daysThen = dataDays(payload, previous.key, '') || 1;
      const rise = own.aspects
        .map((row) => ({
          aspect: row.aspect,
          delta:
            row.negative / daysNow -
            (then.aspects.find((item) => item.aspect === row.aspect)?.negative ?? 0) / daysThen,
        }))
        .sort((a, b) => b.delta - a.delta)[0];
      if (rise && rise.delta > 0)
        lines.push({
          key: 'aspect',
          phase: current.key,
          text: `가장 많이 늘어난 불만 측면: ${aspectName(rise.aspect)}(하루 +${formatDecimal(rise.delta)}건)`,
        });
    } else if (own.aspects[0])
      lines.push({
        key: 'aspect',
        phase: current.key,
        text: `가장 많은 불만 측면: ${aspectName(own.aspects[0].aspect)} ${formatCount(own.aspects[0].negative)}건(부정의 ${own.total ? formatPercent(own.aspects[0].negative / own.total) : '-'})`,
      });
    const rooms = current.rooms.filter((room) => !filter || room.source === filter).slice(0, 3);
    const first = rooms[0];
    if (first)
      lines.push({
        key: 'rooms',
        phase: current.key,
        text: `처음 나온 방: ${first.room}(${koreanClock(first.firstAt)})${
          rooms.length > 1
            ? `, 이어서 ${rooms
                .slice(1)
                .map(({ room }) => room)
                .join('·')}`
            : ''
        }`,
      });
  }
  const waiting = payload.phases.filter((phase) => phase.status === 'upcoming' && phase.rule?.from);
  if (waiting.length)
    lines.push({
      key: 'upcoming',
      phase: null,
      text: waiting
        .map(
          (phase) => `${windowName(phase.key)}: ${monthDay(phase.rule?.from as string)}부터 집계`,
        )
        .join(' · '),
    });
  return lines;
}

function periodLines(payload: IssueOpinionsPayload, target: string, filter: string) {
  const lines: BriefingLine[] = [];
  const period = payload.phases.find(({ key }) => key === 'period');
  const baseline = payload.phases.find(({ key }) => key === 'baseline');
  if (!period || !begun(period)) {
    if (period?.rule?.from)
      lines.push({
        key: 'upcoming',
        phase: 'period',
        text: `이슈 기간: ${monthDay(period.rule.from)}부터 집계`,
      });
    return lines;
  }
  const tally = tallyOf(period, target, filter);
  const negative = tally?.counts.negative ?? 0;
  lines.push({
    key: 'total',
    phase: 'period',
    text: `${dayRange(period.from, period.to)} ${period.days}일 합계: 의견 ${formatCount(tally?.opinions ?? 0)}건, 부정 ${formatCount(negative)}건(${tally?.opinions ? formatPercent(negative / tally.opinions) : '-'})`,
  });
  if (baseline && begun(baseline)) {
    const now = perDay(negative, dataDays(payload, 'period', filter));
    const before = perDay(
      tallyOf(baseline, target, filter)?.counts.negative ?? 0,
      dataDays(payload, 'baseline', filter),
    );
    lines.push({
      key: 'compare',
      phase: 'baseline',
      text: `비교 기간(${dayRange(baseline.from, baseline.to)}) 대비 하루 부정 ${before === null ? '-' : formatDecimal(before)} → ${now === null ? '-' : formatDecimal(now)}건 (${change(now, before)})`,
    });
  }
  const own = negatives(period, target);
  lines.push({
    key: 'fairness',
    phase: 'period',
    text: `부정 중 공정성·확률 ${formatCount(own.fairness)}건(${own.total ? formatPercent(own.fairness / own.total) : '-'}) · 뚜렷한 부정 ${formatCount(own.strong)}건 (${sourceLabel(payload.sources, '')})`,
  });
  const rooms = [...period.rooms]
    .filter((room) => !filter || room.source === filter)
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);
  if (rooms.length)
    lines.push({
      key: 'rooms',
      phase: 'period',
      text: `상위 방: ${rooms.map(({ room, total }) => `${room} ${formatCount(total)}건`).join(' · ')}`,
    });
  // Records come sorted: negative first, those whose summary names a sub-keyword first.
  const strongest = period.records.find(
    (record) =>
      matchesTarget(target, record.target) &&
      record.label === 'negative' &&
      (!filter || record.source === filter),
  );
  if (strongest) {
    const quote = strongest.summary || '요지 없음';
    const tail = `— ${strongest.room || sourceOf(payload.sources, strongest.source)?.name || ''} · ${koreanClock(strongest.at)}`;
    lines.push({
      key: 'evidence',
      phase: 'period',
      text: `가장 강한 근거: "${quote}" ${tail}`,
      evidence: { record: strongest, quote, tail },
    });
  }
  return lines;
}

/**
 * Every target of the main window in one line each, so a quiet target shows as 0, not missing.
 * "적음": fewer opinions than days with data (under one a day).
 */
export interface TargetBar {
  name: string;
  opinions: number;
  negative: number;
  positive: number;
  /** Negative opinions a day in the main window. */
  negativePerDay: number;
  /** The same in the window before it, when there is one with data. */
  previousPerDay: number | null;
}
export interface TargetBars {
  phase: IssueWindowKey;
  previous: IssueWindowKey | null;
  days: number;
  rows: TargetBar[];
  /** Fewer opinions than days with data: listed together instead of drawn. */
  few: { name: string; opinions: number }[];
}
/** Every target of the latest begun window, by volume, for the briefing chart. */
export function targetBars(
  payload: IssueOpinionsPayload,
  filter: IssueSourceFilter,
): TargetBars | null {
  const started = payload.phases.filter(begun);
  const main = started.at(-1);
  if (!main) return null;
  const prev = started.at(-2);
  const days = dataDays(payload, main.key, filter);
  const prevDays = prev ? dataDays(payload, prev.key, filter) : 0;
  const all = payload.issue.targets
    .map((name): TargetBar => {
      const tally = tallyOf(main, name, filter);
      const before = prev && prevDays ? tallyOf(prev, name, filter) : undefined;
      const negative = tally?.counts.negative ?? 0;
      return {
        name,
        opinions: tally?.opinions ?? 0,
        negative,
        positive: tally?.counts.positive ?? 0,
        negativePerDay: days ? negative / days : 0,
        previousPerDay: before ? before.counts.negative / prevDays : null,
      };
    })
    .sort((a, b) => b.opinions - a.opinions);
  // A target with fewer opinions than days says little on its own; list those together.
  const isFew = ({ opinions }: TargetBar) => !days || opinions < days;
  return {
    phase: main.key,
    previous: prev && prevDays ? prev.key : null,
    days,
    rows: all.filter((row) => !isFew(row)),
    few: all.filter(isFew).map(({ name, opinions }) => ({ name, opinions })),
  };
}

export function targetLines(payload: IssueOpinionsPayload, filter: IssueSourceFilter) {
  const bars = targetBars(payload, filter);
  if (!bars) return [];
  const lines = bars.rows.map(
    ({ name, opinions, negative, negativePerDay }): BriefingLine => ({
      key: `target:${name}`,
      phase: bars.phase,
      text: `${name}: 의견 ${formatCount(opinions)}건 · 부정 ${formatPercent(negative / opinions)} (하루 ${formatDecimal(negativePerDay)}건)`,
    }),
  );
  if (bars.few.length > 0)
    lines.push({
      key: 'target:few',
      phase: bars.phase,
      text: `의견이 적은 대상: ${bars.few.map(({ name, opinions }) => `${name} ${formatCount(opinions)}건`).join(' · ')}`,
    });
  return lines;
}

export function issueBriefing(
  payload: IssueOpinionsPayload,
  target: string,
  filter: IssueSourceFilter,
): Briefing {
  const every = !target && payload.issue.targets.length > 1;
  const lines = every
    ? [
        ...targetLines(payload, filter),
        ...tournamentLines(payload, target, filter).filter(({ key }) => key === 'upcoming'),
      ]
    : payload.issue.kind === 'period'
      ? periodLines(payload, target, filter)
      : tournamentLines(payload, target, filter);
  const main =
    payload.issue.kind === 'period'
      ? payload.phases.find(({ key }) => key === 'period')
      : payload.phases.filter(begun).at(-1);
  const tally = main && tallyOf(main, target, filter);
  const footnote =
    main && tally && begun(main)
      ? `${windowName(main.key)} 판정 완료율 ${tally.completion === null ? '-' : formatPercent(tally.completion)} (사람 판정 ${formatCount(humanTotal(tally))}건)${chosenSources(
          payload.sources,
          filter,
        )
          .map(
            (source) =>
              ` · ${source.name} 수집 ${main.sources[source.id]?.collectedDays ?? 0}/${main.sources[source.id]?.window?.days ?? 0}일`,
          )
          .join('')}`
      : null;
  return {
    title: `브리핑 · ${target || (payload.issue.allTargets ? '모든 대상' : payload.issue.targets.join('·'))}`,
    lines,
    footnote,
    completion: tally?.completion ?? null,
    notes: main ? caveats(payload, main, filter) : [],
    bars: every ? targetBars(payload, filter) : null,
  };
}

export interface IssueTableRow {
  target: string;
  key: IssueWindowKey;
  range: string;
  /** Set when the window has nothing to count yet ("12/23부터 집계"). */
  waiting: string | null;
  opinions: number;
  perDay: number | null;
  negativeShare: number | null;
  completion: number | null;
  /** Per chosen source: opinions per 10,000 of what it collected. */
  per10k: { source: string; value: number | null }[];
  notes: string[];
}
/** One row per target and window: the comparison table, every number shown once. */
export function issueTableRows(
  payload: IssueOpinionsPayload,
  filter: IssueSourceFilter,
): IssueTableRow[] {
  const chosen = chosenSources(payload.sources, filter);
  return payload.issue.targets.flatMap((target) =>
    payload.phases.map((phase) => {
      const tally = tallyOf(phase, target, filter);
      const own = phase.targets.find(({ name }) => name === target);
      const open = begun(phase) && tally;
      return {
        target,
        key: phase.key,
        range: phase.from ? dayRange(phase.from, phase.to) : '',
        waiting: open
          ? null
          : phase.status === 'upcoming' && phase.rule?.from
            ? `${monthDay(phase.rule.from)}부터 집계`
            : '구간 없음',
        opinions: tally?.opinions ?? 0,
        perDay: perDay(tally?.opinions ?? 0, dataDays(payload, phase.key, filter)),
        negativeShare: tally?.opinions ? tally.counts.negative / tally.opinions : null,
        completion: tally?.completion ?? null,
        per10k: chosen.map(({ id }) => ({ source: id, value: own?.per10k[id] ?? null })),
        notes: caveats(payload, phase, filter),
      };
    }),
  );
}
