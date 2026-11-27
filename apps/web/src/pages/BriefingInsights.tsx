import type { CombinedPayload } from '@app/shared/monitoring/application/combined';
import type {
  EmergingTerm,
  RepresentativeOpinion,
} from '@app/shared/monitoring/domain/briefing-insights';
import { shareSampleMinimum } from '@app/shared/monitoring/domain/briefing-insights';
import { opinionAspectNames } from '@app/shared/monitoring/domain/opinion-aspect';
import { AlertTriangle, ArrowUpRight, Info, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { type BriefingSource, combinedKeywordHref } from '../combined-query';
import { Badge, ReportSection, Text, TextLink, Tooltip } from '../design-system';
import { relatedHref } from '../navigation';

type Insights = CombinedPayload['insights'];
const sourceLabels = { kakao: '카톡', pokergosu: '포커고수' } as const;
const count = (n: number) => n.toLocaleString('ko-KR');
const percent = (share: number) => `${Math.round(share * 100)}%`;
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const dayFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
});

function comparisonLabel(insights: Insights) {
  const pair = insights.comparison;
  if (!pair) return '';
  return `지난주(${shortDay(pair.current.start)}~${shortDay(pair.current.through)})를 2주 전(${shortDay(pair.previous.start)}~${shortDay(pair.previous.through)})과 비교했습니다.`;
}

function shareDelta(from: number, to: number) {
  const points = Math.round((to - from) * 100);
  return `${points > 0 ? '+' : points < 0 ? '−' : '±'}${Math.abs(points)}%p`;
}

function mentionDelta(from: number, to: number) {
  if (!from) return to ? '새로 집계' : '변화 없음';
  const rate = Math.round(((to - from) / from) * 100);
  return `${rate > 0 ? '+' : rate < 0 ? '−' : '±'}${Math.abs(rate)}%`;
}

type Metric = 'mentions' | 'positive' | 'negative';
const metricLabels: Record<Metric, string> = {
  mentions: '언급',
  positive: '긍정 비율',
  negative: '부정 비율',
};

/** Rising negative or falling positive share reads as a warning; volume is neutral. */
function signalOf(metric: Metric, from: number, to: number) {
  if (to === from || metric === 'mentions') return 'neutral';
  return to > from === (metric === 'positive') ? 'good' : 'bad';
}

function DeltaChip({ metric, from, to }: { metric: Metric; from: number; to: number }) {
  const Icon = to > from ? TrendingUp : to < from ? TrendingDown : Minus;
  return (
    <span className="ds-briefing-delta" data-signal={signalOf(metric, from, to)}>
      <Icon size={13} aria-hidden="true" />
      {metric === 'mentions' ? mentionDelta(from, to) : shareDelta(from, to)}
    </span>
  );
}

function Values({ metric, from, to }: { metric: Metric; from: number; to: number }) {
  const format = (value: number) => (metric === 'mentions' ? `${count(value)}건` : percent(value));
  return (
    <span className="ds-briefing-values">
      <span className="ds-briefing-values-from">{format(from)}</span>
      <span className="ds-briefing-arrow" aria-hidden="true">
        →
      </span>
      <span className="ds-briefing-values-to">{format(to)}</span>
    </span>
  );
}

type Weekly = CombinedPayload['weekly'];
type WeekValue = NonNullable<Weekly['rows'][number]['values'][number]>;
type Notable = Insights['notable'][number];

const position = (value: number, top: number) => `${Math.min(Math.max(value / top, 0), 1) * 100}%`;

/** One move on a shared axis: a hollow dot for the week before, an arrowhead for last week. */
function ChangeArrow({ change, top }: { change: Notable; top: number }) {
  const from = position(change.from, top);
  const to = position(change.to, top);
  const rising = change.to >= change.from;
  return (
    <span className="ds-briefing-arrow-track">
      <span
        className="ds-briefing-arrow-line"
        style={{
          insetInlineStart: rising ? from : to,
          insetInlineEnd: `calc(100% - ${rising ? to : from})`,
        }}
      />
      <span className="ds-briefing-arrow-dot" style={{ insetInlineStart: from }} />
      <span
        className="ds-briefing-arrow-head"
        data-direction={rising ? 'right' : 'left'}
        style={{ insetInlineStart: to }}
      />
    </span>
  );
}

function Axis({ ticks }: { ticks: { at: number; label: string }[] }) {
  return (
    <div className="ds-briefing-arrow-row ds-briefing-arrow-axis" aria-hidden="true">
      <span />
      <span className="ds-briefing-arrow-scale">
        {ticks.map(({ at, label }) => (
          <span key={label} style={{ insetInlineStart: `${at * 100}%` }}>
            {label}
          </span>
        ))}
      </span>
      <span />
    </div>
  );
}

function sampleNote(change: Notable, value: WeekValue | null) {
  if (!value) return '';
  if (change.kind === 'mentions') return `지난주 분류 ${count(value.classified)}건`;
  return `지난주 분류 ${count(value.classified)}건 중 ${count(value[change.kind])}건`;
}

function ArrowGroup({
  title,
  changes,
  top,
  ticks,
  weekly,
  current,
  day,
  source,
}: {
  title: string;
  changes: Notable[];
  top: number;
  ticks: { at: number; label: string }[];
  weekly: Weekly;
  current: number;
  day: string;
  source?: BriefingSource;
}) {
  if (!changes.length) return null;
  return (
    <section className="ds-briefing-arrow-group" aria-label={title}>
      <Text as="p" size="1" weight="bold" color="gray">
        {title}
      </Text>
      <Axis ticks={ticks} />
      <ul className="ds-briefing-arrow-list">
        {changes.map((change) => {
          const row = weekly.rows.find(({ name }) => name === change.target);
          return (
            <li
              key={`${change.target}:${change.kind}`}
              className="ds-briefing-arrow-row"
              data-signal={signalOf(change.kind, change.from, change.to)}
            >
              <span className="ds-briefing-arrow-label">
                <span>
                  <TextLink asChild weight="bold">
                    <Link to={combinedKeywordHref(change.target, day, source)}>
                      {change.target}
                    </Link>
                  </TextLink>{' '}
                  <span
                    className="ds-chart-tone-label ds-briefing-arrow-metric"
                    data-tone={change.kind === 'mentions' ? undefined : change.kind}
                  >
                    {metricLabels[change.kind]}
                  </span>
                </span>
                <span className="ds-briefing-arrow-sample">
                  {sampleNote(change, row?.values[current] ?? null)}
                </span>
              </span>
              <ChangeArrow change={change} top={top} />
              <span className="ds-briefing-arrow-value">
                <Values metric={change.kind} from={change.from} to={change.to} />
                <DeltaChip metric={change.kind} from={change.from} to={change.to} />
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function niceTop(value: number) {
  const step = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  return Math.ceil(value / step) * step;
}

interface Mix {
  positive: number;
  other: number;
  negative: number;
  classified: number;
}

function mixOf(value: WeekValue | null | undefined): Mix | null {
  if (!value?.classified) return null;
  const positive = value.positive / value.classified;
  const negative = value.negative / value.classified;
  return { positive, negative, other: 1 - positive - negative, classified: value.classified };
}

interface KeywordMix {
  name: string;
  from: Mix;
  to: Mix;
  /** Last week's stance counts per source, present on the combined report. */
  sources?: WeekValue['sources'];
}

type Stance = 'negative' | 'positive';
type Week = { start: string; through: string };

/** The evidence page for one keyword, stance and week, opened on the given source's tab. */
function evidenceHref(
  target: string,
  stance: Stance,
  week: Week,
  origin: string,
  source?: keyof typeof sourceLabels,
) {
  const filters = new URLSearchParams({
    target,
    label: stance,
    from: week.start,
    through: week.through,
    ...(source ? { source } : {}),
  });
  return relatedHref(`/evidence?${filters}`, origin);
}

const stances = [
  { key: 'negative', name: '부정' },
  { key: 'positive', name: '긍정' },
] as const;

/** All changed keywords on one 0-100% axis: per keyword, negative then positive, two weeks ago beside last week. */
/** Hover text for one stance: both weeks with counts, and last week's negative reason when there is one. */
function StanceTip({
  keyword,
  stance,
  from,
  to,
  reason,
}: {
  keyword: string;
  stance: (typeof stances)[number];
  from: Mix;
  to: Mix;
  reason?: string;
}) {
  const share = (mix: Mix) => mix[stance.key];
  const records = (mix: Mix) => Math.round(share(mix) * mix.classified);
  return (
    <span className="ds-briefing-tip">
      <b>
        {keyword} {stance.name} 비율
      </b>
      <span>
        2주 전 {percent(share(from))} → 지난주 {percent(share(to))} (
        {shareDelta(share(from), share(to))})
      </span>
      <span>
        분류 {count(from.classified)}건 중 {count(records(from))}건 → {count(to.classified)}건 중{' '}
        {count(records(to))}건
      </span>
      {Math.min(from.classified, to.classified) < shareSampleMinimum && (
        <span>분류가 {shareSampleMinimum}건 미만인 주가 있어 표본이 적습니다.</span>
      )}
      {reason && (
        <span className="ds-briefing-tip-reason">
          <b>지난주 {stance.name} 의견</b> {reason}
        </span>
      )}
    </span>
  );
}

/** Moves smaller than this read as flat, so they get no ▲/▼ or color. */
const trendMinimum = 0.03;
/** Bars at least this tall carry their percent inside; shorter ones show it on top. */
const insideMinimum = 0.15;

/** A bar's share with its record count beneath, so a big percent from a thin week reads as such. */
function ColumnValue({ share, records }: { share: number; records: number }) {
  return (
    <span className="ds-briefing-column-value">
      {percent(share)}
      <small>{count(records)}건</small>
    </span>
  );
}

/** The percentage-point move printed above last week's bar, in its stance's color. */
function ColumnChange({
  stance,
  from,
  to,
}: {
  stance: 'negative' | 'positive';
  from: number;
  to: number;
}) {
  const points = Math.round((to - from) * 100);
  if (Math.abs(to - from) < trendMinimum)
    return <span className="ds-briefing-column-change">{shareDelta(from, to)}</span>;
  return (
    <span className="ds-briefing-column-change" data-stance={stance}>
      {Math.abs(points)}%p
      {points > 0 ? '▲' : '▼'}
    </span>
  );
}

/** One stance's two bars. Hover explains them; clicking the bars opens last week's records. */
function StanceColumns({
  keyword,
  stance,
  week,
  origin,
  source,
  tip,
  children,
}: {
  keyword: string;
  stance: Stance;
  week: Week;
  origin: string;
  source?: BriefingSource;
  tip: ReactNode;
  children: ReactNode;
}) {
  const name = stances.find(({ key }) => key === stance)?.name ?? '';
  const href = evidenceHref(keyword, stance, week, origin, source);
  return (
    <Tooltip content={tip}>
      <Link
        className="ds-briefing-column-group"
        data-stance={stance}
        aria-label={`${keyword} 지난주 ${name} 의견 보기`}
        to={href}
      >
        {children}
      </Link>
    </Tooltip>
  );
}

function KeywordColumnsChart({
  keywords,
  reasons,
  week,
  day,
  source,
  linkKeywords = true,
}: {
  keywords: KeywordMix[];
  reasons: Insights['weekReasons'];
  week: Week;
  day: string;
  source?: BriefingSource;
  /** Off on a keyword's own page, where its name would link to itself. */
  linkKeywords?: boolean;
}) {
  const origin = source ? `/${source}` : '/';
  return (
    <div className="ds-briefing-chart">
      <div className="ds-briefing-chart-y" aria-hidden="true">
        {[1, 0.75, 0.5, 0.25, 0].map((at) => (
          <span key={at} style={{ insetBlockStart: `${(1 - at) * 100}%` }}>
            {percent(at)}
          </span>
        ))}
      </div>
      <div className="ds-briefing-chart-scroll">
        <div className="ds-briefing-chart-groups">
          {keywords.map(({ name, from, to }) => (
            <div key={name} className="ds-briefing-chart-group">
              <div className="ds-briefing-chart-plot">
                {stances.map((stanceItem) => {
                  const { key, name: stance } = stanceItem;
                  const reason = reasons.find((row) => row.target === name)?.[key][0]?.summary;
                  return (
                    <StanceColumns
                      key={key}
                      keyword={name}
                      stance={key}
                      week={week}
                      origin={origin}
                      source={source}
                      tip={
                        <StanceTip
                          keyword={name}
                          stance={stanceItem}
                          from={from}
                          to={to}
                          reason={reason}
                        />
                      }
                    >
                      {[
                        { week: 'previous', label: '2주 전', mix: from },
                        { week: 'current', label: '지난주', mix: to },
                      ]
                        .map(({ week: column, label, mix }) => ({
                          column,
                          label,
                          share: mix[key],
                          records: Math.round(mix[key] * mix.classified),
                        }))
                        .map(({ column, label, share, records }) => (
                          <span
                            key={column}
                            className="ds-briefing-column"
                            data-week={column}
                            role="img"
                            aria-label={`${name} ${stance} ${label} ${percent(share)}, ${count(records)}건`}
                          >
                            <span className="ds-briefing-column-track">
                              {column === 'current' && (
                                <ColumnChange stance={key} from={from[key]} to={to[key]} />
                              )}
                              {share < insideMinimum && (
                                <ColumnValue share={share} records={records} />
                              )}
                              <span
                                className="ds-briefing-column-fill"
                                style={{ blockSize: `${Math.max(share, 0.01) * 100}%` }}
                              >
                                {share >= insideMinimum && (
                                  <ColumnValue share={share} records={records} />
                                )}
                              </span>
                            </span>
                          </span>
                        ))}
                    </StanceColumns>
                  );
                })}
              </div>
              <div className="ds-briefing-chart-stances" aria-hidden="true">
                {stances.map(({ key, name: stance }) => (
                  <span key={key} className="ds-chart-tone-label" data-tone={key}>
                    {stance}
                  </span>
                ))}
              </div>
              {linkKeywords ? (
                <TextLink asChild weight="bold" size="2" className="ds-briefing-chart-keyword">
                  <Link to={combinedKeywordHref(name, day, source)}>{name}</Link>
                </TextLink>
              ) : (
                <Text weight="bold" size="2" className="ds-briefing-chart-keyword">
                  {name}
                </Text>
              )}
              <span
                className="ds-briefing-chart-sample"
                data-thin={
                  Math.min(from.classified, to.classified) < shareSampleMinimum ? 'true' : undefined
                }
              >
                분류 {count(from.classified)} → {count(to.classified)}건
                {Math.min(from.classified, to.classified) < shareSampleMinimum && ' · 표본 적음'}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The info tooltip and the two week swatches above a stance column chart. */
function ColumnLegend({ pair }: { pair: NonNullable<Insights['comparison']> }) {
  return (
    <div className="ds-briefing-column-legend">
      <Tooltip
        content={`두 주 모두 분류된 의견이 있는 키워드를 보여줍니다. 막대는 분류된 의견 중 부정·긍정 비율이고, 분류가 ${shareSampleMinimum}건 미만인 주가 있으면 표본 적음으로 표시합니다. 막대에 마우스를 올리면 건수와 설명이 나오고, 누르면 지난주 의견 목록으로 이동합니다.`}
      >
        <button type="button" className="ds-briefing-info">
          긍정·부정 비율 변화
          <Info size={12} aria-hidden="true" />
        </button>
      </Tooltip>
      <span>
        <span className="ds-briefing-legend-swatch" data-week="previous" />
        2주 전 {shortDay(pair.previous.start)}
      </span>
      <span>
        <span className="ds-briefing-legend-swatch" data-week="current" />
        지난주 {shortDay(pair.current.start)}
      </span>
    </div>
  );
}

/** Last week's negative records must reach this before any rise counts as a surge. */
const surgeMinimum = 3;
/** A count rise of at least this rate (and {@link surgeMinimum} records) is a surge. */
const surgeRate = 0.5;
/** A share rise of at least this many points, on samples of {@link shareSampleMinimum}+, is a surge. */
const surgePoints = 0.1;

type WeekTotals = { mentions: number; classified: number; negative: number; positive: number };
function totalsOf(values: (WeekValue | null | undefined)[]): WeekTotals {
  return values.reduce<WeekTotals>(
    (sum, value) => ({
      mentions: sum.mentions + (value?.mentions ?? 0),
      classified: sum.classified + (value?.classified ?? 0),
      negative: sum.negative + (value?.negative ?? 0),
      positive: sum.positive + (value?.positive ?? 0),
    }),
    { mentions: 0, classified: 0, negative: 0, positive: 0 },
  );
}

/** Why a keyword's negative side surged last week, or null when it did not. */
function negativeSurge(from: WeekTotals, to: WeekTotals) {
  if (to.negative < surgeMinimum) return null;
  const added = to.negative - from.negative;
  const countSurge =
    added >= surgeMinimum && (!from.negative || added / from.negative >= surgeRate);
  const comparable = Math.min(from.classified, to.classified) >= shareSampleMinimum;
  const shareMove = comparable ? to.negative / to.classified - from.negative / from.classified : 0;
  // A share can climb while the count falls on a thinner week; that is not a surge.
  if (added <= 0 || (!countSurge && shareMove < surgePoints)) return null;
  return { added, shareMove: comparable ? shareMove : null };
}

function countDelta(from: number, to: number) {
  const added = to - from;
  const sign = added > 0 ? '+' : added < 0 ? '−' : '±';
  return `${sign}${count(Math.abs(added))}건${from ? ` (${mentionDelta(from, to)})` : ''}`;
}

function SummaryTile({
  label,
  tone,
  from,
  to,
  share,
}: {
  label: string;
  tone?: Stance;
  from: number;
  to: number;
  share?: string;
}) {
  return (
    <div className="ds-briefing-kpi">
      <span className="ds-chart-tone-label" data-tone={tone}>
        {label}
      </span>
      <strong>{count(to)}건</strong>
      <span
        className="ds-briefing-kpi-delta"
        data-stance={tone}
        data-flat={from === to || undefined}
      >
        {from !== to && (to > from ? '▲' : '▼')} {countDelta(from, to)}
      </span>
      <span className="ds-briefing-kpi-note">2주 전 {count(from)}건</span>
      {share && <span className="ds-briefing-kpi-note">{share}</span>}
    </div>
  );
}

/**
 * The top of a report: keywords whose negative side surged last week, then last week's counts
 * against the week before. With a target it reads that keyword alone.
 */
export function WeekSummaryCard({
  insights,
  weekly,
  source,
  target,
}: {
  insights: Insights;
  weekly: Weekly;
  source?: BriefingSource;
  target?: string;
}) {
  const pair = insights.comparison;
  if (!pair) return null;
  const current = weekly.weeks.findIndex(({ start }) => start === pair.current.start);
  const previous = weekly.weeks.findIndex(({ start }) => start === pair.previous.start);
  const rows = weekly.rows.filter(({ name }) => !target || name === target);
  const from = totalsOf(rows.map(({ values }) => values[previous]));
  const to = totalsOf(rows.map(({ values }) => values[current]));
  const origin = source ? `/${source}` : '/';
  const surges = rows.flatMap(({ name, values }) => {
    const before = totalsOf([values[previous]]);
    const after = totalsOf([values[current]]);
    const surge = negativeSurge(before, after);
    return surge ? [{ name, before, after, ...surge }] : [];
  });
  const share = (totals: WeekTotals, stance: Stance) =>
    totals.classified ? percent(totals[stance] / totals.classified) : '';
  const shareLine = (stance: Stance) => {
    const now = share(to, stance);
    const before = share(from, stance);
    if (!now) return '';
    return before ? `비율 ${before} → ${now}` : `비율 ${now}`;
  };
  return (
    <ReportSection card title="지난주 요약" description={comparisonLabel(insights)}>
      <div className="ds-briefing-summary">
        <section
          className="ds-briefing-surge"
          data-alert={surges.length > 0 || undefined}
          aria-label="부정 급증"
        >
          <div className="ds-briefing-surge-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <b>{surges.length ? `부정 급증 ${surges.length}건` : '부정 급증 없음'}</b>
            <Tooltip
              content={`지난주 부정이 ${surgeMinimum}건 이상이면서, 2주 전보다 부정 건수가 ${surgeMinimum}건 이상·${Math.round(surgeRate * 100)}% 이상 늘었거나 부정 비율이 ${Math.round(surgePoints * 100)}%p 이상 오른 키워드입니다. 비율은 두 주 모두 분류 ${shareSampleMinimum}건 이상일 때만 봅니다.`}
            >
              <button type="button" className="ds-briefing-info" aria-label="부정 급증 기준">
                <Info size={12} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
          {surges.length > 0 ? (
            <ul>
              {surges.map((surge) => (
                <li key={surge.name}>
                  <Link to={evidenceHref(surge.name, 'negative', pair.current, origin, source)}>
                    <b>{surge.name}</b> 부정 {count(surge.after.negative)}건
                    <span>
                      {' '}
                      · 2주 전 {count(surge.before.negative)}건보다{' '}
                      {countDelta(surge.before.negative, surge.after.negative)}
                      {surge.shareMove !== null &&
                        ` · 비율 ${percent(surge.before.negative / surge.before.classified)} → ${percent(surge.after.negative / surge.after.classified)}`}
                    </span>
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Text as="p" size="2" color="gray">
              {target
                ? `${target}의 부정은 급증하지 않았습니다.`
                : '부정이 급증한 키워드가 없습니다.'}
            </Text>
          )}
        </section>
        <div className="ds-briefing-kpis">
          <SummaryTile label="언급" from={from.mentions} to={to.mentions} />
          <SummaryTile
            label="부정"
            tone="negative"
            from={from.negative}
            to={to.negative}
            share={shareLine('negative')}
          />
          <SummaryTile
            label="긍정"
            tone="positive"
            from={from.positive}
            to={to.positive}
            share={shareLine('positive')}
          />
        </div>
      </div>
      {rows.length > 1 && (
        <Text as="p" size="1" color="gray" mt="3">
          키워드별 건수를 더한 값입니다. 한 기록이 여러 키워드에 잡히면 각각 셉니다. 비율의 분모는
          긍정·부정·중립·혼합으로 분류된 건수입니다.
        </Text>
      )}
    </ReportSection>
  );
}

/** Index card: one row per keyword whose stance mix moved, then mention counts on their own axis. */
export function WeeklyChangesCard({
  insights,
  weekly,
  day,
  source,
}: {
  insights: Insights;
  weekly: Weekly;
  day: string;
  source?: BriefingSource;
}) {
  const pair = insights.comparison;
  if (!pair) return null;
  const current = weekly.weeks.findIndex(({ start }) => start === pair.current.start);
  const previous = weekly.weeks.findIndex(({ start }) => start === pair.previous.start);
  // Every keyword with classified records in both weeks, in the configured keyword order.
  const keywords = weekly.rows.flatMap(({ name, values }) => {
    const from = mixOf(values[previous]);
    const to = mixOf(values[current]);
    if (!from || !to) return [];
    return [{ name, from, to, sources: values[current]?.sources } satisfies KeywordMix];
  });
  const mentions = insights.notable.filter(({ kind }) => kind === 'mentions');
  const mentionTop = niceTop(Math.max(1, ...mentions.flatMap(({ from, to }) => [from, to])));
  return (
    <ReportSection
      card
      title="지난주 여론 변화 (2주 전 대비)"
      description={comparisonLabel(insights)}
    >
      {keywords.length || mentions.length ? (
        <div className="ds-briefing-arrows">
          {keywords.length > 0 && (
            <section className="ds-briefing-arrow-group" aria-label="긍정·부정 비율 변화">
              <ColumnLegend pair={pair} />
              <KeywordColumnsChart
                keywords={keywords}
                reasons={insights.weekReasons}
                week={pair.current}
                day={day}
                source={source}
              />
            </section>
          )}
          <ArrowGroup
            title="언급 수"
            changes={mentions}
            top={mentionTop}
            ticks={[0, 0.5, 1].map((at) => ({ at, label: `${count(mentionTop * at)}건` }))}
            weekly={weekly}
            current={current}
            day={day}
            source={source}
          />
        </div>
      ) : (
        <Text as="p" size="2">
          지난주와 비교해 크게 달라진 키워드가 없습니다.
        </Text>
      )}
    </ReportSection>
  );
}

function ChangeTile({
  metric,
  value,
}: {
  metric: Metric;
  value: { from: number; to: number } | null;
}) {
  return (
    <div className="ds-briefing-change-tile">
      <span className="ds-chart-tone-label" data-tone={metric === 'mentions' ? undefined : metric}>
        {metricLabels[metric]}
      </span>
      {value ? (
        <>
          <Values metric={metric} from={value.from} to={value.to} />
          <DeltaChip metric={metric} from={value.from} to={value.to} />
        </>
      ) : (
        <Text size="2" color="gray" className="ds-briefing-change-empty">
          표본 부족
        </Text>
      )}
    </div>
  );
}

/** Detail card: the selected keyword's stance bars for both weeks, then its mention count. */
export function KeywordChangeCard({
  insights,
  weekly,
  target,
  day,
  source,
}: {
  insights: Insights;
  weekly: Weekly;
  target: string;
  day: string;
  source?: BriefingSource;
}) {
  const pair = insights.comparison;
  const change = insights.changes.find((item) => item.target === target);
  if (!pair || !change) return null;
  const current = weekly.weeks.findIndex(({ start }) => start === pair.current.start);
  const previous = weekly.weeks.findIndex(({ start }) => start === pair.previous.start);
  const values = weekly.rows.find(({ name }) => name === target)?.values ?? [];
  const from = mixOf(values[previous]);
  const to = mixOf(values[current]);
  return (
    <ReportSection
      card
      title="지난주 여론 변화 (2주 전 대비)"
      description={comparisonLabel(insights)}
    >
      {from && to ? (
        <section className="ds-briefing-arrow-group" aria-label="긍정·부정 비율 변화">
          <ColumnLegend pair={pair} />
          <KeywordColumnsChart
            keywords={[{ name: target, from, to }]}
            reasons={insights.weekReasons}
            week={pair.current}
            day={day}
            source={source}
            linkKeywords={false}
          />
        </section>
      ) : (
        <Text as="p" size="2" color="gray">
          두 주 중 분류된 의견이 없는 주가 있어 긍정·부정 비율을 비교하지 않습니다.
        </Text>
      )}
      <div className="ds-briefing-change-grid">
        <ChangeTile metric="mentions" value={change.mentions} />
      </div>
    </ReportSection>
  );
}

function Reason({ item, origin }: { item: RepresentativeOpinion; origin: string }) {
  return (
    <li className="ds-briefing-reason" data-tone={item.label}>
      <Text as="p" size="2" className="ds-briefing-reason-summary">
        {item.summary}
      </Text>
      <Text as="p" size="1" color="gray" mt="1">
        {sourceLabels[item.source]}
        {item.title && ` · ${item.title}`} · {dayFormat.format(item.at)}{' '}
        <TextLink asChild size="1">
          <Link to={relatedHref(item.href, origin)} aria-label={`${item.target} 원문 보기`}>
            원문
            <ArrowUpRight size={11} aria-hidden="true" />
          </Link>
        </TextLink>
      </Text>
    </li>
  );
}

const stanceLabels = { positive: '긍정', negative: '부정' } as const;

function ReasonColumn({
  label,
  items,
  origin,
  heading = true,
}: {
  label: 'positive' | 'negative';
  items: RepresentativeOpinion[];
  origin: string;
  /** The index card names the stance once in its header row on wide screens. */
  heading?: boolean;
}) {
  return (
    <div className="ds-briefing-reason-column" data-heading={heading ? 'always' : 'narrow'}>
      <Text as="p" size="2" weight="bold" className="ds-briefing-stance" data-tone={label} mb="2">
        {stanceLabels[label]}
      </Text>
      {items.length ? (
        <ul className="ds-briefing-reason-list">
          {items.map((item) => (
            <Reason key={`${item.source}:${item.id}`} item={item} origin={origin} />
          ))}
        </ul>
      ) : (
        <Text as="p" size="2" color="gray" className="ds-briefing-reason-empty">
          요약이 저장된 {stanceLabels[label]} 의견이 없습니다.
        </Text>
      )}
    </div>
  );
}

const reasonsNote =
  '분류할 때 저장한 요약을 최근 순으로 보여줍니다. 카톡은 메시지 3개 이상인 대화를 먼저 고릅니다.';

/** Index card: one positive and one negative reason per keyword. */
export function RepresentativesCard({
  insights,
  day,
  source,
}: {
  insights: Insights;
  day: string;
  source?: BriefingSource;
}) {
  const origin = source ? `/${source}` : '/';
  const rows = insights.representatives.filter(
    ({ positive, negative }) => positive.length + negative.length > 0,
  );
  if (!rows.length) return null;
  return (
    <ReportSection card title="키워드별 대표 의견" description="긍정·부정으로 분류된 이유입니다.">
      <div className="ds-briefing-reason-rows">
        <div className="ds-briefing-reason-head" aria-hidden="true">
          <span />
          <span className="ds-briefing-stance" data-tone="positive">
            긍정 이유
          </span>
          <span className="ds-briefing-stance" data-tone="negative">
            부정 이유
          </span>
        </div>
        {rows.map(({ target, positive, negative }) => (
          <section
            key={target}
            className="ds-briefing-reason-row"
            aria-label={`${target} 대표 의견`}
          >
            <TextLink asChild weight="bold" size="3" className="ds-briefing-reason-target">
              <Link to={combinedKeywordHref(target, day, source)}>
                {target}
                <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            </TextLink>
            <ReasonColumn
              label="positive"
              items={positive.slice(0, 1)}
              origin={origin}
              heading={false}
            />
            <ReasonColumn
              label="negative"
              items={negative.slice(0, 1)}
              origin={origin}
              heading={false}
            />
          </section>
        ))}
      </div>
      <Text as="p" size="1" color="gray" mt="3">
        {reasonsNote} 키워드를 누르면 의견을 더 볼 수 있습니다.
      </Text>
    </ReportSection>
  );
}

/** Detail card: up to three reasons for each stance. */
export function KeywordReasonsCard({
  insights,
  target,
  source,
}: {
  insights: Insights;
  target: string;
  source?: BriefingSource;
}) {
  const row = insights.representatives.find((item) => item.target === target);
  if (!row) return null;
  return (
    <ReportSection card title="긍정·부정 이유" description="분류된 의견의 요약입니다.">
      <div className="ds-briefing-reason-columns">
        <ReasonColumn label="positive" items={row.positive} origin={source ? `/${source}` : '/'} />
        <ReasonColumn label="negative" items={row.negative} origin={source ? `/${source}` : '/'} />
      </div>
      <Text as="p" size="1" color="gray" mt="3">
        {reasonsNote}
      </Text>
    </ReportSection>
  );
}

function TermChip({ term, showTarget }: { term: EmergingTerm; showTarget: boolean }) {
  return (
    <li className="ds-briefing-term" data-kind={term.kind}>
      <span className="ds-briefing-term-name">{term.name}</span>
      {showTarget && term.target && term.target !== term.name && (
        <span className="ds-briefing-term-target">{term.target}</span>
      )}
      <span className="ds-briefing-term-count">
        {term.kind === 'rising' && (
          <>
            <span className="ds-briefing-values-from">4주 {count(term.prior)}</span>
            <span className="ds-briefing-arrow" aria-hidden="true">
              →
            </span>
          </>
        )}
        <span className="ds-briefing-values-to">7일 {count(term.recent)}건</span>
      </span>
    </li>
  );
}

function TermList({ terms, showTarget }: { terms: EmergingTerm[]; showTarget: boolean }) {
  const groups = [
    { kind: 'new' as const, label: '새로 등장', color: 'iris' as const },
    { kind: 'rising' as const, label: '급증', color: 'amber' as const },
  ];
  return (
    <div className="ds-briefing-term-groups">
      {groups.map(({ kind, label, color }) => {
        const items = terms.filter((term) => term.kind === kind);
        if (!items.length) return null;
        return (
          <div key={kind} className="ds-briefing-term-group">
            <Badge size="2" color={color} variant="soft">
              {label} {items.length}
            </Badge>
            <ul className="ds-briefing-term-list">
              {items.map((term) => (
                <TermChip key={`${term.target}:${term.name}`} term={term} showTarget={showTarget} />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

const emergingNote =
  '새로 등장: 이전 4주 0건 → 최근 7일 2건 이상. 급증: 최근 7일 4건 이상이면서 이전 주 평균의 2배 이상(수집 기록이 있는 주로만 평균).';

function EmptyTerms({ priorWeeks, children }: { priorWeeks: number; children: string }) {
  return (
    <Text as="p" size="2">
      {priorWeeks < 1 ? '비교할 이전 기록이 1주 미만이라 아직 판단하지 않습니다.' : children}
    </Text>
  );
}

/** Index card: subkeywords that started or surged in the last seven days. */
export function EmergingCard({ insights }: { insights: Insights }) {
  const emerging = insights.emerging;
  if (!emerging) return null;
  return (
    <ReportSection
      card
      title="새로 떠오른 키워드"
      description={`${shortDay(emerging.window.recent.from)}~${shortDay(emerging.window.recent.through)} 기준`}
    >
      {emerging.subkeywords.length ? (
        <TermList terms={emerging.subkeywords} showTarget />
      ) : (
        <EmptyTerms priorWeeks={emerging.priorWeeks}>
          최근 7일에 새로 등장하거나 급증한 하위 키워드가 없습니다.
        </EmptyTerms>
      )}
      <Text as="p" size="1" color="gray" mt="3">
        {emergingNote}
      </Text>
    </ReportSection>
  );
}

/** Detail card: new related words and subkeywords for the selected keyword. */
export function KeywordEmergingCard({ insights }: { insights: Insights }) {
  const emerging = insights.emerging;
  if (!emerging) return null;
  const terms = [...emerging.subkeywords, ...emerging.related];
  return (
    <ReportSection
      card
      title="새로 떠오른 단어"
      description={`${shortDay(emerging.window.recent.from)}~${shortDay(emerging.window.recent.through)} 기준 · 하위 키워드와 연관어`}
    >
      {terms.length ? (
        <TermList terms={terms} showTarget={false} />
      ) : (
        <EmptyTerms priorWeeks={emerging.priorWeeks}>
          최근 7일에 새로 등장하거나 급증한 단어가 없습니다.
        </EmptyTerms>
      )}
      <Text as="p" size="1" color="gray" mt="3">
        {emergingNote}
      </Text>
    </ReportSection>
  );
}

type AspectTarget = Insights['aspects'][number];
type AspectRowValue = AspectTarget['rows'][number];

function AspectBar({ row, max }: { row: AspectRowValue; max: number }) {
  const width = (n: number) => `${max ? (n / max) * 100 : 0}%`;
  const part = (stance: Stance) => {
    const value = row[stance];
    const unknown = value.total - value.strong - value.light;
    return (
      <div className="ds-aspect-side" data-stance={stance}>
        <span data-strength="strong" style={{ width: width(value.strong) }} />
        <span data-strength="light" style={{ width: width(value.light + unknown) }} />
      </div>
    );
  };
  return (
    <div className="ds-aspect-bar" aria-hidden="true">
      {part('negative')}
      {part('positive')}
    </div>
  );
}

function aspectCountText(label: string, side: AspectRowValue['positive']) {
  if (!side.total) return null;
  const detail = side.strong || side.light ? ` (뚜렷 ${side.strong} · 가벼운 ${side.light})` : '';
  return `${label} ${side.total}건${detail}`;
}

/** What last week's positive and negative opinions were about, strong opinions darker. */
export function AspectCard({ insights, target }: { insights: Insights; target?: string }) {
  const pair = insights.comparison;
  if (!pair) return null;
  const targets = (insights.aspects ?? []).filter(
    (item) => item.rows.length && (!target || item.target === target),
  );
  return (
    <ReportSection
      card
      title="무엇에 대한 의견인가"
      description={`지난주(${shortDay(pair.current.start)}~${shortDay(pair.current.through)}) 긍정·부정 의견을 의견 대상별로 나눴습니다. 진한 색은 뚜렷한 의견, 옅은 색은 가벼운 반응입니다.`}
    >
      {targets.length ? (
        <div className="ds-aspects">
          {targets.map((item) => {
            const max = Math.max(
              ...item.rows.map((row) => Math.max(row.negative.total, row.positive.total)),
            );
            return (
              <section key={item.target} className="ds-aspect-target" aria-label={item.target}>
                {!target && (
                  <Text as="p" weight="bold" size="2">
                    {item.target}
                  </Text>
                )}
                <div className="ds-aspect-axis" aria-hidden="true">
                  <span>← 부정</span>
                  <span>긍정 →</span>
                </div>
                <ul>
                  {item.rows.map((row) => (
                    <li key={row.aspect ?? 'none'}>
                      <span className="ds-aspect-name">
                        {row.aspect ? opinionAspectNames[row.aspect] : '대상 미분석'}
                      </span>
                      <AspectBar row={row} max={max} />
                      <span className="ds-aspect-counts">
                        {[
                          aspectCountText('부정', row.negative),
                          aspectCountText('긍정', row.positive),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <Text size="2" color="gray">
          지난주 긍정·부정 의견이 아직 없습니다.
        </Text>
      )}
    </ReportSection>
  );
}
