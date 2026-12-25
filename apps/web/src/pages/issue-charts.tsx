import type {
  EventDay,
  EventPhaseSummary,
  EventRecord,
  IssueOpinionsPayload,
  IssueWindowKey,
} from '@app/shared/monitoring/contracts/issues';
import {
  begun,
  chosenSources,
  dataDays,
  formatCount,
  formatDecimal,
  formatPercent,
  type IssueSourceFilter,
  koreanClock,
  matchesTarget,
  monthDay,
  windowName,
} from '@app/shared/monitoring/domain/issue-report';
import {
  type OpinionAspect,
  opinionAspectNames,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

/**
 * The issues page's charts, drawn as plain SVG so every mark can take focus and show its exact
 * numbers. Rules (dataviz skill): one axis per chart (a second measure gets its own small panel),
 * thin marks with 4px rounded data ends, hairline axes, a 2px surface gap, the window colours as
 * background bands with their names written on them, tooltips on hover and on keyboard focus.
 */

export type Tone = 'before' | 'during' | 'after';
export const tone: Record<IssueWindowKey, Tone> = {
  before: 'before',
  baseline: 'before',
  during: 'during',
  period: 'during',
  after: 'after',
};

/** The container's width, so a chart is drawn at its real size (no scaled text, no scroll). */
function useWidth(fallback = 640) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.floor(entry.contentRect.width)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

type Tip = { x: number; y: number; title: string; rows: [string, string][] } | null;
/** One tooltip per chart; marks call `show` on hover and on focus. */
function useTip() {
  const [tip, setTip] = useState<Tip>(null);
  const bind = (x: number, y: number, title: string, rows: [string, string][]) => ({
    onMouseEnter: () => setTip({ x, y, title, rows }),
    onMouseLeave: () => setTip(null),
    onFocus: () => setTip({ x, y, title, rows }),
    onBlur: () => setTip(null),
    tabIndex: 0,
    role: 'img' as const,
    'aria-label': `${title}: ${rows.map(([name, value]) => `${name} ${value}`).join(', ')}`,
  });
  const view = tip ? (
    <div className="issue-tip" style={{ left: tip.x, top: tip.y }} role="status" aria-live="polite">
      <div className="issue-tip-title">{tip.title}</div>
      {tip.rows.map(([name, value]) => (
        <div key={name} className="issue-tip-row">
          <strong>{value}</strong> <span>{name}</span>
        </div>
      ))}
    </div>
  ) : null;
  return { bind, view };
}

function Frame({ children, caption }: { children: ReactNode; caption?: ReactNode }) {
  return (
    <figure className="issue-chart">
      {children}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

const pick = (filter: IssueSourceFilter, source: string) => !filter || source === filter;
const labelNames: Record<string, string> = {
  positive: '긍정',
  negative: '부정',
  mixed: '혼합',
  neutral: '중립',
  uncertain: '판단 보류',
  unreviewed: '미분류',
};

/** Per day: positive, other opinions (mixed, neutral, pending), negative for one target. */
function dayCounts(day: EventDay, target: string, filter: IssueSourceFilter) {
  let positive = 0,
    negative = 0,
    other = 0;
  for (const count of day.counts) {
    if (
      !matchesTarget(target, count.target) ||
      !pick(filter, count.source) ||
      count.label === 'excluded'
    )
      continue;
    if (count.label === 'positive') positive += count.count;
    else if (count.label === 'negative') negative += count.count;
    else other += count.count;
  }
  return { positive, negative, other };
}
/** A day with no data from any chosen source (before collection, or nothing collected). */
function silent(data: IssueOpinionsPayload, day: EventDay, filter: IssueSourceFilter) {
  return chosenSources(data.sources, filter).every(({ id }) => !day.volume[id]);
}

/** Bands for the windows that have begun, as x ranges over the days. */
function bandsOf(data: IssueOpinionsPayload) {
  return data.phases.filter(begun).flatMap((phase) => {
    const first = data.days.findIndex(({ day }) => day === phase.from);
    const last = data.days.findIndex(({ day }) => day === phase.to);
    return first >= 0 && last >= 0 ? [{ phase, first, last }] : [];
  });
}

/** Rounded data end, square at the baseline: up (dir -1) or down (dir 1). */
function bar(x: number, base: number, width: number, height: number, dir: 1 | -1) {
  if (height <= 0) return '';
  const r = Math.min(4, width / 2, height);
  const end = base + dir * height;
  return dir === -1
    ? `M${x},${base}V${end + r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + r}V${base}Z`
    : `M${x},${base}V${end - r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end - r}V${base}Z`;
}

const left = 34,
  right = 8;

/**
 * Daily opinions as diverging bars: positive up, negative down, other opinions as a thin gray
 * column on top. Days without data are hatched. A bar selects its day.
 */
export function DailyChart({
  data,
  target,
  filter,
  selected,
  onSelect,
}: {
  data: IssueOpinionsPayload;
  target: string;
  filter: IssueSourceFilter;
  selected: string | null;
  onSelect: (day: string | null) => void;
}) {
  const { ref, width } = useWidth();
  const { bind, view } = useTip();
  const days = data.days;
  if (!days.length) return null;
  const rows = days.map((day) => ({ day, ...dayCounts(day, target, filter) }));
  const up = Math.max(1, ...rows.map((row) => row.positive + row.other));
  const down = Math.max(1, ...rows.map((row) => row.negative));
  const height = 200,
    top = 18,
    bottom = 22;
  const plot = height - top - bottom;
  const upHeight = Math.max(plot * 0.3, (plot * up) / (up + down));
  const base = top + upHeight;
  const scaleUp = upHeight / up,
    scaleDown = (plot - upHeight) / down;
  const slot = (width - left - right) / days.length;
  const barWidth = Math.max(1, Math.min(24, slot - 2));
  const x = (index: number) => left + index * slot + (slot - barWidth) / 2;
  const tick = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(width / 70))));
  return (
    <div ref={ref} className="issue-chart-wrap">
      <Frame>
        <svg width={width} height={height} aria-label="일별 의견: 긍정 위, 부정 아래">
          <defs>
            <pattern
              id="issue-hatch"
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" className="issue-hatch-line" />
            </pattern>
          </defs>
          {bandsOf(data).map(({ phase, first, last }) => (
            <g key={phase.key} className={`issue-band-${tone[phase.key]}`}>
              <rect
                className="issue-band-rect"
                x={left + first * slot}
                y={top - 14}
                width={(last - first + 1) * slot}
                height={plot + 14}
              />
              <text className="issue-band-label" x={left + first * slot + 4} y={top - 3}>
                {windowName(phase.key)}
              </text>
            </g>
          ))}
          <line className="issue-axis" x1={left} x2={width - right} y1={base} y2={base} />
          <text className="issue-tick" x={left - 4} y={top + 4} textAnchor="end">
            +{formatCount(up)}
          </text>
          <text className="issue-tick" x={left - 4} y={height - bottom} textAnchor="end">
            −{formatCount(down)}
          </text>
          {rows.map((row, index) => {
            const gap = silent(data, row.day, filter);
            const label = monthDay(row.day.day);
            const props = bind(
              Math.min(x(index), width - 170),
              8,
              `${label}${row.day.phase ? ` · ${windowName(row.day.phase)}` : ''}`,
              gap
                ? [['데이터', '없음(수집 전·수집 공백)']]
                : [
                    ['긍정', formatCount(row.positive)],
                    ['부정', formatCount(row.negative)],
                    ['혼합·중립·보류·미분류', formatCount(row.other)],
                  ],
            );
            const posHeight = row.positive * scaleUp;
            return (
              // biome-ignore lint/a11y/useSemanticElements: an SVG mark cannot be an HTML button; it takes focus and answers Enter itself
              <g
                key={row.day.day}
                {...props}
                role="button"
                className="issue-mark"
                data-selected={selected === row.day.day || undefined}
                onClick={() => !gap && onSelect(selected === row.day.day ? null : row.day.day)}
                onKeyDown={(event) => {
                  if (!gap && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    onSelect(selected === row.day.day ? null : row.day.day);
                  }
                }}
              >
                <rect
                  x={left + index * slot}
                  y={top}
                  width={slot}
                  height={plot}
                  fill="transparent"
                />
                {gap ? (
                  <rect
                    x={x(index)}
                    y={top}
                    width={barWidth}
                    height={plot}
                    fill="url(#issue-hatch)"
                  />
                ) : (
                  <>
                    <path
                      className="issue-fill-positive"
                      d={bar(x(index), base - 1, barWidth, posHeight, -1)}
                    />
                    <path
                      className="issue-fill-other"
                      d={bar(
                        x(index) + barWidth * 0.3,
                        base - 1 - posHeight - (posHeight ? 2 : 0),
                        barWidth * 0.4,
                        row.other * scaleUp,
                        -1,
                      )}
                    />
                    <path
                      className="issue-fill-negative"
                      d={bar(x(index), base + 1, barWidth, row.negative * scaleDown, 1)}
                    />
                  </>
                )}
              </g>
            );
          })}
          {rows.map((row, index) =>
            index % tick === 0 ? (
              <text
                key={row.day.day}
                className="issue-tick"
                x={x(index) + barWidth / 2}
                y={height - 6}
                textAnchor="middle"
              >
                {monthDay(row.day.day)}
              </text>
            ) : null,
          )}
        </svg>
        {view}
      </Frame>
      <Legend
        items={[
          { key: 'positive', label: '긍정(위)' },
          { key: 'negative', label: '부정(아래)' },
          { key: 'other', label: '혼합·중립 등(얇게)' },
          { key: 'hatch', label: '빗금: 데이터 없음' },
        ]}
      />
    </div>
  );
}

function Legend({ items }: { items: { key: string; label: string; line?: 'solid' | 'dashed' }[] }) {
  return (
    <ul className="issue-legend-keys">
      {items.map((item) => (
        <li key={item.key}>
          <span className="issue-key" data-key={item.key} data-line={item.line} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** A small single-measure line panel under the daily chart (its own axis, never a second one). */
export function LinePanel({
  data,
  title,
  values,
  format,
}: {
  data: IssueOpinionsPayload;
  title: string;
  values: (number | null)[];
  format: (value: number) => string;
}) {
  const { ref, width } = useWidth();
  const { bind, view } = useTip();
  const days = data.days;
  const height = 78,
    top = 16,
    bottom = 8;
  const max = Math.max(0, ...values.map((value) => value ?? 0));
  const slot = (width - left - right) / Math.max(1, days.length);
  const cx = (index: number) => left + index * slot + slot / 2;
  const cy = (value: number) => top + (height - top - bottom) * (1 - (max ? value / max : 0));
  const segments: string[] = [];
  let open = false;
  values.forEach((value, index) => {
    if (value === null) {
      open = false;
      return;
    }
    segments.push(`${open ? 'L' : 'M'}${cx(index)},${cy(value)}`);
    open = true;
  });
  let lastIndex = -1;
  values.forEach((value, index) => {
    if (value !== null) lastIndex = index;
  });
  const last: number | null = lastIndex >= 0 ? (values[lastIndex] ?? null) : null;
  return (
    <div ref={ref} className="issue-chart-wrap">
      <Frame>
        <svg width={width} height={height} aria-label={title}>
          <text className="issue-panel-title" x={left} y={10}>
            {title}
          </text>
          <line
            className="issue-axis"
            x1={left}
            x2={width - right}
            y1={height - bottom}
            y2={height - bottom}
          />
          <text className="issue-tick" x={left - 4} y={top + 4} textAnchor="end">
            {format(max)}
          </text>
          <path className="issue-line" d={segments.join('')} />
          {last !== null && lastIndex >= 0 && (
            <>
              <circle className="issue-dot" cx={cx(lastIndex)} cy={cy(last)} r={4} />
              <text
                className="issue-value"
                x={Math.min(cx(lastIndex) - 6, width - 40)}
                y={cy(last) - 7}
                textAnchor="end"
              >
                {format(last)}
              </text>
            </>
          )}
          {days.map((day, index) => {
            const value = values[index] ?? null;
            return (
              <rect
                key={day.day}
                className="issue-hit"
                x={left + index * slot}
                y={top}
                width={slot}
                height={height - top - bottom}
                fill="transparent"
                {...bind(Math.min(cx(index), width - 160), 0, monthDay(day.day), [
                  [title, value === null ? '데이터 없음' : format(value)],
                ])}
              />
            );
          })}
        </svg>
        {view}
      </Frame>
    </div>
  );
}

/** Opinions per 10,000 collected units (messages, posts) of the chosen sources, per day. */
export function per10kSeries(
  data: IssueOpinionsPayload,
  target: string,
  filter: IssueSourceFilter,
) {
  return data.days.map((day) => {
    const ids = chosenSources(data.sources, filter).map(({ id }) => id);
    // A collected source with nothing that day is a collection gap: no ratio rather than a spike.
    if (ids.some((id) => day.volume[id] === 0)) return null;
    const volume = ids.reduce((sum, id) => sum + (day.volume[id] ?? 0), 0);
    if (!volume) return null;
    const { positive, negative, other } = dayCounts(day, target, filter);
    return ((positive + negative + other) / volume) * 10_000;
  });
}
/** Running total of negative fairness opinions, for a period issue. */
export function fairnessSeries(
  data: IssueOpinionsPayload,
  target: string,
  filter: IssueSourceFilter,
) {
  let total = 0;
  return data.days.map((day) => {
    if (day.phase !== 'period') return null;
    for (const row of day.negativeAspects)
      if (
        matchesTarget(target, row.target) &&
        pick(filter, row.source) &&
        row.aspect === 'fairness'
      )
        total += row.count;
    return total;
  });
}

/**
 * Window comparison as a grid: one row per target, one column per window (전/중/후). Each cell
 * holds two short bars on one shared scale — daily mean positive and negative — with the numbers
 * written beside them, and the two totals underneath. With `href`, clicking anywhere on a row
 * opens that target's own page; with `only`, the grid keeps that one row. Targets nobody has
 * talked about in any window are named in one line underneath instead of taking a row each, so a reader compares down a column or across a row without hunting for dots.
 */
export function SlopeChart({
  data,
  filter,
  only,
  href,
}: {
  data: IssueOpinionsPayload;
  filter: IssueSourceFilter;
  only?: string;
  href?: (target: string) => string;
}) {
  const phases = data.phases;
  const navigate = useNavigate();
  const [hovered, setHovered] = useState<string | null>(null);
  const all = data.issue.targets
    .filter((target) => !only || target === only)
    .map((target) => ({
      target,
      cells: phases.map((phase) => {
        const own = phase.targets.find(({ name }) => name === target);
        const tally = filter ? own?.bySource[filter] : own?.all;
        const days = dataDays(data, phase.key, filter);
        if (!begun(phase) || !days)
          return { phase, days, opinions: 0, negative: null, positive: null, counts: null };
        const opinions = tally?.opinions ?? 0;
        const negative = tally?.counts.negative ?? 0;
        const positive = tally?.counts.positive ?? 0;
        return {
          phase,
          days,
          opinions,
          negative: negative / days,
          positive: positive / days,
          counts: { positive, negative },
        };
      }),
    }))
    .sort(
      (a, b) =>
        b.cells.reduce((s, c) => s + c.opinions, 0) - a.cells.reduce((s, c) => s + c.opinions, 0),
    );
  const silent = only ? [] : all.filter(({ cells }) => cells.every((c) => c.opinions === 0));
  const rows = all.filter((row) => !silent.includes(row));
  const row = (target: string) =>
    href
      ? {
          'data-link': true,
          'data-hover': hovered === target || undefined,
          onClick: () => navigate(href(target)),
          onMouseEnter: () => setHovered(target),
          onMouseLeave: () => setHovered(null),
        }
      : {};
  const max = Math.max(
    0.1,
    ...rows.flatMap(({ cells }) => cells.flatMap((c) => [c.negative ?? 0, c.positive ?? 0])),
  );
  const width = (value: number) => `${Math.max(value > 0 ? 2 : 0, (value / max) * 100)}%`;
  return (
    <div
      className="issue-compare"
      style={{ '--issue-compare-cols': phases.length } as CSSProperties}
    >
      <div className="issue-compare-head" />
      {phases.map((phase) => (
        <div key={phase.key} className="issue-compare-head" data-tone={tone[phase.key]}>
          {windowName(phase.key)}
          {phase.rule?.from && (
            <span className="issue-compare-range">
              {monthDay(phase.rule.from)}~{phase.rule.to ? monthDay(phase.rule.to) : ''}
            </span>
          )}
        </div>
      ))}
      {rows.map(({ target, cells }) => (
        <Fragment key={target}>
          <div className="issue-compare-target" {...row(target)}>
            {href ? (
              <Link to={href(target)} onClick={(event) => event.stopPropagation()}>
                {target}
              </Link>
            ) : (
              target
            )}
          </div>
          {cells.map((cell) => (
            <div
              key={cell.phase.key}
              className="issue-compare-cell"
              data-tone={tone[cell.phase.key]}
              data-empty={cell.negative === null || cell.opinions === 0 || undefined}
              {...row(target)}
              title={
                cell.negative === null
                  ? undefined
                  : `${target} · ${windowName(cell.phase.key)}\n의견 ${formatCount(cell.opinions)}건 · 데이터 있는 날 ${cell.days}일\n하루 평균 긍정 ${formatDecimal(cell.positive ?? 0)}건 · 부정 ${formatDecimal(cell.negative)}건`
              }
            >
              {cell.negative === null ? (
                <span className="issue-compare-empty">
                  {cell.phase.status === 'upcoming' && cell.phase.rule?.from
                    ? `${monthDay(cell.phase.rule.from)}부터`
                    : '데이터 없음'}
                </span>
              ) : cell.opinions === 0 ? (
                <span className="issue-compare-empty">의견 0건</span>
              ) : (
                <>
                  <div className="issue-compare-bar" data-key="positive">
                    <span style={{ width: width(cell.positive ?? 0) }} />
                    <b>{formatDecimal(cell.positive ?? 0)}</b>
                  </div>
                  <div className="issue-compare-bar" data-key="negative">
                    <span style={{ width: width(cell.negative) }} />
                    <b>{formatDecimal(cell.negative)}</b>
                  </div>
                  {cell.counts && (
                    <div className="issue-compare-meta">
                      긍정 {formatCount(cell.counts.positive)} / 부정{' '}
                      {formatCount(cell.counts.negative)}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </Fragment>
      ))}
      {silent.length > 0 && (
        <div className="issue-compare-silent">
          의견 0건: {silent.map(({ target }) => target).join(', ')}
        </div>
      )}
      <div className="issue-compare-legend">
        <span data-key="positive">하루 평균 긍정</span>
        <span data-key="negative">하루 평균 부정</span>
        <span>막대 길이는 모든 칸이 같은 기준</span>
      </div>
    </div>
  );
}

const aspectName = (aspect: string | null) =>
  aspect && aspect in opinionAspectNames
    ? opinionAspectNames[aspect as OpinionAspect]
    : '주제 미지정';

/** Aspects × windows: daily mean negative per cell; the aspect that grew most during is outlined. */
export function AspectHeatmap({
  data,
  target,
  filter,
}: {
  data: IssueOpinionsPayload;
  target: string;
  filter: IssueSourceFilter;
}) {
  const { ref, width } = useWidth();
  const { bind, view } = useTip();
  const phases = data.phases.filter(begun);
  const perDay = (phase: EventPhaseSummary, aspect: string | null) => {
    const days = dataDays(data, phase.key, filter);
    let count = 0;
    for (const day of data.days)
      if (day.phase === phase.key)
        for (const row of day.negativeAspects)
          if (
            matchesTarget(target, row.target) &&
            pick(filter, row.source) &&
            row.aspect === aspect
          )
            count += row.count;
    return { count, mean: days ? count / days : 0 };
  };
  const aspects = [
    ...new Set(
      data.days.flatMap((day) =>
        day.negativeAspects
          .filter((row) => matchesTarget(target, row.target) && pick(filter, row.source))
          .map((row) => row.aspect),
      ),
    ),
  ];
  if (!aspects.length || !phases.length)
    return <p className="issue-empty">부정 의견이 없습니다.</p>;
  const cells = aspects.map((aspect) => ({
    aspect,
    values: phases.map((phase) => perDay(phase, aspect)),
  }));
  cells.sort(
    (a, b) =>
      b.values.reduce((sum, value) => sum + value.mean, 0) -
      a.values.reduce((sum, value) => sum + value.mean, 0),
  );
  const max = Math.max(0.01, ...cells.flatMap(({ values }) => values.map(({ mean }) => mean)));
  const before = phases.findIndex(({ key }) => key === 'before');
  const during = phases.findIndex(({ key }) => key === 'during');
  const grew =
    before >= 0 && during >= 0
      ? cells
          .map(({ aspect, values }) => ({
            aspect,
            delta: (values[during]?.mean ?? 0) - (values[before]?.mean ?? 0),
          }))
          .sort((a, b) => b.delta - a.delta)[0]
      : undefined;
  const labelWidth = 92;
  const cellWidth = Math.min(120, (width - labelWidth) / phases.length);
  const rowHeight = 28;
  const height = 22 + cells.length * rowHeight;
  return (
    <div ref={ref} className="issue-chart-wrap">
      <Frame>
        <svg width={width} height={height} aria-label="불만 측면별 하루 평균 부정">
          {phases.map((phase, column) => (
            <text
              key={phase.key}
              className="issue-band-label"
              data-tone={tone[phase.key]}
              x={labelWidth + column * cellWidth + cellWidth / 2}
              y={14}
              textAnchor="middle"
            >
              {windowName(phase.key)}
            </text>
          ))}
          {cells.map(({ aspect, values }, row) => (
            <g key={aspect ?? 'none'}>
              <text
                className="issue-row-label"
                x={labelWidth - 6}
                y={22 + row * rowHeight + 18}
                textAnchor="end"
              >
                {aspectName(aspect)}
              </text>
              {values.map((value, column) => {
                const share = value.mean / max;
                const strong = share > 0.55;
                const phase = phases[column] as EventPhaseSummary;
                const outlined =
                  grew && grew.delta > 0 && grew.aspect === aspect && column === during;
                return (
                  <g
                    key={phase.key}
                    className="issue-mark"
                    {...bind(
                      Math.min(labelWidth + column * cellWidth, width - 180),
                      22 + row * rowHeight + rowHeight,
                      `${aspectName(aspect)} · ${windowName(phase.key)}`,
                      [
                        ['하루 평균 부정', `${formatDecimal(value.mean)}건`],
                        ['부정 합계', `${formatCount(value.count)}건`],
                      ],
                    )}
                  >
                    <rect
                      className="issue-heat"
                      x={labelWidth + column * cellWidth + 1}
                      y={22 + row * rowHeight + 1}
                      width={cellWidth - 2}
                      height={rowHeight - 2}
                      rx={3}
                      style={{ fillOpacity: 0.08 + share * 0.82 }}
                      data-outlined={outlined || undefined}
                    />
                    <text
                      className="issue-heat-value"
                      data-strong={strong || undefined}
                      x={labelWidth + column * cellWidth + cellWidth / 2}
                      y={22 + row * rowHeight + 18}
                      textAnchor="middle"
                    >
                      {formatDecimal(value.mean)}
                    </text>
                  </g>
                );
              })}
            </g>
          ))}
        </svg>
        {view}
      </Frame>
      <p className="issue-chart-note">
        칸: 하루 평균 부정 건수(진할수록 많음)
        {grew && grew.delta > 0
          ? ` · 테두리: 중에서 가장 많이 늘어난 측면(${aspectName(grew.aspect)} +${formatDecimal(grew.delta)}/일)`
          : ''}
      </p>
    </div>
  );
}

/** A period issue's aspects as horizontal bars, with the change against the comparison period. */
export function AspectBars({
  data,
  target,
  filter,
}: {
  data: IssueOpinionsPayload;
  target: string;
  filter: IssueSourceFilter;
}) {
  const { ref, width } = useWidth();
  const { bind, view } = useTip();
  const total = (key: IssueWindowKey) => {
    const counts = new Map<string | null, number>();
    for (const day of data.days)
      if (day.phase === key)
        for (const row of day.negativeAspects)
          if (matchesTarget(target, row.target) && pick(filter, row.source))
            counts.set(row.aspect, (counts.get(row.aspect) ?? 0) + row.count);
    return counts;
  };
  const now = total('period');
  const baselinePhase = data.phases.find(({ key }) => key === 'baseline');
  const then = baselinePhase && begun(baselinePhase) ? total('baseline') : null;
  const rows = [...now].sort((a, b) => b[1] - a[1]);
  if (!rows.length) return <p className="issue-empty">부정 의견이 없습니다.</p>;
  const all = rows.reduce((sum, [, count]) => sum + count, 0);
  const max = Math.max(1, ...rows.map(([, count]) => count));
  const labelWidth = 92,
    valueWidth = 92,
    rowHeight = 24;
  const barSpace = width - labelWidth - valueWidth;
  return (
    <div ref={ref} className="issue-chart-wrap">
      <Frame>
        <svg width={width} height={rows.length * rowHeight + 4} aria-label="측면별 부정 건수">
          {rows.map(([aspect, count], index) => {
            const before = then ? (then.get(aspect) ?? 0) : null;
            const y = index * rowHeight + 4;
            const length = (count / max) * barSpace;
            return (
              <g
                key={aspect ?? 'none'}
                className="issue-mark"
                {...bind(
                  Math.min(labelWidth + length, width - 180),
                  y + rowHeight,
                  aspectName(aspect),
                  [
                    ['부정', `${formatCount(count)}건`],
                    ['부정 중 비율', formatPercent(count / all)],
                    ...(before === null
                      ? []
                      : ([['비교 기간', `${formatCount(before)}건`]] as [string, string][])),
                  ],
                )}
              >
                <text
                  className="issue-row-label"
                  data-fair={aspect === 'fairness' || undefined}
                  x={labelWidth - 6}
                  y={y + 15}
                  textAnchor="end"
                >
                  {aspectName(aspect)}
                </text>
                <rect
                  x={labelWidth}
                  y={y}
                  width={barSpace}
                  height={rowHeight - 6}
                  fill="transparent"
                />
                <path
                  className="issue-fill-negative"
                  data-fair={aspect === 'fairness' || undefined}
                  d={`M${labelWidth},${y + 2}H${labelWidth + Math.max(0, length - 4)}Q${labelWidth + length},${y + 2} ${labelWidth + length},${y + 6}V${y + 12}Q${labelWidth + length},${y + 16} ${labelWidth + Math.max(0, length - 4)},${y + 16}H${labelWidth}Z`}
                />
                <text className="issue-value" x={labelWidth + length + 6} y={y + 14}>
                  {formatCount(count)}
                  {before !== null
                    ? ` (${count - before >= 0 ? '+' : ''}${formatCount(count - before)})`
                    : ''}
                </text>
              </g>
            );
          })}
        </svg>
        {view}
      </Frame>
      <p className="issue-chart-note">
        막대: 이슈 기간 부정 건수{then ? ' · 괄호: 비교 기간 대비 증감' : ' · 비교 기간 없음'} ·
        붉은 이름: 공정성
      </p>
    </div>
  );
}

/**
 * Rooms in the order they first carried the issue; each dot one opinion at its time, coloured
 * by stance, on the window bands. Count and negatives on the right; a dot opens the record.
 */
export function RoomStrip({
  data,
  target,
  filter,
  open,
  roomName,
}: {
  data: IssueOpinionsPayload;
  target: string;
  filter: IssueSourceFilter;
  open: (record: EventRecord) => void;
  roomName: (record: Pick<EventRecord, 'source' | 'room'>) => string;
}) {
  const { ref, width } = useWidth();
  const { bind, view } = useTip();
  const [all, setAll] = useState(false);
  const records = data.phases
    .filter(begun)
    .flatMap((phase) => phase.records)
    .filter(
      (record) =>
        matchesTarget(target, record.target) &&
        record.label !== 'excluded' &&
        pick(filter, record.source),
    );
  const rooms = new Map<string, { name: string; first: number; records: EventRecord[] }>();
  for (const record of records) {
    const key = `${record.source}:${record.room ?? ''}`;
    const room = rooms.get(key) ?? { name: roomName(record), first: record.at, records: [] };
    room.records.push(record);
    room.first = Math.min(room.first, record.at);
    rooms.set(key, room);
  }
  const ordered = [...rooms.values()].sort((a, b) => a.first - b.first);
  if (!ordered.length) return <p className="issue-empty">의견이 나온 방이 없습니다.</p>;
  const shown = all ? ordered : ordered.slice(0, 12);
  const firstDay = data.days[0]?.day ?? '';
  const lastDay = data.days.at(-1)?.day ?? firstDay;
  const start = Date.parse(`${firstDay}T00:00:00+09:00`);
  const end = Date.parse(`${lastDay}T00:00:00+09:00`) + 86_400_000;
  const narrow = width < 520;
  const labelWidth = narrow ? 0 : 150,
    countWidth = 70,
    rowHeight = narrow ? 34 : 22,
    top = 18;
  const span = width - labelWidth - countWidth - 8;
  const tx = (at: number) => labelWidth + ((at - start) / (end - start)) * span;
  const height = top + shown.length * rowHeight + 6;
  const dayX = (day: string) => tx(Date.parse(`${day}T00:00:00+09:00`));
  return (
    <div ref={ref} className="issue-chart-wrap">
      <Frame>
        <svg width={width} height={height} aria-label="방별 처음 나온 순서와 의견 시각">
          {bandsOf(data).map(({ phase }) => (
            <g key={phase.key} className={`issue-band-${tone[phase.key]}`}>
              <rect
                className="issue-band-rect"
                x={dayX(phase.from as string)}
                y={2}
                width={
                  dayX(phase.to as string) +
                  span / Math.max(1, data.days.length) -
                  dayX(phase.from as string)
                }
                height={height - 4}
              />
              <text className="issue-band-label" x={dayX(phase.from as string) + 4} y={13}>
                {windowName(phase.key)}
              </text>
            </g>
          ))}
          {shown.map((room, row) => {
            const y = top + row * rowHeight + rowHeight / 2 + (narrow ? 6 : 0);
            const negatives = room.records.filter(({ label }) => label === 'negative').length;
            return (
              <g key={`${room.name}:${room.first}`}>
                {narrow ? (
                  <text className="issue-row-label" x={4} y={y - 9}>
                    {row + 1}. {room.name}
                  </text>
                ) : (
                  <text className="issue-row-label" x={labelWidth - 6} y={y + 4} textAnchor="end">
                    {room.name.length > 18 ? `${room.name.slice(0, 17)}…` : room.name}
                  </text>
                )}
                <line className="issue-grid" x1={labelWidth} x2={labelWidth + span} y1={y} y2={y} />
                {room.records.map((record) => (
                  // biome-ignore lint/a11y/useSemanticElements: an SVG mark cannot be an HTML button; it takes focus and answers Enter itself
                  <circle
                    key={`${record.source}:${record.id}:${record.target}`}
                    className="issue-strip-dot"
                    data-label={
                      record.label === 'negative' || record.label === 'positive'
                        ? record.label
                        : 'other'
                    }
                    cx={tx(record.at)}
                    cy={y}
                    r={4}
                    onClick={() => open(record)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') open(record);
                    }}
                    {...bind(
                      Math.min(tx(record.at), width - 200),
                      y + 8,
                      `${room.name} · ${koreanClock(record.at)}`,
                      [
                        ['판정', labelNames[record.label] ?? record.label],
                        ['요지', record.summary ?? '요지 없음'],
                      ],
                    )}
                    role="button"
                  />
                ))}
                <text className="issue-value" x={width - 4} y={y + 4} textAnchor="end">
                  {formatCount(room.records.length)} · 부정 {formatCount(negatives)}
                </text>
              </g>
            );
          })}
        </svg>
        {view}
      </Frame>
      <Legend
        items={[
          { key: 'positive', label: '긍정' },
          { key: 'negative', label: '부정' },
          { key: 'other', label: '기타' },
        ]}
      />
      {ordered.length > 12 && (
        <button type="button" className="issue-more" onClick={() => setAll(!all)}>
          {all ? '처음 12곳만 보기' : `나머지 ${ordered.length - 12}곳 더 보기`}
        </button>
      )}
    </div>
  );
}

/** Daily negatives of one window as a tiny line, for the briefing. */
export function Sparkline({
  data,
  phase,
  target,
  filter,
}: {
  data: IssueOpinionsPayload;
  phase: EventPhaseSummary;
  target: string;
  filter: IssueSourceFilter;
}) {
  const days = data.days.filter((day) => day.phase === phase.key);
  const values = days.map((day) =>
    silent(data, day, filter) ? null : dayCounts(day, target, filter).negative,
  );
  const max = Math.max(1, ...values.map((value) => value ?? 0));
  const width = 72,
    height = 20;
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const path = values
    .map((value, index) =>
      value === null ? null : `${index * step},${height - 2 - (value / max) * (height - 4)}`,
    )
    .reduce<{ d: string; open: boolean }>(
      (acc, point) =>
        point === null
          ? { d: acc.d, open: false }
          : { d: `${acc.d}${acc.open ? 'L' : 'M'}${point}`, open: true },
      { d: '', open: false },
    ).d;
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return (
    <span className="issue-spark" data-tone={tone[phase.key]}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${windowName(phase.key)} 하루 부정 추이, 최대 ${max}건, 합계 ${total}건`}
      >
        <path d={path} />
      </svg>
    </span>
  );
}

/** A thin completion bar next to its number. */
export function Meter({ value }: { value: number | null }) {
  return (
    <span
      className="issue-meter"
      role="img"
      aria-label={`판정 완료율 ${value === null ? '-' : formatPercent(value)}`}
    >
      <span style={{ width: `${Math.round((value ?? 0) * 100)}%` }} />
    </span>
  );
}
