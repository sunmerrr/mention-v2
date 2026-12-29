import type {
  EventPhaseSummary,
  EventRecord,
  IssueOpinionsPayload,
} from '@app/shared/monitoring/contracts/issues';
import {
  chosenSources,
  dataDays,
  formatCount,
  formatDecimal,
  formatPercent,
  type IssueSourceFilter,
  koreanClock,
  matchesTarget,
  monthDay,
  sourceOf,
  tallyOf,
  windowName,
} from '@app/shared/monitoring/domain/issue-report';
import {
  type OpinionAspect,
  opinionAspectNames,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { useState } from 'react';
import { Link } from 'react-router-dom';

/**
 * The issue page's board: a row of large numbers, then one question per block — why (topics),
 * when (negatives a day), where (places by day). Picking a topic narrows the blocks under it.
 * Everything is counted from the window's negative records, so the table, the bars and the grid
 * always add up to the same number.
 */

const number = formatCount;
const md = monthDay;
/** The catch-all topic explains nothing: it is listed last. */
const OTHER_TOPIC = '기타';
const TOPIC_ROWS = 8;
const PLACE_ROWS = 10;
const GRID_COLUMNS = 14;
const DAILY_LIMIT = 31;

/** One line of the topic table, picked by target and key. */
export interface BoardPick {
  target: string;
  key: string;
}
/** A record's line in the topic table: its topic, or its aspect where no topic was named. */
export const boardKey = (record: Pick<EventRecord, 'topic' | 'aspect'>) =>
  record.topic ? `t:${record.topic}` : `a:${record.aspect ?? ''}`;
export const matchesPick = (pick: BoardPick | null, record: EventRecord) =>
  !pick || (record.target === pick.target && boardKey(record) === pick.key);

const aspectName = (aspect: string | null) =>
  aspect && aspect in opinionAspectNames
    ? opinionAspectNames[aspect as OpinionAspect]
    : '주제 미지정';

function dayBefore(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

interface Place {
  id: string;
  name: string;
}
function placeOf(data: IssueOpinionsPayload, record: EventRecord): Place {
  const source = sourceOf(data.sources, record.source);
  // A source without rooms (the forum) is one place.
  return record.room
    ? { id: `${record.source}:${record.room}`, name: record.room }
    : { id: record.source, name: source?.name ?? record.source };
}

export interface BoardRow extends BoardPick {
  label: string;
  /** `aspect`: no topic was named, so the judgement's aspect stands in. */
  kind: 'topic' | 'aspect';
  negative: number;
  strong: number;
  last: number;
  previous: number;
  places: number;
  firstAt: number;
  /** Every negative on it came on the window's latest day. */
  fresh: boolean;
}
export interface Board {
  phase: EventPhaseSummary;
  /** The window's latest day that has arrived, and the day before it. */
  lastDay: string;
  previousDay: string;
  negatives: EventRecord[];
  rows: BoardRow[];
  negative: number;
  strong: number;
  positive: number;
  places: number;
  /** Places whose first negative of the window came on its latest day. */
  newPlaces: number;
  perDay: number | null;
  positivePerDay: number | null;
  /** The window before this one, when it has data: its name and daily means. */
  before: { name: string; perDay: number; positivePerDay: number } | null;
}

export function buildBoard(
  data: IssueOpinionsPayload,
  phase: EventPhaseSummary,
  target: string,
  source: IssueSourceFilter,
): Board {
  const lastDay = phase.to ?? data.today;
  const previousDay = dayBefore(lastDay);
  const negatives = phase.records.filter(
    (record) =>
      record.label === 'negative' &&
      matchesTarget(target, record.target) &&
      (!source || record.source === source),
  );
  const groups = new Map<string, EventRecord[]>();
  for (const record of negatives) {
    const id = `${record.target}\u0000${boardKey(record)}`;
    groups.set(id, [...(groups.get(id) ?? []), record]);
  }
  const rows = [...groups.values()]
    .map((records): BoardRow => {
      const first = records[0] as EventRecord;
      return {
        target: first.target,
        key: boardKey(first),
        label: first.topic ?? aspectName(first.aspect),
        kind: first.topic ? 'topic' : 'aspect',
        negative: records.length,
        strong: records.filter(({ strength }) => strength === 'strong').length,
        last: records.filter(({ day }) => day === lastDay).length,
        previous: records.filter(({ day }) => day === previousDay).length,
        places: new Set(records.map((record) => placeOf(data, record).id)).size,
        firstAt: Math.min(...records.map(({ at }) => at)),
        fresh: records.every(({ day }) => day === lastDay),
      };
    })
    .sort(
      (a, b) =>
        Number(a.label === OTHER_TOPIC) - Number(b.label === OTHER_TOPIC) ||
        b.negative - a.negative ||
        b.last - a.last ||
        a.label.localeCompare(b.label, 'ko'),
    );
  const firstByPlace = new Map<string, string>();
  for (const record of negatives) {
    const { id } = placeOf(data, record);
    const seen = firstByPlace.get(id);
    if (!seen || record.day < seen) firstByPlace.set(id, record.day);
  }
  const days = dataDays(data, phase.key, source);
  const positive = tallyOf(phase, target, source)?.counts.positive ?? 0;
  const begunPhases = data.phases.filter(({ status }) => status === 'past' || status === 'ongoing');
  const earlier = begunPhases[begunPhases.findIndex(({ key }) => key === phase.key) - 1];
  const earlierDays = earlier ? dataDays(data, earlier.key, source) : 0;
  const earlierTally = earlier && earlierDays ? tallyOf(earlier, target, source) : undefined;
  return {
    phase,
    lastDay,
    previousDay,
    negatives,
    rows,
    negative: negatives.length,
    strong: negatives.filter(({ strength }) => strength === 'strong').length,
    positive,
    places: firstByPlace.size,
    newPlaces: [...firstByPlace.values()].filter((day) => day === lastDay).length,
    perDay: days ? negatives.length / days : null,
    positivePerDay: days ? positive / days : null,
    before:
      earlier && earlierTally
        ? {
            name: windowName(earlier.key),
            perDay: earlierTally.counts.negative / earlierDays,
            positivePerDay: earlierTally.counts.positive / earlierDays,
          }
        : null,
  };
}

/** The one sentence under the numbers: the largest topic, and what the latest day added. */
export function boardSentence(board: Board, many: boolean) {
  const top = board.rows[0];
  if (!top) return '이 구간에는 부정 의견이 없습니다.';
  const name = (row: BoardRow) => `${many ? `${row.target} ` : ''}"${row.label}"`;
  const parts = [
    `가장 큰 주제는 ${name(top)} ${number(top.negative)}건(부정의 ${formatPercent(top.negative / board.negative)})`,
  ];
  const fresh = board.rows.filter((row) => row.fresh && row.label !== OTHER_TOPIC).slice(0, 3);
  // Only the running window has a "today"; in a finished one the last day is just a day.
  if (
    board.phase.status === 'ongoing' &&
    fresh.length &&
    board.negative > fresh.reduce((sum, row) => sum + row.negative, 0)
  )
    parts.push(
      `${md(board.lastDay)}에 새로 나온 주제는 ${fresh.map((row) => `${name(row)} ${number(row.negative)}건`).join(', ')}`,
    );
  return `${parts.join('. ')}.`;
}

/** Which way a daily mean moved against the window before; `bad` colours a rise red. */
function Trend({
  now,
  before,
  name,
  bad,
}: {
  now: number;
  before: number;
  name: string;
  bad: boolean;
}) {
  const diff = now - before;
  const flat = Math.abs(diff) < 0.05;
  const up = diff > 0;
  return (
    <span className="issue-kpi-trend" data-dir={flat ? 'flat' : up === bad ? 'worse' : 'better'}>
      {flat ? '→' : up ? '▲' : '▼'} {name} 구간 {formatDecimal(before)}건
    </span>
  );
}

export function Kpis({ board }: { board: Board }) {
  const { before } = board;
  return (
    <dl className="issue-kpis">
      <div className="issue-kpi" data-tone="negative">
        <dt>부정</dt>
        <dd>
          {number(board.negative)}
          <small>건</small>
        </dd>
        <p>
          하루 평균 {board.perDay === null ? '-' : `${formatDecimal(board.perDay)}건`}
          {before && board.perDay !== null && (
            <Trend now={board.perDay} before={before.perDay} name={before.name} bad />
          )}
        </p>
      </div>
      <div className="issue-kpi" data-tone="negative">
        <dt>뚜렷한 부정</dt>
        <dd>
          {number(board.strong)}
          <small>건</small>
        </dd>
        <p>
          {board.negative
            ? `부정의 ${formatPercent(board.strong / board.negative)}`
            : '부정 의견 없음'}
        </p>
      </div>
      <div className="issue-kpi" data-tone="negative">
        <dt>부정이 나온 곳</dt>
        <dd>
          {number(board.places)}
          <small>곳</small>
        </dd>
        <p>
          {md(board.lastDay)}에 새로 {number(board.newPlaces)}곳
        </p>
      </div>
      <div className="issue-kpi" data-tone="positive">
        <dt>긍정</dt>
        <dd>
          {number(board.positive)}
          <small>건</small>
        </dd>
        <p>
          하루 평균{' '}
          {board.positivePerDay === null ? '-' : `${formatDecimal(board.positivePerDay)}건`}
          {before && board.positivePerDay !== null && (
            <Trend
              now={board.positivePerDay}
              before={before.positivePerDay}
              name={before.name}
              bad={false}
            />
          )}
        </p>
      </div>
    </dl>
  );
}

/** A count with its bar: the clear part solid, the passing part pale. */
function CountBar({ negative, strong, max }: { negative: number; strong: number; max: number }) {
  return (
    <span className="issue-board-bar">
      <span style={{ width: `${(negative / max) * 100}%` }}>
        <i data-key="strong" style={{ flexGrow: strong }} />
        <i data-key="light" style={{ flexGrow: negative - strong }} />
      </span>
    </span>
  );
}

export function TopicTable({
  board,
  many,
  pick,
  onPick,
  reportHref,
}: {
  board: Board;
  many: boolean;
  pick: BoardPick | null;
  onPick: (pick: BoardPick | null) => void;
  /** The one-page report of a topic; absent where the window has none. */
  reportHref?: (row: BoardRow) => string;
}) {
  const [all, setAll] = useState(false);
  if (!board.rows.length) return <p className="issue-board-empty">부정 의견이 없습니다.</p>;
  const max = Math.max(...board.rows.map(({ negative }) => negative));
  const picked = (row: BoardRow) => pick?.target === row.target && pick.key === row.key;
  // A picked row stays in sight even when it sits under the fold.
  const rows = all
    ? board.rows
    : board.rows.filter((row, index) => index < TOPIC_ROWS || picked(row));
  return (
    <div className="issue-board-scroll">
      <table className="issue-topics">
        <thead>
          <tr>
            <th scope="col">주제</th>
            <th scope="col" className="issue-topics-wide">
              부정
              <span className="issue-board-legend">
                <i data-key="strong" /> 뚜렷 <i data-key="light" /> 가벼움
              </span>
            </th>
            <th scope="col">뚜렷</th>
            <th scope="col">{md(board.lastDay)}</th>
            <th scope="col">{md(board.previousDay)}</th>
            <th scope="col">나온 곳</th>
            <th scope="col">처음 나온 때</th>
            {reportHref && <th scope="col">보고</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.target}:${row.key}`} data-picked={picked(row) || undefined}>
              <th scope="row">
                <button
                  type="button"
                  aria-pressed={picked(row)}
                  onClick={() => onPick(picked(row) ? null : { target: row.target, key: row.key })}
                >
                  {many && <span className="issue-topics-target">{row.target}</span>}
                  <b>{row.label}</b>
                  {row.kind === 'aspect' && (
                    <em title="주제가 붙지 않은 판정은 측면으로 묶었습니다">측면</em>
                  )}
                  {row.fresh && <em data-key="fresh">새로 나옴</em>}
                </button>
              </th>
              <td className="issue-topics-wide">
                <span className="issue-topics-count">{number(row.negative)}</span>
                <CountBar negative={row.negative} strong={row.strong} max={max} />
              </td>
              <td>{number(row.strong)}</td>
              <td>{number(row.last)}</td>
              <td>{number(row.previous)}</td>
              <td>{number(row.places)}곳</td>
              <td>{koreanClock(row.firstAt)}</td>
              {reportHref && (
                <td>{row.kind === 'topic' && <Link to={reportHref(row)}>열기 ›</Link>}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {board.rows.length > TOPIC_ROWS && (
        <button type="button" className="issue-board-more" onClick={() => setAll(!all)}>
          {all ? '위 8개만 보기' : `나머지 ${number(board.rows.length - TOPIC_ROWS)}개 주제 보기`}
        </button>
      )}
    </div>
  );
}

interface Bucket {
  key: string;
  label: string;
  days: string[];
}
/** The window's days with data: one a column, or weeks when there are more than a month of them. */
export function boardBuckets(
  data: IssueOpinionsPayload,
  phase: EventPhaseSummary,
  source: IssueSourceFilter,
): Bucket[] {
  const ids = chosenSources(data.sources, source).map(({ id }) => id);
  const days = data.days
    .filter((day) => day.phase === phase.key && ids.some((id) => day.volume[id] !== null))
    .map(({ day }) => day);
  if (days.length <= DAILY_LIMIT)
    return days.map((day) => ({ key: day, label: md(day), days: [day] }));
  const weeks: Bucket[] = [];
  // Weeks are cut from the end, so the latest column is always a full, current week.
  for (let end = days.length; end > 0; end -= 7) {
    const chunk = days.slice(Math.max(0, end - 7), end);
    const first = chunk[0] as string;
    weeks.unshift({ key: first, label: `${md(first)}~`, days: chunk });
  }
  return weeks;
}

export function DayBars({
  buckets,
  records,
  day,
  onDay,
}: {
  buckets: Bucket[];
  records: EventRecord[];
  day: string | null;
  onDay: (day: string | null) => void;
}) {
  if (!buckets.length) return <p className="issue-board-empty">아직 집계할 날이 없습니다.</p>;
  const cells = buckets.map((bucket) => {
    const own = records.filter((record) => bucket.days.includes(record.day));
    return {
      bucket,
      negative: own.length,
      strong: own.filter(({ strength }) => strength === 'strong').length,
    };
  });
  const max = Math.max(1, ...cells.map(({ negative }) => negative));
  const weekly = buckets.some(({ days }) => days.length > 1);
  // Labels thin out when columns get narrow; every value stays written on its bar.
  const step = Math.ceil(buckets.length / 16);
  return (
    <div className="issue-board-scroll">
      <div className="issue-bars" style={{ minWidth: buckets.length * 22 }}>
        {cells.map(({ bucket, negative, strong }, index) => {
          const body = (
            <>
              <span className="issue-bars-plot">
                <span className="issue-bars-value" data-zero={negative === 0 || undefined}>
                  {number(negative)}
                </span>
                <span className="issue-bars-stack" style={{ height: `${(negative / max) * 100}%` }}>
                  <i data-key="strong" style={{ flexGrow: strong }} />
                  <i data-key="light" style={{ flexGrow: negative - strong }} />
                </span>
              </span>
              <span className="issue-bars-label">
                {(buckets.length - 1 - index) % step === 0 ? bucket.label : ''}
              </span>
            </>
          );
          const title = `${bucket.label} 부정 ${number(negative)}건 (뚜렷 ${number(strong)})`;
          return weekly ? (
            <div className="issue-bars-col" key={bucket.key} title={title}>
              {body}
            </div>
          ) : (
            <button
              type="button"
              className="issue-bars-col"
              key={bucket.key}
              title={title}
              aria-label={`${title}, 이 날의 근거만 보기`}
              aria-pressed={day === bucket.key}
              onClick={() => onDay(day === bucket.key ? null : bucket.key)}
            >
              {body}
            </button>
          );
        })}
      </div>
      <p className="issue-board-note">
        <span className="issue-board-legend">
          <i data-key="strong" /> 뚜렷한 부정 <i data-key="light" /> 가벼운 부정
        </span>
        {weekly
          ? '한 달이 넘는 구간이라 주 단위로 묶었습니다.'
          : '막대를 누르면 근거가 그날로 좁혀집니다.'}
      </p>
    </div>
  );
}

/** Places down the side in the order the negatives reached them, days across, a count per cell. */
export function SpreadGrid({
  data,
  buckets,
  records,
}: {
  data: IssueOpinionsPayload;
  buckets: Bucket[];
  records: EventRecord[];
}) {
  const [all, setAll] = useState(false);
  if (!records.length) return <p className="issue-board-empty">부정 의견이 없습니다.</p>;
  const columns = buckets.slice(-GRID_COLUMNS);
  const places = new Map<string, { place: Place; records: EventRecord[]; firstAt: number }>();
  for (const record of records) {
    const place = placeOf(data, record);
    const entry = places.get(place.id) ?? { place, records: [], firstAt: record.at };
    entry.records.push(record);
    entry.firstAt = Math.min(entry.firstAt, record.at);
    places.set(place.id, entry);
  }
  const ranked = [...places.values()].sort((a, b) => b.records.length - a.records.length);
  const shown = (all ? ranked : ranked.slice(0, PLACE_ROWS)).sort((a, b) => a.firstAt - b.firstAt);
  const rest = ranked.slice(PLACE_ROWS);
  const count = (own: EventRecord[], days: string[]) =>
    own.filter((record) => days.includes(record.day)).length;
  const max = Math.max(
    1,
    ...shown.flatMap(({ records: own }) => columns.map(({ days }) => count(own, days))),
  );
  return (
    <div className="issue-board-scroll">
      <table className="issue-grid">
        <thead>
          <tr>
            <th scope="col">방·게시판 (처음 나온 순)</th>
            {columns.map(({ key, label }) => (
              <th scope="col" key={key}>
                {label}
              </th>
            ))}
            <th scope="col">합계</th>
          </tr>
        </thead>
        <tbody>
          {shown.map(({ place, records: own }) => (
            <tr key={place.id}>
              <th scope="row" title={place.name}>
                {place.name}
              </th>
              {columns.map(({ key, days }) => {
                const value = count(own, days);
                return (
                  <td
                    key={key}
                    data-empty={value === 0 || undefined}
                    style={
                      value
                        ? { ['--issue-grid-fill' as string]: `${15 + (value / max) * 60}%` }
                        : undefined
                    }
                  >
                    {value ? number(value) : '·'}
                  </td>
                );
              })}
              <td className="issue-grid-total">{number(own.length)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="issue-board-note">
        칸의 숫자는 그날 그곳의 부정 건수입니다.
        {buckets.length > columns.length &&
          ` 최근 ${number(columns.length)}칸만 보입니다(합계는 구간 전체).`}
        {rest.length > 0 && (
          <button type="button" className="issue-board-more" onClick={() => setAll(!all)}>
            {all
              ? `많은 순 ${number(PLACE_ROWS)}곳만 보기`
              : `그 밖 ${number(rest.length)}곳 ${number(rest.reduce((sum, { records: own }) => sum + own.length, 0))}건 보기`}
          </button>
        )}
      </p>
    </div>
  );
}
