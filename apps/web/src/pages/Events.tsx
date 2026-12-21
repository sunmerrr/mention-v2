import {
  type EventDay,
  type EventLabel,
  type EventListPayload,
  type EventOpinionsPayload,
  type EventPhaseKey,
  type EventPhaseSummary,
  type EventRecord,
  type EventTally,
  eventLabels,
  eventPhaseNames,
} from '@app/shared/monitoring/contracts/events';
import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import {
  type OpinionAspect,
  opinionAspectNames,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Failure, labels, Pending, Sentiment, time } from '../components/ui';
import {
  Badge,
  Button,
  Callout,
  type ChartBand,
  Disclosure,
  Flex,
  type HourlyDatum,
  HourlyPlot,
  PageHeader,
  ReportSection,
  Select,
  Table,
  Tabs,
  Text,
} from '../design-system';
import { relatedHref } from '../navigation';
import { api } from '../queries';

type SourceFilter = '' | HourlySource;
const sourceOptions: { value: SourceFilter; label: string }[] = [
  { value: '', label: '두 출처 합산' },
  { value: 'kakao', label: '카톡만' },
  { value: 'pokergosu', label: '포커고수만' },
];
const sourceNames: Record<HourlySource, string> = { kakao: '카톡', pokergosu: '포커고수' };
const statusNames = { past: '끝남', ongoing: '진행 중', upcoming: '시작 전', none: '구간 없음' };
const bandFills: Record<EventPhaseKey, string> = {
  before: 'var(--event-band-before)',
  during: 'var(--event-band-during)',
  after: 'var(--event-band-after)',
};
const pageSize = 15;

const number = (value: number) => value.toLocaleString('ko-KR');
const decimal = (value: number) =>
  value.toLocaleString('ko-KR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const md = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const range = (from: string | null, to: string | null) =>
  `${from ? md(from) : '처음'} ~ ${to ? md(to) : '열림'}`;

function detailHref({ source, id }: EventRecord) {
  return relatedHref(
    source === 'kakao'
      ? `/conversations/${encodeURIComponent(id)}`
      : `/posts/${encodeURIComponent(id)}`,
    '/events',
  );
}
const tallyOf = (phase: EventPhaseSummary, target: string, source: SourceFilter) => {
  const own = phase.targets.find(({ name }) => name === target);
  return own ? own[source || 'all'] : undefined;
};
const humanTotal = (tally: EventTally) =>
  eventLabels.reduce((sum, label) => sum + tally.human[label], 0);

/** Where the occurrence stands today: the running one, else the next, else the latest. */
function defaultOccurrence(list: EventListPayload, seriesId: string) {
  const series = list.series.find(({ id }) => id === seriesId);
  const items = series?.occurrences ?? [];
  return (
    items.find(({ start, end }) => start <= list.today && list.today <= end) ??
    items.find(({ start }) => start > list.today) ??
    items.at(-1)
  )?.id;
}

function Coverage({
  phase,
  source,
  days,
}: {
  phase: EventPhaseSummary;
  source: HourlySource;
  days: EventDay[];
}) {
  const own = phase.sources[source];
  const window = own.window;
  if (!window || window.status === 'upcoming') return null;
  // A collected day with nothing at all means the collection was down, not a quiet day.
  const silent = days.filter(
    (day) => day.phase === phase.key && (source === 'kakao' ? day.messages : day.forumPosts) === 0,
  );
  return (
    <Text as="p" size="1" color="gray">
      {sourceNames[source]} 실제 수집 {number(own.collectedDays)}일 / 구간 {number(window.days)}일
      {window.missingDays > 0 && (
        <Text color="amber">
          {' '}
          · 수집 시작({md(own.collectedFrom)}) 전 {number(window.missingDays)}일은 데이터 없음
        </Text>
      )}
      {own.uncounted > 0 && ` · 수집 시작 전 날짜의 기록 ${number(own.uncounted)}건은 세지 않음`}
      {silent.length > 0 && (
        <Text color="amber">
          {' '}
          · {source === 'kakao' ? '메시지' : '글'} 0건인 날(수집 끊김 추정):{' '}
          {silent.map(({ day }) => md(day)).join(', ')}
        </Text>
      )}
    </Text>
  );
}

function PhaseCard({
  phase,
  target,
  source,
  days,
}: {
  phase: EventPhaseSummary;
  target: string;
  source: SourceFilter;
  days: EventDay[];
}) {
  const tally = tallyOf(phase, target, source);
  const own = phase.targets.find(({ name }) => name === target);
  const stance = (label: EventLabel) => tally?.counts[label] ?? 0;
  const started = phase.status === 'past' || phase.status === 'ongoing';
  return (
    <section
      className="event-phase"
      data-phase={phase.key}
      aria-label={`${eventPhaseNames[phase.key]} 구간`}
    >
      <Flex justify="between" align="center" gap="2" wrap="wrap">
        <Text size="4" weight="bold">
          {eventPhaseNames[phase.key]}
        </Text>
        <Badge color={phase.status === 'ongoing' ? 'jade' : 'gray'} variant="soft">
          {statusNames[phase.status]}
        </Badge>
      </Flex>
      <Text as="p" size="1" color="gray">
        {phase.rule ? range(phase.rule.from, phase.rule.to) : '앞뒤 회차가 붙어 있어 구간 없음'}
        {started && phase.to && phase.rule?.to !== phase.to && ` (오늘 ${md(phase.to)}까지 집계)`}
      </Text>
      {!started || !tally ? (
        <Text as="p" size="2" color="gray" mt="3">
          {phase.status === 'upcoming' && phase.rule?.from
            ? `${md(phase.rule.from)}부터 집계합니다.`
            : '집계할 날이 없습니다.'}
        </Text>
      ) : (
        <>
          <Flex align="baseline" gap="2" mt="3">
            <Text size="7" weight="bold">
              {number(tally.opinions)}
            </Text>
            <Text size="2" color="gray">
              건 (판단 제외 뺌)
            </Text>
          </Flex>
          <ul className="event-stances">
            {(['negative', 'positive', 'mixed', 'neutral'] as const).map((label) => (
              <li key={label} data-tone={label}>
                <span>{labels[label]}</span>
                <strong>{number(stance(label))}</strong>
                <span className="event-share">
                  {tally.opinions ? percent(stance(label) / tally.opinions) : '-'}
                </span>
              </li>
            ))}
          </ul>
          <Text as="p" size="1" color="gray">
            판단 보류 {number(stance('uncertain'))} · 미분류 {number(stance('unreviewed'))}
            {tally.stale ? `(재판정 대기 ${number(tally.stale)} 포함)` : ''} · 판단 제외{' '}
            {number(stance('excluded'))}
          </Text>
          <Text as="p" size="2" mt="2">
            판정 완료율{' '}
            <strong>{tally.completion === null ? '-' : percent(tally.completion)}</strong>
            <Text size="1" color="gray">
              {' '}
              (전체 {number(tally.total)}건 중 사람 판정 {number(humanTotal(tally))}건)
            </Text>
          </Text>
          {own && (
            <Text as="p" size="1" color="gray" mt="1">
              하루 평균{' '}
              {source !== 'pokergosu' &&
                `카톡 ${own.perDay.kakao === null ? '-' : decimal(own.perDay.kakao)}건`}
              {!source && ' · '}
              {source !== 'kakao' &&
                `포커고수 ${own.perDay.pokergosu === null ? '-' : decimal(own.perDay.pokergosu)}건`}
              {source !== 'pokergosu' &&
                ` · 카톡 메시지 1만 건당 ${own.per10kMessages === null ? '-' : decimal(own.per10kMessages)}건 (메시지 ${number(phase.messages)}건)`}
            </Text>
          )}
          <div className="event-coverage">
            {source !== 'pokergosu' && <Coverage phase={phase} source="kakao" days={days} />}
            {source !== 'kakao' && <Coverage phase={phase} source="pokergosu" days={days} />}
            {phase.gaps.length > 0 && source !== 'pokergosu' && (
              <Text as="p" size="1" color="amber">
                카톡 연결 재시작 {number(phase.gaps.length)}회 (
                {phase.gaps.map(({ at }) => time(at)).join(', ')}) — 그 무렵 메시지가 빠졌을 수 있음
              </Text>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Daily({
  data,
  target,
  source,
}: {
  data: EventOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  if (!data.days.length) return <Empty>아직 집계할 날이 없습니다.</Empty>;
  const kakaoFrom = data.phases[0]?.sources.kakao.collectedFrom ?? '';
  const forumFrom = data.phases[0]?.sources.pokergosu.collectedFrom ?? '';
  const rows: HourlyDatum[] = data.days.map((day) => {
    const datum: HourlyDatum = {
      hour: day.day,
      label: `${md(day.day)}${day.phase ? ` · ${eventPhaseNames[day.phase]}` : ''}`,
      negative: 0,
      positive: 0,
      other: 0,
      unreviewed: 0,
      total: 0,
    };
    for (const count of day.counts) {
      if (count.target !== target || (source && count.source !== source)) continue;
      if (count.label === 'excluded') continue;
      if (count.label === 'negative' || count.label === 'positive' || count.label === 'unreviewed')
        datum[count.label] += count.count;
      else datum.other += count.count;
      datum.total += count.count;
    }
    const missing = [
      source !== 'pokergosu' && day.messages === null && '카톡',
      source !== 'kakao' && day.forumPosts === null && '포커고수',
    ].filter(Boolean);
    if (missing.length) datum.note = `${missing.join('·')} 수집 전 — 데이터 없음`;
    return datum;
  });
  const bands: ChartBand[] = data.phases.flatMap((phase) =>
    phase.from && phase.to && phase.status !== 'upcoming'
      ? [
          {
            from: phase.from,
            to: phase.to,
            label: eventPhaseNames[phase.key],
            fill: bandFills[phase.key],
          },
        ]
      : [],
  );
  const first = data.days[0]?.day ?? '';
  const missingUntil = [
    source !== 'pokergosu' ? kakaoFrom : '',
    source !== 'kakao' ? forumFrom : '',
  ]
    .filter((day) => day > first)
    .sort()
    .at(-1);
  if (missingUntil) {
    const last = data.days.filter(({ day }) => day < missingUntil).at(-1)?.day;
    if (last) bands.push({ from: first, to: last, label: '', fill: 'var(--event-band-missing)' });
  }
  return (
    <>
      <HourlyPlot label="일별 여론" data={rows} daily bands={bands} />
      <Flex gap="3" wrap="wrap" mt="2" className="event-legend">
        {data.phases
          .filter((phase) => phase.from && phase.status !== 'upcoming')
          .map((phase) => (
            <Text key={phase.key} size="1" color="gray" data-phase={phase.key}>
              {eventPhaseNames[phase.key]} {range(phase.from, phase.to)}
            </Text>
          ))}
        {missingUntil && (
          <Text size="1" color="gray" data-phase="missing">
            회색: 수집 전(데이터 없음, 0 아님)
          </Text>
        )}
      </Flex>
    </>
  );
}

function Rooms({ data, source }: { data: EventOpinionsPayload; source: SourceFilter }) {
  const phases = data.phases.filter(
    (phase) => phase.status === 'past' || phase.status === 'ongoing',
  );
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  return (
    <Tabs.Root defaultValue={phases[0]?.key}>
      <Tabs.List>
        {phases.map((phase) => (
          <Tabs.Trigger key={phase.key} value={phase.key}>
            {eventPhaseNames[phase.key]}{' '}
            {number(phase.rooms.filter((room) => !source || room.source === source).length)}곳
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {phases.map((phase) => {
        const rooms = phase.rooms.filter((room) => !source || room.source === source);
        return (
          <Tabs.Content key={phase.key} value={phase.key} style={{ paddingTop: 12 }}>
            {rooms.length ? (
              <div className="event-table-scroll">
                <Table.Root style={{ whiteSpace: 'nowrap' }}>
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell>순서</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>방·게시판</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>첫 등장</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>대화·글</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>부정</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>긍정</Table.ColumnHeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {rooms.map((room, index) => (
                      <Table.Row key={`${room.source}:${room.roomId ?? room.room}`}>
                        <Table.Cell>{index + 1}</Table.Cell>
                        <Table.RowHeaderCell>
                          {room.room}
                          {room.source === 'pokergosu' ? '' : ' (카톡)'}
                        </Table.RowHeaderCell>
                        <Table.Cell>{time(room.firstAt)}</Table.Cell>
                        <Table.Cell>{number(room.total)}</Table.Cell>
                        <Table.Cell>{number(room.negative)}</Table.Cell>
                        <Table.Cell>{number(room.positive)}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table.Root>
              </div>
            ) : (
              <Empty>이 구간에 의견이 나온 방이 없습니다.</Empty>
            )}
          </Tabs.Content>
        );
      })}
    </Tabs.Root>
  );
}

function Aspects({ data, target }: { data: EventOpinionsPayload; target: string }) {
  const phases = data.phases.filter(
    (phase) => phase.status === 'past' || phase.status === 'ongoing',
  );
  const names = new Map<string, string>();
  for (const phase of phases)
    for (const { aspect } of phase.targets.find(({ name }) => name === target)?.aspects ?? [])
      names.set(
        aspect ?? '',
        aspect && aspect in opinionAspectNames
          ? opinionAspectNames[aspect as OpinionAspect]
          : '주제 미지정',
      );
  if (!names.size) return <Empty>부정·혼합 의견이 없습니다.</Empty>;
  const cell = (phase: EventPhaseSummary, aspect: string) => {
    const own = phase.targets
      .find(({ name }) => name === target)
      ?.aspects.find((row) => (row.aspect ?? '') === aspect);
    return own ? `${number(own.negative)}${own.mixed ? ` (+혼합 ${number(own.mixed)})` : ''}` : '0';
  };
  const order = [...names.keys()].sort((a, b) => {
    const sum = (aspect: string) =>
      phases.reduce(
        (total, phase) =>
          total +
          (phase.targets
            .find(({ name }) => name === target)
            ?.aspects.find((row) => (row.aspect ?? '') === aspect)?.negative ?? 0),
        0,
      );
    return sum(b) - sum(a);
  });
  return (
    <div className="event-table-scroll">
      <Table.Root style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>주제</Table.ColumnHeaderCell>
            {phases.map((phase) => (
              <Table.ColumnHeaderCell key={phase.key}>
                {eventPhaseNames[phase.key]} 부정
              </Table.ColumnHeaderCell>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {order.map((aspect) => (
            <Table.Row key={aspect}>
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

function RecordList({ records }: { records: EventRecord[] }) {
  const [shown, setShown] = useState(pageSize);
  if (!records.length) return <Empty>이 조건에 맞는 기록이 없습니다.</Empty>;
  return (
    <Flex direction="column" gap="3">
      <ul className="event-records">
        {records.slice(0, shown).map((record) => (
          <li key={`${record.source}:${record.id}:${record.target}`}>
            <Flex gap="2" align="center" wrap="wrap">
              <Sentiment label={record.label} />
              <Badge color="indigo" variant="soft">
                {record.target}
              </Badge>
              {record.origin && (
                <Badge color={record.origin === 'human' ? 'jade' : 'gray'} variant="outline">
                  {record.origin === 'human' ? '사람 판정' : 'AI 판정'}
                </Badge>
              )}
              {record.aspect && record.aspect in opinionAspectNames && (
                <Badge color="gray" variant="soft">
                  {opinionAspectNames[record.aspect as OpinionAspect]}
                </Badge>
              )}
              <Text size="1" color="gray">
                {sourceNames[record.source]}
                {record.source === 'kakao' && record.room ? ` · ${record.room}` : ''} ·{' '}
                {time(record.at)}
              </Text>
            </Flex>
            <Link to={detailHref(record)}>
              <Text size="2">{record.summary || '요지 없음 — 눌러서 원문 보기'}</Text>
            </Link>
          </li>
        ))}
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
  data: EventOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  const phases = data.phases.filter(
    (phase) => phase.status === 'past' || phase.status === 'ongoing',
  );
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  const pick = (phase: EventPhaseSummary) =>
    phase.records.filter(
      (record) => record.target === target && (!source || record.source === source),
    );
  return (
    <Tabs.Root defaultValue={phases[0]?.key}>
      <Tabs.List>
        {phases.map((phase) => (
          <Tabs.Trigger key={phase.key} value={phase.key}>
            {eventPhaseNames[phase.key]} {number(pick(phase).length)}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {phases.map((phase) => (
        <Tabs.Content key={phase.key} value={phase.key} style={{ paddingTop: 12 }}>
          {phase.recordTotal > phase.records.length && (
            <Text as="p" size="1" color="amber" mb="2">
              이 구간 기록 {number(phase.recordTotal)}건 중 부정·혼합·긍정 우선{' '}
              {number(phase.records.length)}건만 목록에 있습니다. 위 숫자는 전체 기준입니다.
            </Text>
          )}
          <RecordList key={`${target}:${source}`} records={pick(phase)} />
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}

function Content({
  data,
  target,
  source,
}: {
  data: EventOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  return (
    <Flex direction="column" gap="4">
      {data.unknownTargets.length > 0 && (
        <Callout.Root color="red">
          <Callout.Text>
            키워드 관리에 없는 대상이라 셀 수 없습니다: {data.unknownTargets.join(', ')}
          </Callout.Text>
        </Callout.Root>
      )}
      <ReportSection
        card
        title={`${target} · 전/중/후 비교`}
        description={`${data.occurrence.name} ${md(data.occurrence.start)}~${md(data.occurrence.end)}${data.occurrence.venue ? ` · ${data.occurrence.venue}` : ''} · 기준 ${data.today} · ${sourceOptions.find(({ value }) => value === source)?.label}`}
      >
        <div className="event-phases">
          {data.phases.map((phase) => (
            <PhaseCard
              key={phase.key}
              phase={phase}
              target={target}
              source={source}
              days={data.days}
            />
          ))}
        </div>
        <Disclosure title="집계 기준">
          <ul className="event-rules">
            {data.rules.map((rule) => (
              <li key={rule}>
                <Text size="1" color="gray">
                  {rule}
                </Text>
              </li>
            ))}
            <li>
              <Text size="1" color="gray">
                정의 출처:{' '}
                {data.stored === 'saved'
                  ? `저장된 정의 (revision ${data.revision})`
                  : '코드 기본값 (아직 저장한 정의 없음)'}
              </Text>
            </li>
          </ul>
        </Disclosure>
      </ReportSection>
      <ReportSection
        card
        title="일별 추이"
        description="배경색은 구간, 회색은 수집 전(데이터 없음)입니다. 판단 제외는 빠집니다."
      >
        <Daily data={data} target={target} source={source} />
      </ReportSection>
      <ReportSection
        card
        title="방별 퍼짐"
        description={`${data.series.targets.join('·')} 의견이 처음 나온 순서입니다. 한 대화에 대상이 둘이어도 한 번만 셉니다.`}
      >
        <Rooms data={data} source={source} />
      </ReportSection>
      <ReportSection card title="주제별 부정" description={`${target} · 두 출처 합산 · 단위: 건`}>
        <Aspects data={data} target={target} />
      </ReportSection>
      <ReportSection
        card
        title="근거 기록"
        description="부정·혼합·긍정이 먼저, 그다음 최신 순입니다. 누르면 대화·글 상세로 갑니다."
      >
        <Records data={data} target={target} source={source} />
      </ReportSection>
    </Flex>
  );
}

export default function Events() {
  const [params, setParams] = useSearchParams();
  const list = useQuery({
    queryKey: ['events'],
    queryFn: () => api<EventListPayload>('/api/events'),
  });
  const seriesId = params.get('series') || list.data?.series[0]?.id || '';
  const occurrenceId =
    params.get('occurrence') || (list.data ? defaultOccurrence(list.data, seriesId) : '') || '';
  const series = list.data?.series.find(({ id }) => id === seriesId);
  const target = params.get('target') || series?.targets[0] || '';
  const [source, setSource] = useState<SourceFilter>('');
  const update = (next: Record<string, string | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next))
      if (value) merged.set(key, value);
      else merged.delete(key);
    setParams(merged, { replace: true });
  };
  const read = useQuery({
    queryKey: ['event-opinions', seriesId, occurrenceId],
    queryFn: () =>
      api<EventOpinionsPayload>(
        `/api/events/${encodeURIComponent(seriesId)}/${encodeURIComponent(occurrenceId)}`,
      ),
    enabled: Boolean(seriesId && occurrenceId),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title="이벤트"
        description="대회 같은 이벤트 전·중·후의 여론을 같은 기준으로 비교합니다."
      />
      {list.isPending ? (
        <Pending />
      ) : list.isError ? (
        <Failure error={list.error} retry={list.refetch} />
      ) : !list.data.series.length ? (
        <Empty>정의된 이벤트가 없습니다.</Empty>
      ) : (
        <>
          <Flex gap="2" wrap="wrap" align="center" mb="4">
            <Select.Root
              value={seriesId}
              onValueChange={(value) =>
                update({ series: value, occurrence: undefined, target: undefined })
              }
            >
              <Select.Trigger aria-label="이벤트 시리즈" />
              <Select.Content>
                {list.data.series.map(({ id, name }) => (
                  <Select.Item key={id} value={id}>
                    {name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <Select.Root
              value={occurrenceId}
              onValueChange={(value) => update({ occurrence: value })}
            >
              <Select.Trigger aria-label="회차" />
              <Select.Content>
                {[...(series?.occurrences ?? [])].reverse().map(({ id, name, start, end }) => (
                  <Select.Item key={id} value={id}>
                    {name} ({start.slice(0, 4)} {md(start)}~{md(end)})
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <Select.Root value={target} onValueChange={(value) => update({ target: value })}>
              <Select.Trigger aria-label="대상" />
              <Select.Content>
                {(series?.targets ?? []).map((name) => (
                  <Select.Item key={name} value={name}>
                    {name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            <Select.Root
              value={source || 'all'}
              onValueChange={(value) => setSource(value === 'all' ? '' : (value as HourlySource))}
            >
              <Select.Trigger aria-label="출처">
                {sourceOptions.find(({ value }) => value === source)?.label}
              </Select.Trigger>
              <Select.Content>
                {sourceOptions.map(({ value, label }) => (
                  <Select.Item key={label} value={value || 'all'}>
                    {label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </Flex>
          {read.isPending ? (
            <Pending />
          ) : read.isError ? (
            <Failure error={read.error} retry={read.refetch} />
          ) : (
            <Content data={read.data} target={target} source={source} />
          )}
        </>
      )}
    </>
  );
}
