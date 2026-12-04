import type {
  HourlyCount,
  HourlyOpinionsPayload,
  HourlySource,
  HourlyWordPeriod,
  HourlyWordsPayload,
} from '@app/shared/monitoring/contracts/hourly';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Failure, Pending } from '../components/ui';
import {
  Badge,
  Checkbox,
  Flex,
  type HourlyDatum,
  HourlyPlot,
  KeywordWordCloud,
  PageHeader,
  ReportSection,
  RouteTabs,
  TabNav,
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

const wordPeriods: { value: HourlyWordPeriod; label: string; days: number }[] = [
  { value: '24h', label: '최근 24시간', days: 1 },
  { value: '7d', label: '최근 7일', days: 7 },
];
const shownWords = 40;
const koreanDay = (time: number) => new Date(time + 9 * 3_600_000).toISOString().slice(0, 10);

/** Words said around the keyword; each opens the conversations or posts that said it. */
function MentionedWords({ scope }: { scope: Scope }) {
  const origin = useMenuOrigin();
  const [period, setPeriod] = useState<HourlyWordPeriod>('24h');
  const query = useQuery({
    queryKey: ['hourly-words'],
    queryFn: () => api<HourlyWordsPayload>('/api/hourly/words'),
    refetchInterval: refreshMs,
    placeholderData: keepPreviousData,
  });
  const merged = new Map<string, { kakao: number; pokergosu: number }>();
  for (const row of query.data?.words ?? [])
    if (
      row.period === period &&
      row.target === scope.target &&
      (!scope.source || row.source === scope.source)
    ) {
      const counts = merged.get(row.word) ?? { kakao: 0, pokergosu: 0 };
      counts[row.source] += row.count;
      merged.set(row.word, counts);
    }
  const readAt = query.data?.readAt ?? Date.now();
  const days = wordPeriods.find(({ value }) => value === period)?.days ?? 1;
  const from = koreanDay(readAt - (days - 1) * 86_400_000),
    through = koreanDay(readAt);
  const rows = [...merged]
    .map(([name, counts]) => {
      const list = counts.pokergosu > counts.kakao ? 'pokergosu' : 'kakao';
      const filters = new URLSearchParams({
        ...(scope.target ? { target: scope.target } : {}),
        q: name,
        from,
        through,
      });
      return {
        name,
        total: counts.kakao + counts.pokergosu,
        href: relatedHref(`${list === 'kakao' ? '/conversations' : '/posts'}?${filters}`, origin),
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko'))
    .slice(0, shownWords);
  return (
    <ReportSection
      card
      title="많이 언급된 말"
      description={`${scope.target || '등록된 키워드'}가 나온 대화·글에서 2건 이상 나온 단어 · 단어를 누르면 그 말이 나온 대화나 글이 열립니다`}
    >
      <fieldset className="live-segment" aria-label="기간">
        {wordPeriods.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={period === value}
            onClick={() => setPeriod(value)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <Failure error={query.error} retry={query.refetch} />
      ) : rows.length ? (
        <div className="live-words">
          <KeywordWordCloud rows={rows} />
          <ol className="live-word-ranking">
            {rows.slice(0, 10).map(({ name, total, href }, index) => (
              <li key={name}>
                <Text size="2" color="gray" className="live-rank">
                  {index + 1}
                </Text>
                <Link to={href} className="live-word-link">
                  {name}
                </Link>
                <Text size="2" color="gray">
                  {count(total)}
                </Text>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <Empty>
          {period === '24h' ? '최근 24시간' : '최근 7일'}에 2건 이상 나온 단어가 없습니다.
        </Empty>
      )}
    </ReportSection>
  );
}

function Content({ data }: { data: HourlyOpinionsPayload }) {
  const [params] = useSearchParams();
  const [source, setSource] = useState<'' | HourlySource>('');
  const [stancesOnly, setStancesOnly] = useState(false);
  const totals = new Map<string, number>();
  for (const row of data.counts) totals.set(row.target, (totals.get(row.target) ?? 0) + row.count);
  const targets = [...totals.keys()].sort(
    (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || a.localeCompare(b, 'ko'),
  );
  const requested = params.get('target') ?? '';
  const target = targets.includes(requested) ? requested : '';
  const tabHref = (name: string) => {
    const next = new URLSearchParams(params);
    if (name) next.set('target', name);
    else next.delete('target');
    const search = next.toString();
    return search ? `/live?${search}` : '/live';
  };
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
    .filter(({ name, week }) => week.total > 0 && (!target || name === target))
    .sort((a, b) => b.week.total - a.week.total);
  return (
    <Flex direction="column" gap="4">
      <RouteTabs label="키워드별 실시간 여론" segmented>
        <TabNav.Link active={!target} asChild>
          <Link to={tabHref('')}>전체</Link>
        </TabNav.Link>
        {targets.map((name) => (
          <TabNav.Link key={name} active={name === target} asChild>
            <Link to={tabHref(name)}>{name}</Link>
          </TabNav.Link>
        ))}
      </RouteTabs>
      <Flex gap="3" wrap="wrap" align="center">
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
      <MentionedWords scope={{ target, source }} />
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
