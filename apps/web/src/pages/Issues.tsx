import {
  type EventLabel,
  type EventPhaseSummary,
  type EventRecord,
  eventLabels,
  type IssueListPayload,
  type IssueOpinionsPayload,
  type IssueSource,
  type IssueWindowKey,
  issueKindNames,
} from '@app/shared/monitoring/contracts/issues';
import {
  begun,
  caveats,
  chosenSources,
  formatCount,
  formatDecimal,
  formatPercent,
  type IssueFocus,
  type IssueSourceFilter,
  issueBriefing,
  issueTableRows,
  koreanClock,
  matchesTarget,
  monthDay,
  recordPath,
  sourceLabel,
  sourceOf,
  sourceOptions,
  windowName,
} from '@app/shared/monitoring/domain/issue-report';
import {
  type OpinionAspect,
  opinionAspectNames,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Empty, Failure, labels, Pending, Sentiment, time } from '../components/ui';
import {
  Badge,
  Button,
  Callout,
  Disclosure,
  Flex,
  PageHeader,
  ReportSection,
  Select,
  Table,
  Tabs,
  Text,
  TextField,
} from '../design-system';
import { relatedHref } from '../navigation';
import { api } from '../queries';
import { IssueTopic } from './IssueTopic';
import {
  AspectBars,
  AspectHeatmap,
  DailyChart,
  fairnessSeries,
  LinePanel,
  Meter,
  per10kSeries,
  RoomStrip,
  SlopeChart,
  tone,
} from './issue-charts';

const pageSize = 15;
const number = formatCount;
const decimal = formatDecimal;
const percent = formatPercent;
const md = monthDay;

/** The windows that have begun, the issue period first for a period issue. */
const started = (data: IssueOpinionsPayload) => {
  const phases = data.phases.filter(begun);
  return data.issue.kind === 'period' ? [...phases].reverse() : phases;
};
const detailHref = (sources: IssueSource[], record: EventRecord) =>
  relatedHref(recordPath(sources, record), '/issues');

/** A window's name in its colour, so the colour never stands alone. */
function PhaseMark({ phase }: { phase: IssueWindowKey }) {
  return (
    <span className="issue-phase-mark" data-tone={tone[phase]}>
      {windowName(phase)}
    </span>
  );
}

/** One short mark next to a number; the words are in 집계 기준. */
function Caveat({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <abbr className="issue-caveat" title={notes.join('\n')} aria-label={notes.join(', ')}>
      *
    </abbr>
  );
}

/** A negative bar: the clear part solid, the passing part pale; the legend says which is which. */
function NegativeBar({
  negative,
  strong,
  max,
}: {
  negative: number;
  strong: number | null;
  max: number;
}) {
  const clear = strong ?? 0;
  return (
    <span className="issue-focus-track">
      <span className="issue-focus-bar" style={{ width: `${(negative / max) * 100}%` }}>
        {strong !== null && <i data-key="strong" style={{ flexGrow: clear }} />}
        <i data-key={strong === null ? 'any' : 'light'} style={{ flexGrow: negative - clear }} />
      </span>
    </span>
  );
}

/**
 * The briefing's picture: for each target with enough negatives, why (its negative aspects, every
 * bar labelled with its count), where it spread and the strongest evidence. The table below keeps
 * the plain counts, so this does not repeat them.
 */
function FocusChart({
  focus,
  sources,
  issueId,
}: {
  focus: IssueFocus;
  sources: IssueSource[];
  issueId: string;
}) {
  const topicHref = (target: string, topic: string) =>
    `/issues?${new URLSearchParams({ issue: issueId, target, topic })}`;
  const max = Math.max(
    1,
    ...focus.rows.flatMap(({ aspects }) => aspects.map(({ negative }) => negative)),
  );
  const topicMax = Math.max(
    1,
    ...focus.rows.flatMap(({ topics }) => topics.map(({ negative }) => negative)),
  );
  const strengths = focus.rows.some(
    ({ aspects, topics }) => topics.length > 0 || aspects.some(({ strong }) => strong !== null),
  );
  return (
    <figure className="issue-focus" aria-label="대상별 부정 이유">
      {focus.headline && <p className="issue-focus-headline">{focus.headline}</p>}
      {focus.latest && <p className="issue-focus-latest">{focus.latest}</p>}
      {focus.rows.length > 0 && (
        <figcaption>
          <PhaseMark phase={focus.phase} /> 대상별 부정 이유 ({number(focus.days)}일)
          {strengths && (
            <span className="issue-focus-legend">
              <i data-key="strong" /> 뚜렷한 부정 <i data-key="light" /> 가벼운 부정
            </span>
          )}
        </figcaption>
      )}
      {focus.rows.map((row) => (
        <div className="issue-focus-target" key={row.name}>
          <p className="issue-focus-head">
            <b>{row.name}</b>
            <span>
              부정 <b>{number(row.negative)}건</b> · 의견 {number(row.opinions)}건 중{' '}
              {percent(row.negative / row.opinions)} · 하루 {decimal(row.negativePerDay)}
              {focus.previous && row.previousPerDay !== null && (
                <>
                  {' '}
                  ← {windowName(focus.previous)} {decimal(row.previousPerDay)}
                </>
              )}
            </span>
          </p>
          {row.topics.map((topic) => (
            <Link
              className="issue-focus-topic"
              key={topic.topic}
              to={topicHref(row.name, topic.topic)}
              aria-label={`${row.name} ${topic.topic} 보고 보기`}
            >
              <div className="issue-focus-aspect">
                <span>
                  <b>{topic.topic}</b>
                  {topic.fresh && <em className="issue-focus-fresh">오늘 처음</em>}
                </span>
                <NegativeBar negative={topic.negative} strong={topic.strong} max={topicMax} />
                <span className="issue-focus-value">
                  {number(topic.negative)}건<small> (뚜렷 {number(topic.strong)})</small>
                </span>
              </div>
              <p className="issue-focus-note">
                오늘 {number(topic.today)}건 · 전날 {number(topic.yesterday)}건 ·{' '}
                {topic.spread
                  .map(({ short, places, records }) =>
                    places > 1 && places < records
                      ? `${short} ${number(places)}곳 ${number(records)}건`
                      : `${short} ${number(records)}건`,
                  )
                  .join(' · ')}{' '}
                · {koreanClock(topic.firstAt)} 처음
              </p>
            </Link>
          ))}
          {row.topics.length > 0 && (row.restTopics.length > 0 || row.untagged > 0) && (
            <p className="issue-focus-note">
              그 밖의 주제:{' '}
              {[
                ...row.restTopics.map(({ topic, negative }) => `${topic} ${number(negative)}`),
                ...(row.untagged > 0 ? [`주제 없음 ${number(row.untagged)}`] : []),
              ].join(' · ')}
            </p>
          )}
          {row.topics.length > 0 && row.aspects.length > 0 && (
            <p className="issue-focus-note">
              측면별:{' '}
              {[...row.aspects, ...row.restAspects]
                .map(({ name, negative }) => `${name} ${number(negative)}`)
                .join(' · ')}
            </p>
          )}
          {row.topics.length === 0 &&
            row.aspects.map((aspect) => (
              <div className="issue-focus-aspect" key={aspect.aspect ?? 'none'}>
                <span>{aspect.name}</span>
                <NegativeBar negative={aspect.negative} strong={aspect.strong} max={max} />
                <span className="issue-focus-value">
                  {number(aspect.negative)}건
                  {aspect.strong !== null && <small> (뚜렷 {number(aspect.strong)})</small>}
                </span>
              </div>
            ))}
          {row.topics.length === 0 && row.restAspects.length > 0 && (
            <p className="issue-focus-note">
              그 밖:{' '}
              {row.restAspects
                .map(({ name, negative }) => `${name} ${number(negative)}`)
                .join(' · ')}
            </p>
          )}
          {row.spread.length > 0 && (
            <p className="issue-focus-note">
              부정이 나온 곳:{' '}
              {row.spread
                .map(({ short, places, records }) =>
                  places > 1
                    ? `${short} ${number(places)}곳 ${number(records)}건`
                    : `${short} ${number(records)}건`,
                )
                .join(' · ')}
            </p>
          )}
          {row.evidence && row.topics.length === 0 && (
            <p className="issue-focus-note">
              대표 근거:{' '}
              <Link to={detailHref(sources, row.evidence.record)}>"{row.evidence.quote}"</Link>{' '}
              {row.evidence.tail}
            </p>
          )}
        </div>
      ))}
      {focus.calm.length > 0 && (
        <p className="issue-focus-note">
          부정이 적은 대상:{' '}
          {focus.calm
            .map(
              ({ name, opinions, negative, positive }) =>
                `${name} 의견 ${number(opinions)}건 (부정 ${number(negative)} · 긍정 ${number(positive)})`,
            )
            .join(' · ')}
        </p>
      )}
      {focus.few.length > 0 && (
        <p className="issue-focus-note">
          의견이 적은 대상:{' '}
          {focus.few.map(({ name, opinions }) => `${name} ${number(opinions)}건`).join(' · ')}
        </p>
      )}
    </figure>
  );
}

function Briefing({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
}) {
  const briefing = issueBriefing(data, target, source);
  const lines = briefing.focus ? [] : briefing.lines;
  return (
    <section className="issue-briefing" aria-label="브리핑">
      <Flex justify="between" align="baseline" gap="2" wrap="wrap">
        <Text size="3" weight="bold">
          {briefing.title}
        </Text>
        <Text size="1" color="gray">
          {sourceLabel(data.sources, source)} · 기준 {md(data.today)}
        </Text>
      </Flex>
      {briefing.focus && (
        <FocusChart focus={briefing.focus} sources={data.sources} issueId={data.issue.id} />
      )}
      {lines.length ? (
        <ul>
          {lines.map((line, index) => (
            <li key={line.key}>
              {line.phase && line.phase !== lines[index - 1]?.phase && (
                <PhaseMark phase={line.phase} />
              )}
              {line.evidence ? (
                <>
                  가장 강한 근거:{' '}
                  <Link to={detailHref(data.sources, line.evidence.record)}>
                    "{line.evidence.quote}"
                  </Link>{' '}
                  {line.evidence.tail}
                </>
              ) : (
                line.text
              )}
            </li>
          ))}
        </ul>
      ) : (
        !briefing.focus && (
          <Text as="p" size="2" color="gray">
            아직 집계할 구간이 없습니다.
          </Text>
        )
      )}
      {briefing.footnote && (
        <Text as="p" size="1" color="gray">
          {briefing.footnote}
          <Caveat notes={briefing.notes} />
        </Text>
      )}
    </section>
  );
}

/** Targets × windows in one table; every number appears once on the page. */
function PhaseTable({ data, source }: { data: IssueOpinionsPayload; source: IssueSourceFilter }) {
  const rows = issueTableRows(data, source);
  const chosen = chosenSources(data.sources, source);
  const many = data.issue.targets.length > 1;
  return (
    <div className="event-table-scroll">
      <Table.Root size="1" style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>{many ? '대상 · 구간' : '구간'}</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>의견</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>하루 평균</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정 비율</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>판정 완료율</Table.ColumnHeaderCell>
            {chosen.map(({ id, short, unit }) => (
              <Table.ColumnHeaderCell key={id}>
                {short} 1만 {unit}당
              </Table.ColumnHeaderCell>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={`${row.target}:${row.key}`} data-tone={tone[row.key]}>
              <Table.RowHeaderCell>
                {many && `${row.target} · `}
                <PhaseMark phase={row.key} />{' '}
                <Text size="1" color="gray">
                  {row.range}
                </Text>
                <Caveat notes={row.notes} />
              </Table.RowHeaderCell>
              {row.waiting ? (
                <Table.Cell colSpan={4 + chosen.length}>
                  <Text size="1" color="gray">
                    {row.waiting}
                  </Text>
                </Table.Cell>
              ) : (
                <>
                  <Table.Cell>{number(row.opinions)}</Table.Cell>
                  <Table.Cell>{row.perDay === null ? '-' : decimal(row.perDay)}</Table.Cell>
                  <Table.Cell>
                    {row.negativeShare === null ? '-' : percent(row.negativeShare)}
                  </Table.Cell>
                  <Table.Cell>
                    <Meter value={row.completion} />{' '}
                    {row.completion === null ? '-' : percent(row.completion)}
                  </Table.Cell>
                  {row.per10k.map(({ source: id, value }) => (
                    <Table.Cell key={id}>{value === null ? '-' : decimal(value)}</Table.Cell>
                  ))}
                </>
              )}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </div>
  );
}

function Rules({ data, source }: { data: IssueOpinionsPayload; source: IssueSourceFilter }) {
  const notes = data.phases.flatMap((phase) =>
    caveats(data, phase, source).map((note) => `${windowName(phase.key)}: ${note}`),
  );
  return (
    <Disclosure title="집계 기준">
      <ul className="event-rules">
        {[
          ...data.rules,
          '의견: 판단 제외를 뺀 건수. 하루 평균: 의견 ÷ 고른 출처의 데이터가 있는 날. 부정 비율: 부정 ÷ 의견.',
          '브리핑 문장은 위 숫자에서 정해진 규칙으로 만듭니다(AI 생성 아님). 측면 증가는 하루 평균 부정 건수의 차이입니다.',
          ...notes.map((note) => `* ${note}`),
          `정의 출처: ${data.stored === 'saved' ? `저장된 정의 (revision ${data.revision})` : '코드 기본값 (아직 저장한 정의 없음)'}`,
        ].map((rule) => (
          <li key={rule}>
            <Text size="1" color="gray">
              {rule}
            </Text>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function Scope({ data }: { data: IssueOpinionsPayload }) {
  const { issue } = data;
  const occurrence = issue.tournament?.occurrence;
  const bits = [
    `대상 ${issue.targets.join('·')}`,
    occurrence &&
      `${occurrence.name} ${md(occurrence.start)}~${md(occurrence.end)}${occurrence.venue ? ` · ${occurrence.venue}` : ''}`,
    issue.period && `${md(issue.period.start)}~${issue.period.end ? md(issue.period.end) : '열림'}`,
    issue.period?.keywords.length && `하위 키워드 ${issue.period.keywords.join('·')}`,
    issue.period?.query && `검색어 '${issue.period.query}'`,
    issue.period && (issue.period.compare ? '앞 같은 길이 비교' : '비교 기간 없음'),
  ].filter(Boolean);
  return (
    <Flex gap="2" wrap="wrap" align="center" className="issue-scope">
      <Badge color="iris" variant="soft">
        {issueKindNames[issue.kind]}
      </Badge>
      <Text size="1" color="gray">
        {bits.join(' · ')}
      </Text>
    </Flex>
  );
}

function Daily({
  data,
  target,
  source,
  day,
  onDay,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
  day: string | null;
  onDay: (day: string | null) => void;
}) {
  if (!data.days.length) return <Empty>아직 집계할 날이 없습니다.</Empty>;
  const units = chosenSources(data.sources, source)
    .map(({ short, unit }) => `${short} ${unit}`)
    .join('·');
  return (
    <Flex direction="column" gap="2">
      <DailyChart data={data} target={target} filter={source} selected={day} onSelect={onDay} />
      <LinePanel
        data={data}
        title={`${units} 1만 건당 의견 수`}
        values={per10kSeries(data, target, source)}
        format={(value) => decimal(value)}
      />
      {data.issue.kind === 'period' && (
        <LinePanel
          data={data}
          title="공정성 부정 누적"
          values={fairnessSeries(data, target, source)}
          format={(value) => `${number(value)}건`}
        />
      )}
      <Text size="1" color="gray">
        막대를 누르면(또는 Enter) 아래 근거 목록이 그날로 걸러집니다.
      </Text>
    </Flex>
  );
}

function RoomTable({
  data,
  rooms,
  offset,
}: {
  data: IssueOpinionsPayload;
  rooms: EventPhaseSummary['rooms'];
  offset: number;
}) {
  return (
    <div className="event-table-scroll">
      <Table.Root size="1" style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>순서</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>방·게시판</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>처음 나온 시각</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>건수</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정 건수</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rooms.map((room, index) => {
            const name = sourceOf(data.sources, room.source)?.name ?? room.source;
            return (
              <Table.Row key={`${room.source}:${room.roomId ?? room.room}`}>
                <Table.Cell>{offset + index + 1}</Table.Cell>
                <Table.RowHeaderCell>
                  {room.room}
                  {room.room === name ? '' : ` (${name})`}
                </Table.RowHeaderCell>
                <Table.Cell>{time(room.firstAt)}</Table.Cell>
                <Table.Cell>{number(room.total)}</Table.Cell>
                <Table.Cell>{number(room.negative)}</Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Root>
    </div>
  );
}

function Rooms({ data, source }: { data: IssueOpinionsPayload; source: IssueSourceFilter }) {
  const phases = started(data);
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  return (
    <Tabs.Root defaultValue={phases[0]?.key}>
      <Tabs.List>
        {phases.map((phase) => (
          <Tabs.Trigger key={phase.key} value={phase.key}>
            <PhaseMark phase={phase.key} />{' '}
            {number(phase.rooms.filter((room) => !source || room.source === source).length)}곳
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {phases.map((phase) => {
        const rooms = phase.rooms.filter((room) => !source || room.source === source);
        return (
          <Tabs.Content key={phase.key} value={phase.key} style={{ paddingTop: 12 }}>
            {rooms.length ? (
              <>
                <RoomTable data={data} rooms={rooms.slice(0, 10)} offset={0} />
                {rooms.length > 10 && (
                  <Disclosure title={`나머지 ${number(rooms.length - 10)}곳`}>
                    <RoomTable data={data} rooms={rooms.slice(10)} offset={10} />
                  </Disclosure>
                )}
              </>
            ) : (
              <Empty>이 구간에 의견이 나온 방이 없습니다.</Empty>
            )}
          </Tabs.Content>
        );
      })}
    </Tabs.Root>
  );
}

function Aspects({ data, target }: { data: IssueOpinionsPayload; target: string }) {
  const phases = started(data);
  /** Aspect rows of a window for the target, or merged across every target for ''. */
  const aspectsOf = (phase: EventPhaseSummary) => {
    const merged = new Map<string | null, (typeof phase.targets)[number]['aspects'][number]>();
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
    return [...merged.values()];
  };
  const names = new Map<string, string>();
  for (const phase of phases)
    for (const { aspect } of aspectsOf(phase))
      names.set(
        aspect ?? '',
        aspect && aspect in opinionAspectNames
          ? opinionAspectNames[aspect as OpinionAspect]
          : '주제 미지정',
      );
  if (!names.size) return <Empty>부정·혼합 의견이 없습니다.</Empty>;
  const row = (phase: EventPhaseSummary, aspect: string) =>
    aspectsOf(phase).find((item) => (item.aspect ?? '') === aspect);
  const cell = (phase: EventPhaseSummary, aspect: string) => {
    const own = row(phase, aspect);
    if (!own) return '0';
    return `${number(own.negative)}${own.strongNegative ? ` (뚜렷 ${number(own.strongNegative)})` : ''}${own.mixed ? ` +혼합 ${number(own.mixed)}` : ''}`;
  };
  const order = [...names.keys()].sort((a, b) => {
    const sum = (aspect: string) =>
      phases.reduce((total, phase) => total + (row(phase, aspect)?.negative ?? 0), 0);
    return sum(b) - sum(a);
  });
  return (
    <div className="event-table-scroll">
      <Table.Root size="1" style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>주제</Table.ColumnHeaderCell>
            {phases.map((phase) => (
              <Table.ColumnHeaderCell key={phase.key}>
                <PhaseMark phase={phase.key} /> 부정
              </Table.ColumnHeaderCell>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {order.map((aspect) => (
            <Table.Row key={aspect} data-aspect={aspect || undefined}>
              <Table.RowHeaderCell>{names.get(aspect)}</Table.RowHeaderCell>
              {phases.map((phase) => (
                <Table.Cell key={phase.key}>{cell(phase, aspect)}</Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </div>
  );
}

const labelFilters: { value: '' | EventLabel; label: string }[] = [
  { value: '', label: '모든 판정' },
  ...eventLabels.map((value) => ({ value, label: labels[value] })),
];

function RecordList({ data, records }: { data: IssueOpinionsPayload; records: EventRecord[] }) {
  const [shown, setShown] = useState(pageSize);
  if (!records.length) return <Empty>이 조건에 맞는 기록이 없습니다.</Empty>;
  return (
    <Flex direction="column" gap="3">
      <ul className="event-records">
        {records.slice(0, shown).map((record) => {
          const name = sourceOf(data.sources, record.source)?.name ?? record.source;
          return (
            <li key={`${record.source}:${record.id}:${record.target}`}>
              <Flex gap="2" align="center" wrap="wrap">
                <Sentiment label={record.label} />
                {record.strength === 'strong' && (
                  <Badge color="red" variant="outline">
                    뚜렷한 의견
                  </Badge>
                )}
                <Badge color="indigo" variant="soft">
                  {record.target}
                </Badge>
                {record.origin && (
                  <Badge color={record.origin === 'human' ? 'jade' : 'gray'} variant="outline">
                    {record.origin === 'human' ? '사람 판정' : 'AI 판정'}
                  </Badge>
                )}
                {record.aspect && record.aspect in opinionAspectNames && (
                  <Badge color={record.aspect === 'fairness' ? 'amber' : 'gray'} variant="soft">
                    {opinionAspectNames[record.aspect as OpinionAspect]}
                  </Badge>
                )}
                {record.matched.map((word) => (
                  <Badge key={word} color="gray" variant="outline">
                    #{word}
                  </Badge>
                ))}
                <Text size="1" color="gray">
                  {name}
                  {record.room && record.room !== name ? ` · ${record.room}` : ''} ·{' '}
                  {time(record.at)}
                </Text>
              </Flex>
              <Link to={detailHref(data.sources, record)}>
                <Text size="2">{record.summary || '요지 없음 — 눌러서 원문 보기'}</Text>
              </Link>
            </li>
          );
        })}
      </ul>
      {shown < records.length && (
        <Button type="button" intent="secondary" onClick={() => setShown(shown + pageSize)}>
          더 보기 ({number(records.length - shown)}건 남음)
        </Button>
      )}
    </Flex>
  );
}

function Records({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
}) {
  const [label, setLabel] = useState<'' | EventLabel>('');
  const [search, setSearch] = useState('');
  const phases = started(data);
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  const words = search.trim().toLowerCase();
  const pick = (phase: EventPhaseSummary) =>
    phase.records.filter(
      (record) =>
        matchesTarget(target, record.target) &&
        (!source || record.source === source) &&
        (!label || record.label === label) &&
        (!words || `${record.summary ?? ''} ${record.room ?? ''}`.toLowerCase().includes(words)),
    );
  return (
    <Flex direction="column" gap="3">
      <Flex gap="2" wrap="wrap" align="center">
        <Select.Root
          value={label || 'all'}
          onValueChange={(value) => setLabel(value === 'all' ? '' : (value as EventLabel))}
        >
          <Select.Trigger aria-label="판정">
            {labelFilters.find(({ value }) => value === label)?.label}
          </Select.Trigger>
          <Select.Content>
            {labelFilters.map(({ value, label: name }) => (
              <Select.Item key={name} value={value || 'all'}>
                {name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
        <TextField.Root
          aria-label="요지·방 이름에서 찾기"
          placeholder="요지·방 이름에서 찾기"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </Flex>
      <Tabs.Root defaultValue={phases[0]?.key}>
        <Tabs.List>
          {phases.map((phase) => (
            <Tabs.Trigger key={phase.key} value={phase.key}>
              <PhaseMark phase={phase.key} /> {number(pick(phase).length)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {phases.map((phase) => (
          <Tabs.Content key={phase.key} value={phase.key} style={{ paddingTop: 12 }}>
            {phase.recordTotal > phase.records.length && (
              <Text as="p" size="1" color="amber" mb="2">
                이 구간 기록 {number(phase.recordTotal)}건 중 앞쪽 {number(phase.records.length)}
                건만 목록에 있습니다. 숫자는 전체 기준입니다.
              </Text>
            )}
            <RecordList
              key={`${target}:${source}:${label}:${words}`}
              data={data}
              records={pick(phase)}
            />
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </Flex>
  );
}

/** The ten records at the top of the issue's main window; the full list stays folded. */
function Evidence({
  data,
  target,
  source,
  day,
  onDay,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
  day: string | null;
  onDay: (day: string | null) => void;
}) {
  const main = started(data)[0];
  const pool = day ? started(data).flatMap((phase) => phase.records) : (main?.records ?? []);
  const top = pool
    .filter(
      (record) =>
        matchesTarget(target, record.target) &&
        (!source || record.source === source) &&
        (!day || record.day === day),
    )
    .slice(0, day ? 50 : 10);
  return (
    <Flex direction="column" gap="2">
      {day && (
        <Flex gap="2" align="center">
          <Badge color="gray" variant="soft">
            {md(day)} 근거만
          </Badge>
          <Button type="button" intent="secondary" onClick={() => onDay(null)}>
            날짜 걸러내기 해제
          </Button>
        </Flex>
      )}
      {top.length ? (
        <RecordList key={`${target}:${source}`} data={data} records={top} />
      ) : (
        <Empty>이 조건에 맞는 기록이 없습니다.</Empty>
      )}
      <Disclosure title="전체 근거 목록 (판정·검색으로 좁히기)">
        <Records data={data} target={target} source={source} />
      </Disclosure>
    </Flex>
  );
}

function Content({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
}) {
  const period = data.issue.kind === 'period';
  const [day, setDay] = useState<string | null>(null);
  const navigate = useNavigate();
  const pickDay = (next: string | null) => {
    setDay(next);
    if (next) document.getElementById('issue-evidence')?.scrollIntoView({ behavior: 'smooth' });
  };
  return (
    <Flex direction="column" gap="4">
      {data.unknownTargets.length > 0 && (
        <Callout.Root color="red">
          <Callout.Text>키워드 관리에 없는 대상: {data.unknownTargets.join(', ')}</Callout.Text>
        </Callout.Root>
      )}
      {data.unknownKeywords.length > 0 && (
        <Callout.Root color="amber">
          <Callout.Text>
            대상 키워드 그룹에 없는 하위 키워드: {data.unknownKeywords.join(', ')}
          </Callout.Text>
        </Callout.Root>
      )}
      <Briefing data={data} target={target} source={source} />
      <ReportSection card title={period ? '기간 요약' : '전/중/후 비교'}>
        <Scope data={data} />
        {!period && <SlopeChart data={data} filter={source} />}
        <Disclosure title="정확한 숫자 표">
          <PhaseTable data={data} source={source} />
        </Disclosure>
        <Rules data={data} source={source} />
      </ReportSection>
      <ReportSection card title="일별 추이">
        <Daily data={data} target={target} source={source} day={day} onDay={pickDay} />
      </ReportSection>
      <ReportSection card title="어느 방에서 나왔나">
        <RoomStrip
          data={data}
          target={target}
          filter={source}
          open={(record) => navigate(detailHref(data.sources, record))}
          roomName={(record) => record.room || sourceOf(data.sources, record.source)?.name || ''}
        />
        <Disclosure title="방별 정확한 숫자">
          <Rooms data={data} source={source} />
        </Disclosure>
      </ReportSection>
      <ReportSection card title={period ? '부정 측면 · 공정성' : '불만 측면'}>
        {period ? (
          <AspectBars data={data} target={target} filter={source} />
        ) : (
          <AspectHeatmap data={data} target={target} filter={source} />
        )}
        <Disclosure title="측면별 정확한 숫자">
          <Aspects data={data} target={target} />
        </Disclosure>
      </ReportSection>
      <section id="issue-evidence">
        <ReportSection card title="근거 목록">
          <Evidence data={data} target={target} source={source} day={day} onDay={setDay} />
        </ReportSection>
      </section>
    </Flex>
  );
}

export default function Issues() {
  const [params, setParams] = useSearchParams();
  const list = useQuery({
    queryKey: ['issues'],
    queryFn: () => api<IssueListPayload>('/api/issues'),
  });
  const requested = params.get('issue');
  const issue = useMemo(
    () => list.data?.issues.find(({ id }) => id === requested) ?? list.data?.issues[0] ?? undefined,
    [list.data, requested],
  );
  const issueId = issue?.id ?? '';
  // Several targets start on every target together; one target is simply that target.
  const requestedTarget = params.get('target') ?? '';
  const target =
    issue && issue.targets.length === 1
      ? (issue.targets[0] ?? '')
      : issue?.targets.includes(requestedTarget)
        ? requestedTarget
        : '';
  const topic = params.get('topic') ?? '';
  const [chosen, setSource] = useState<IssueSourceFilter>('');
  const sources = list.data?.sources ?? [];
  const source = sources.some(({ id }) => id === chosen) ? chosen : '';
  const options = sourceOptions(sources);
  const update = (next: Record<string, string | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next))
      if (value) merged.set(key, value);
      else merged.delete(key);
    setParams(merged, { replace: true });
  };
  const read = useQuery({
    queryKey: ['issue-opinions', issueId],
    queryFn: () => api<IssueOpinionsPayload>(`/api/issues/${encodeURIComponent(issueId)}`),
    enabled: Boolean(issueId),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="이슈" description="특정 이슈를 골라 전·중·후 흐름과 근거를 봅니다." />
      {list.isPending ? (
        <Pending />
      ) : list.isError ? (
        <Failure error={list.error} retry={list.refetch} />
      ) : !list.data.issues.length ? (
        <Empty>수집 기간과 겹치는 등록 이슈가 없습니다.</Empty>
      ) : (
        <>
          <Flex
            gap="2"
            wrap="wrap"
            align="center"
            mb="2"
            display={topic && target ? 'none' : 'flex'}
          >
            <Select.Root
              value={issueId}
              onValueChange={(value) => update({ issue: value, target: undefined })}
            >
              <Select.Trigger aria-label="이슈" />
              <Select.Content>
                {list.data.issues.map(({ id, name, kind }) => (
                  <Select.Item key={id} value={id}>
                    {name} ({issueKindNames[kind]})
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            {(issue?.targets.length ?? 0) > 1 && (
              <Select.Root
                value={target || 'all'}
                onValueChange={(value) => update({ target: value === 'all' ? undefined : value })}
              >
                <Select.Trigger aria-label="대상">
                  {target || `모든 대상 (${issue?.targets.length ?? 0})`}
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">모든 대상 ({issue?.targets.length ?? 0})</Select.Item>
                  {(issue?.targets ?? []).map((name) => (
                    <Select.Item key={name} value={name}>
                      {name}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            )}
            {options.length > 1 && (
              <Select.Root
                value={source || 'all'}
                onValueChange={(value) => setSource(value === 'all' ? '' : value)}
              >
                <Select.Trigger aria-label="출처">
                  {options.find(({ value }) => value === source)?.label}
                </Select.Trigger>
                <Select.Content>
                  {options.map(({ value, label }) => (
                    <Select.Item key={label} value={value || 'all'}>
                      {label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            )}
          </Flex>
          {list.data.hidden.length > 0 && (
            <Text as="p" size="1" color="gray" mb="3">
              수집 기간과 겹치지 않아 숨긴 이슈 {number(list.data.hidden.length)}개:{' '}
              {list.data.hidden.map(({ name }) => name).join(', ')}
            </Text>
          )}
          {read.isPending ? (
            <Pending />
          ) : read.isError ? (
            <Failure error={read.error} retry={read.refetch} />
          ) : topic && target ? (
            <IssueTopic
              data={read.data}
              target={target}
              topic={topic}
              back={`/issues?${new URLSearchParams({ issue: issueId })}`}
            />
          ) : (
            <Content data={read.data} target={target} source={source} />
          )}
        </>
      )}
    </>
  );
}
