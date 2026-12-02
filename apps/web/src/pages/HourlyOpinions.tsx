import type {
  HourlyCount,
  HourlyOpinionsPayload,
  HourlySource,
} from '@app/shared/monitoring/contracts/hourly';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Empty, Failure, Pending } from '../components/ui';
import {
  Flex,
  type HourlyDatum,
  HourlyPlot,
  PageHeader,
  ReportSection,
  Select,
  Table,
  Text,
} from '../design-system';
import { api } from '../queries';

const refreshMs = 60_000;
const sources: { value: '' | HourlySource; label: string }[] = [
  { value: '', label: '전체 출처' },
  { value: 'kakao', label: '카톡' },
  { value: 'pokergosu', label: '포커고수' },
];
type Tally = Omit<HourlyDatum, 'hour' | 'label'>;
const emptyTally = (): Tally => ({ negative: 0, positive: 0, other: 0, unreviewed: 0, total: 0 });
function add(tally: Tally, { label, count }: HourlyCount) {
  if (label === 'positive' || label === 'negative' || label === 'unreviewed') tally[label] += count;
  else tally.other += count;
  tally.total += count;
}
/** Every hour of the window in order, `YYYY-MM-DDTHH` in Korean time. */
function windowHours(from: string, through: string) {
  const hours: string[] = [];
  for (
    let time = Date.parse(`${from}:00:00Z`);
    time <= Date.parse(`${through}:00:00Z`);
    time += 3_600_000
  )
    hours.push(new Date(time).toISOString().slice(0, 13));
  return hours;
}
const hourLabel = (hour: string) =>
  `${Number(hour.slice(5, 7))}월 ${Number(hour.slice(8, 10))}일 ${hour.slice(11, 13)}시`;
const readTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const number = (value: number) => value.toLocaleString('ko-KR');
const count = (value: number) => `${number(value)}건`;

function Summary({ label, current, previous }: { label: string; current: Tally; previous: Tally }) {
  const items = [
    { key: 'positive', name: '긍정' },
    { key: 'negative', name: '부정' },
    { key: 'other', name: '중립·혼합' },
    { key: 'unreviewed', name: '미분류' },
  ] as const;
  return (
    <ReportSection card title={label} description="바로 앞 24시간과 비교">
      <Flex gap="5" wrap="wrap">
        {items.map(({ key, name }) => {
          const change = current[key] - previous[key];
          return (
            <Flex key={key} direction="column" gap="1">
              <Text size="2" color="gray">
                {name}
              </Text>
              <Text size="6" weight="bold">
                {count(current[key])}
              </Text>
              <Text size="1" color={change > 0 && key === 'negative' ? 'red' : 'gray'}>
                {change === 0
                  ? '변화 없음'
                  : `${change > 0 ? '+' : ''}${change.toLocaleString('ko-KR')}`}
              </Text>
            </Flex>
          );
        })}
      </Flex>
    </ReportSection>
  );
}

function Content({ data }: { data: HourlyOpinionsPayload }) {
  const [target, setTarget] = useState('');
  const [source, setSource] = useState<'' | HourlySource>('');
  const targets = [...new Set(data.counts.map((row) => row.target))].sort((a, b) =>
    a.localeCompare(b, 'ko'),
  );
  const scoped = data.counts.filter(
    (row) => (!source || row.source === source) && (!target || row.target === target),
  );
  const hours = windowHours(data.from, data.through);
  const byHour = new Map(hours.map((hour) => [hour, emptyTally()]));
  for (const row of scoped) {
    const tally = byHour.get(row.hour);
    if (tally) add(tally, row);
  }
  const chart: HourlyDatum[] = hours.map((hour) => ({
    hour,
    label: hourLabel(hour),
    ...(byHour.get(hour) ?? emptyTally()),
  }));
  const sum = (slice: HourlyDatum[]) =>
    slice.reduce((total, { negative, positive, other, unreviewed }) => {
      total.negative += negative;
      total.positive += positive;
      total.other += other;
      total.unreviewed += unreviewed;
      total.total += negative + positive + other + unreviewed;
      return total;
    }, emptyTally());
  const recent = sum(chart.slice(-24)),
    previous = sum(chart.slice(-48, -24));
  const keywordRows = targets
    .map((name) => {
      const week = emptyTally(),
        day = emptyTally();
      const last24 = new Set(hours.slice(-24));
      for (const row of data.counts)
        if (row.target === name && (!source || row.source === source)) {
          add(week, row);
          if (last24.has(row.hour)) add(day, row);
        }
      return { name, week, day };
    })
    .filter(({ week }) => week.total > 0)
    .sort((a, b) => b.week.total - a.week.total);
  return (
    <Flex direction="column" gap="4">
      <Flex gap="2" wrap="wrap">
        <Select.Root
          value={target || 'all'}
          onValueChange={(value) => setTarget(value === 'all' ? '' : value)}
        >
          <Select.Trigger aria-label="키워드">{target || '전체 키워드'}</Select.Trigger>
          <Select.Content>
            <Select.Item value="all">전체 키워드</Select.Item>
            {targets.map((name) => (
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
            {sources.find(({ value }) => value === source)?.label}
          </Select.Trigger>
          <Select.Content>
            {sources.map(({ value, label }) => (
              <Select.Item key={label} value={value || 'all'}>
                {label}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </Flex>
      <Summary label="최근 24시간" current={recent} previous={previous} />
      <ReportSection
        card
        title="시간별 여론"
        description="막대 위에 마우스를 올리면 그 시간의 건수가 보입니다. 판단 제외는 빠집니다."
      >
        {sum(chart).total ? (
          <HourlyPlot label="최근 7일 시간별 여론" data={chart} />
        ) : (
          <Empty>최근 7일에 해당하는 기록이 없습니다.</Empty>
        )}
      </ReportSection>
      <ReportSection
        card
        title="키워드별 합계"
        description="단위: 건 · 최근 7일, 마지막 열만 최근 24시간"
      >
        {keywordRows.length ? (
          <Table.Root style={{ whiteSpace: 'nowrap' }}>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>키워드</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>전체</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>긍정</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>부정</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>중립·혼합</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>미분류</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>24시간 부정</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {keywordRows.map(({ name, week, day }) => (
                <Table.Row key={name}>
                  <Table.RowHeaderCell>{name}</Table.RowHeaderCell>
                  <Table.Cell>{number(week.total)}</Table.Cell>
                  <Table.Cell>{number(week.positive)}</Table.Cell>
                  <Table.Cell>{number(week.negative)}</Table.Cell>
                  <Table.Cell>{number(week.other)}</Table.Cell>
                  <Table.Cell>{number(week.unreviewed)}</Table.Cell>
                  <Table.Cell>{number(day.negative)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        ) : (
          <Empty>최근 7일에 해당하는 기록이 없습니다.</Empty>
        )}
      </ReportSection>
    </Flex>
  );
}

export default function HourlyOpinions() {
  const query = useQuery({
    queryKey: ['hourly-opinions'],
    queryFn: () => api<HourlyOpinionsPayload>('/api/hourly'),
    refetchInterval: refreshMs,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        title="실시간 여론"
        description={`최근 7일 · 1시간 단위 · 1분마다 갱신${
          query.data ? ` · ${readTime.format(query.data.readAt)} 기준` : ''
        }`}
      />
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <Failure error={query.error} retry={query.refetch} />
      ) : (
        <Content data={query.data} />
      )}
    </>
  );
}
