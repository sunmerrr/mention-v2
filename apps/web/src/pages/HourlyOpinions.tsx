import type {
  HourlyCount,
  HourlyOpinionsPayload,
  HourlySource,
} from '@app/shared/monitoring/contracts/hourly';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, Failure, Pending } from '../components/ui';
import {
  Badge,
  Checkbox,
  Flex,
  type HourlyDatum,
  HourlyPlot,
  PageHeader,
  ReportSection,
  Select,
  Text,
} from '../design-system';
import { relatedHref, useMenuOrigin } from '../navigation';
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

const tones = [
  { key: 'positive', name: '긍정', tone: 'positive' },
  { key: 'negative', name: '부정', tone: 'negative' },
  { key: 'other', name: '중립·혼합', tone: 'neutral' },
  { key: 'unreviewed', name: '미분류', tone: 'unreviewed' },
] as const;
type ToneKey = (typeof tones)[number]['key'];

type Scope = { target: string; source: '' | HourlySource };
/** The classified records behind a count; evidence pages work in whole Korean days. */
function evidenceHref(
  origin: string,
  scope: Scope,
  label: 'positive' | 'negative',
  [from, through]: [string, string],
) {
  return relatedHref(
    `/evidence?${new URLSearchParams({
      target: scope.target,
      label,
      from,
      through,
      ...(scope.source ? { source: scope.source } : {}),
    })}`,
    origin,
  );
}
const isStance = (key: ToneKey): key is 'positive' | 'negative' =>
  key === 'positive' || key === 'negative';

/** Rising negatives and falling positives are the moves worth noticing. */
function changeTone(key: ToneKey, change: number) {
  if (!change || key === 'other' || key === 'unreviewed') return undefined;
  return (key === 'negative') === change > 0 ? 'worse' : 'better';
}

function Summary({
  current,
  previous,
  scope,
  days,
}: {
  current: Tally;
  previous: Tally;
  scope: Scope;
  days: [string, string];
}) {
  const origin = useMenuOrigin();
  const share = current.total ? Math.round((current.negative / current.total) * 100) : 0;
  return (
    <ReportSection
      card
      title="최근 24시간"
      description={`${count(current.total)} · 부정 ${share}% · 앞 24시간 ${count(previous.total)}`}
    >
      <ul className="live-summary">
        {tones.map(({ key, name, tone }) => {
          const change = current[key] - previous[key];
          return (
            <li key={key} data-tone={tone}>
              <Text size="2" color="gray" className="live-tone">
                <span className="live-dot" aria-hidden="true" />
                {name}
              </Text>
              <Text size="7" weight="bold" className="live-value">
                {number(current[key])}
                <Text size="3" weight="regular" color="gray">
                  건
                </Text>
              </Text>
              <Text size="1" className="live-change" data-direction={changeTone(key, change)}>
                {change === 0
                  ? '앞 24시간과 같음'
                  : `앞 24시간보다 ${change > 0 ? '▲' : '▼'} ${number(Math.abs(change))}`}
              </Text>
              {isStance(key) && current[key] > 0 && (
                <Link className="live-evidence" to={evidenceHref(origin, scope, key, days)}>
                  근거 보기 →
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </ReportSection>
  );
}

function Legend({ stancesOnly }: { stancesOnly: boolean }) {
  return (
    <ul className="live-legend" aria-label="막대 색 범례">
      {tones
        .filter(({ key }) => !stancesOnly || key === 'positive' || key === 'negative')
        .map(({ key, name, tone }) => (
          <li key={key} data-tone={tone}>
            <span className="live-dot" aria-hidden="true" />
            {name}
          </li>
        ))}
    </ul>
  );
}

function KeywordBar({ tally }: { tally: Tally }) {
  return (
    <span className="live-bar" aria-hidden="true">
      {tones.map(({ key, tone }) =>
        tally[key] ? <span key={key} data-tone={tone} style={{ flexGrow: tally[key] }} /> : null,
      )}
    </span>
  );
}

function Content({ data }: { data: HourlyOpinionsPayload }) {
  const [target, setTarget] = useState('');
  const [source, setSource] = useState<'' | HourlySource>('');
  const [stancesOnly, setStancesOnly] = useState(false);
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
  const plotted = stancesOnly
    ? chart.map((row) => ({
        ...row,
        other: 0,
        unreviewed: 0,
        total: row.positive + row.negative,
      }))
    : chart;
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
  const origin = useMenuOrigin();
  const day = (hour: string | undefined) => (hour ?? '').slice(0, 10);
  const weekDays: [string, string] = [day(hours[0]), day(hours.at(-1))];
  const recentDays: [string, string] = [day(hours.at(-24) ?? hours[0]), day(hours.at(-1))];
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
      <Flex gap="3" wrap="wrap" align="center">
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
        <fieldset className="live-segment" aria-label="출처">
          {sources.map(({ value, label }) => (
            <button
              key={label}
              type="button"
              aria-pressed={source === value}
              onClick={() => setSource(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </Flex>
      <Summary current={recent} previous={previous} scope={{ target, source }} days={recentDays} />
      <ReportSection
        card
        title="시간별 여론"
        description="최근 7일 · 막대에 마우스를 올리면 그 시간의 건수가 보입니다 · 판단 제외는 빠집니다"
      >
        <Flex justify="between" align="center" gap="3" wrap="wrap" mb="2">
          <Legend stancesOnly={stancesOnly} />
          <Text as="label" size="2" className="live-toggle">
            <Checkbox
              checked={stancesOnly}
              onCheckedChange={(checked) => setStancesOnly(checked === true)}
            />
            긍정·부정만 보기
          </Text>
        </Flex>
        {sum(plotted).total ? (
          <HourlyPlot label="최근 7일 시간별 여론" data={plotted} />
        ) : (
          <Empty>
            {stancesOnly
              ? '최근 7일에 긍정·부정으로 분류된 기록이 없습니다.'
              : '최근 7일에 해당하는 기록이 없습니다.'}
          </Empty>
        )}
      </ReportSection>
      <ReportSection card title="키워드별 여론" description="최근 7일 · 많이 언급된 순">
        {keywordRows.length ? (
          <ul className="live-keywords">
            {keywordRows.map(({ name, week, day }) => (
              <li key={name}>
                <div className="live-keyword-head">
                  <Text size="3" weight="bold">
                    {name}
                  </Text>
                  <Text size="2" color="gray">
                    {count(week.total)}
                  </Text>
                </div>
                <KeywordBar tally={week} />
                <div className="live-keyword-counts">
                  {tones.map(({ key, name: label, tone }) => {
                    const inner = (
                      <>
                        <span className="live-dot" aria-hidden="true" />
                        {label} <strong>{number(week[key])}</strong>
                      </>
                    );
                    return isStance(key) && week[key] > 0 ? (
                      <Link
                        key={key}
                        to={evidenceHref(origin, { target: name, source }, key, weekDays)}
                        data-tone={tone}
                        className="live-tone live-count-link"
                        title={`${name} ${label} 근거 보기`}
                      >
                        {inner}
                      </Link>
                    ) : (
                      <Text key={key} size="2" data-tone={tone} className="live-tone">
                        {inner}
                      </Text>
                    );
                  })}
                  {day.negative > 0 && (
                    <Badge color="red" variant="soft">
                      24시간 부정 {number(day.negative)}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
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
