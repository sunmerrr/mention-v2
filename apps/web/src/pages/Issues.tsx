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
  type IssueSourceFilter,
  issueBriefing,
  issueTableRows,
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
import { Link, useSearchParams } from 'react-router-dom';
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
  AspectCompare,
  type Board,
  type BoardPick,
  boardBuckets,
  boardSentence,
  buildBoard,
  compareSentence,
  DayBars,
  matchesPick,
  PhaseCompare,
  SpreadGrid,
  TopicTable,
} from './issue-board';
import {
  DailyChart,
  fairnessSeries,
  LinePanel,
  Meter,
  per10kSeries,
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

/** One target's windows as exact numbers; it sits on that target's page, not on the overview. */
function PhaseTable({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: IssueSourceFilter;
}) {
  const rows = issueTableRows(data, source).filter((row) => row.target === target);
  const chosen = chosenSources(data.sources, source);
  return (
    <div className="event-table-scroll">
      <Table.Root size="1" style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>구간</Table.ColumnHeaderCell>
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
        막대를 누르면(또는 Enter) 근거 목록이 그날로 걸러집니다.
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

/** The records behind the board: the chosen window, narrowed by the picked topic and day. */
function Evidence({
  data,
  board,
  target,
  source,
  pick,
  pickLabel,
  onPick,
  day,
  onDay,
}: {
  data: IssueOpinionsPayload;
  board: Board;
  target: string;
  source: IssueSourceFilter;
  pick: BoardPick | null;
  pickLabel: string;
  onPick: (pick: BoardPick | null) => void;
  day: string | null;
  onDay: (day: string | null) => void;
}) {
  const narrowed = Boolean(pick || day);
  // Narrowed: every negative and mixed judgement that fits. Otherwise the ten at the top.
  const top = board.phase.records
    .filter(
      (record) =>
        matchesTarget(target, record.target) &&
        (!source || record.source === source) &&
        (!day || record.day === day) &&
        (pick
          ? matchesPick(pick, record) && (record.label === 'negative' || record.label === 'mixed')
          : true),
    )
    .slice(0, narrowed ? 50 : 10);
  return (
    <Flex direction="column" gap="2">
      {narrowed && (
        <Flex gap="2" align="center" wrap="wrap">
          {pick && (
            <Button type="button" intent="secondary" onClick={() => onPick(null)}>
              {pickLabel} ✕
            </Button>
          )}
          {day && (
            <Button type="button" intent="secondary" onClick={() => onDay(null)}>
              {md(day)} ✕
            </Button>
          )}
        </Flex>
      )}
      {top.length ? (
        <RecordList key={`${target}:${source}:${pick?.key}:${day}`} data={data} records={top} />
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
  const many = data.issue.targets.length > 1;
  const page = (name?: string) =>
    `/issues?${new URLSearchParams({ issue: data.issue.id, ...(name ? { target: name } : {}) })}`;
  const phases = data.phases.filter(begun);
  const latest = phases.at(-1);
  const [phaseKey, setPhaseKey] = useState<IssueWindowKey | null>(null);
  const [chosenPick, setPick] = useState<BoardPick | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const phase = phases.find(({ key }) => key === phaseKey) ?? latest;
  if (!phase || !latest) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  const boards = phases.map((item) => buildBoard(data, item, target, source));
  const board = boards.find((item) => item.phase.key === phase.key) as Board;
  const name = windowName(phase.key);
  const row = board.rows.find(
    (item) => item.target === chosenPick?.target && item.key === chosenPick.key,
  );
  const pick = row ? { target: row.target, key: row.key } : null;
  const pickLabel = row ? `${many && !target ? `${row.target} ` : ''}${row.label}` : '';
  const buckets = boardBuckets(data, phase, source);
  const picked = board.negatives.filter((record) => matchesPick(pick, record));
  const footnote = issueBriefing(data, target, source);
  const choosePhase = (key: IssueWindowKey) => {
    setPhaseKey(key);
    setPick(null);
    setDay(null);
  };
  const of = pick ? ` — ${pickLabel}` : '';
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
      {many && target && (
        <Text size="2">
          <Link to={page()}>← 모든 대상</Link>
        </Text>
      )}
      <section className="issue-summary" aria-label="요약">
        <Flex justify="between" align="baseline" gap="2" wrap="wrap">
          <Text as="p" size="3" weight="bold">
            {period ? '구간 비교' : '전 · 중 · 후 비교'}
          </Text>
          <Text size="1" color="gray">
            {target || '모든 대상'} · {sourceLabel(data.sources, source)} · 기준 {md(data.today)}
          </Text>
        </Flex>
        <p className="issue-summary-line">{compareSentence(boards)}</p>
        <PhaseCompare boards={boards} chosen={phase.key} onChoose={choosePhase} />
        {footnote.footnote && phase.key === latest.key && (
          <Text as="p" size="1" color="gray">
            {footnote.footnote}
            <Caveat notes={footnote.notes} />
          </Text>
        )}
      </section>
      {boards.length > 1 && (
        <ReportSection card title="무엇이 달라졌나 — 구간별 부정의 측면">
          <AspectCompare boards={boards} chosen={phase.key} />
        </ReportSection>
      )}
      <ReportSection card title={`왜 — 무엇에 대한 부정인가 (${name} 구간)`}>
        <p className="issue-summary-sub">{boardSentence(board, many && !target)}</p>
        <TopicTable
          board={board}
          many={many && !target}
          pick={pick}
          onPick={(next) => {
            setPick(next);
            setDay(null);
          }}
          reportHref={
            phase.key === latest.key
              ? (item) =>
                  `/issues?${new URLSearchParams({ issue: data.issue.id, target: item.target, topic: item.label })}`
              : undefined
          }
        />
        <Text as="p" size="1" color="gray">
          주제를 누르면 아래 추이·번짐·근거가 그 주제로 좁혀집니다.
        </Text>
      </ReportSection>
      <ReportSection card title={`언제 — 날짜별 부정 (${name} 구간)${of}`}>
        <DayBars buckets={buckets} records={picked} day={day} onDay={setDay} />
      </ReportSection>
      <ReportSection card title={`어디로 — 방별 번짐 (${name} 구간)${of}`}>
        <SpreadGrid data={data} buckets={buckets} records={picked} />
      </ReportSection>
      <section id="issue-evidence">
        <ReportSection card title={`뭐라고 — 근거 (${name} 구간)${of}`}>
          <Evidence
            data={data}
            board={board}
            target={target}
            source={source}
            pick={pick}
            pickLabel={pickLabel}
            onPick={setPick}
            day={day}
            onDay={setDay}
          />
        </ReportSection>
      </section>
      <ReportSection card title="더 보기">
        <Scope data={data} />
        {!period && (
          <Disclosure title="대상별 전/중/후 비교">
            <SlopeChart
              data={data}
              filter={source}
              only={target || undefined}
              href={many && !target ? page : undefined}
            />
          </Disclosure>
        )}
        <Disclosure title="전체 기간 일별 추이 (긍정·부정)">
          <Daily data={data} target={target} source={source} day={day} onDay={setDay} />
        </Disclosure>
        {target && (
          <Disclosure title="구간별 정확한 숫자">
            <PhaseTable data={data} target={target} source={source} />
          </Disclosure>
        )}
        <Disclosure title="방별 정확한 숫자">
          <Rooms data={data} source={source} />
        </Disclosure>
        <Disclosure title="측면별 정확한 숫자">
          <Aspects data={data} target={target} />
        </Disclosure>
        <Rules data={data} source={source} />
      </ReportSection>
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
            <Content key={issueId} data={read.data} target={target} source={source} />
          )}
        </>
      )}
    </>
  );
}
