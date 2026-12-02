import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import type {
  KeywordOpinionRecord,
  KeywordOpinionsPayload,
  RelatedKeyword,
} from '@app/shared/monitoring/contracts/keyword-opinions';
import {
  type OpinionAspect,
  opinionAspectNames,
  opinionAspects,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Failure, Pending, Sentiment } from '../components/ui';
import {
  Badge,
  Button,
  Flex,
  Grid,
  type HourlyDatum,
  HourlyPlot,
  PageHeader,
  ReportDistribution,
  ReportSection,
  Select,
  type SeriesDatum,
  SeriesLinePlot,
  StackedDistribution,
  Table,
  Tabs,
  Text,
  TextField,
} from '../design-system';
import { relatedHref } from '../navigation';
import { api } from '../queries';

const periods = [
  { value: '7', label: '최근 7일' },
  { value: '30', label: '최근 30일' },
  { value: '90', label: '최근 90일' },
  { value: 'custom', label: '직접 선택' },
] as const;
const sources: { value: '' | HourlySource; label: string }[] = [
  { value: '', label: '전체 출처' },
  { value: 'kakao', label: '카톡' },
  { value: 'pokergosu', label: '포커고수' },
];
const sourceNames: Record<HourlySource, string> = { kakao: '카톡', pokergosu: '포커고수' };
const stanceTabs = [
  { label: 'negative', name: '부정' },
  { label: 'positive', name: '긍정' },
  { label: 'mixed', name: '혼합' },
] as const;
const pageSize = 10;
const maxKeywords = 5;
/** A compared keyword keeps its color by its place in the comparison. */
const keywordColor = (compared: string[], name: string) =>
  `var(--mention-chart-series-${(Math.max(0, compared.indexOf(name)) % 5) + 1})`;

const koreanDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' });
const today = () => koreanDay.format(new Date());
function shiftDay(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function daysBetween(from: string, to: string) {
  const days: string[] = [];
  for (let day = from; day <= to && days.length <= 400; day = shiftDay(day, 1)) days.push(day);
  return days;
}
const dayLabel = (day: string) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`;
const number = (value: number) => value.toLocaleString('ko-KR');

function detailHref({ source, id }: KeywordOpinionRecord) {
  return relatedHref(
    source === 'kakao'
      ? `/conversations/${encodeURIComponent(id)}`
      : `/posts/${encodeURIComponent(id)}`,
    '/keyword-opinions',
  );
}

/** The period and keywords live in the address so a view can be shared and reopened. */
function usePeriod() {
  const [params, setParams] = useSearchParams();
  const period = periods.some(({ value }) => value === params.get('period'))
    ? (params.get('period') as (typeof periods)[number]['value'])
    : '30';
  const to = period === 'custom' ? params.get('to') || today() : today();
  const from =
    period === 'custom'
      ? params.get('from') || shiftDay(to, -29)
      : shiftDay(to, -(Number(period) - 1));
  const update = (next: Record<string, string | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next))
      if (value) merged.set(key, value);
      else merged.delete(key);
    setParams(merged, { replace: true });
  };
  const setTargets = (targets: string[]) => {
    const merged = new URLSearchParams(params);
    merged.delete('target');
    for (const target of targets) merged.append('target', target);
    setParams(merged, { replace: true });
  };
  return { period, from, to, targets: params.getAll('target'), update, setTargets };
}

function Tallies({ records }: { records: KeywordOpinionRecord[] }) {
  const count = (label: string) => records.filter((record) => record.label === label).length;
  const unreviewed = count('unreviewed');
  const bySource = (source: HourlySource) =>
    records.filter((record) => record.source === source).length;
  return (
    <>
      <ReportDistribution
        label="여론 분포"
        items={[
          { tone: 'positive', label: '긍정', count: count('positive') },
          { tone: 'negative', label: '부정', count: count('negative') },
          { tone: 'mixed', label: '혼합', count: count('mixed') },
          { tone: 'neutral', label: '중립', count: count('neutral') },
        ]}
      />
      <Text as="p" size="1" color="gray" mt="3">
        카톡 {number(bySource('kakao'))}건 · 포커고수 {number(bySource('pokergosu'))}건
        {unreviewed ? ` · 아직 분류하지 않은 기록 ${number(unreviewed)}건` : ''}
      </Text>
    </>
  );
}

function Daily({
  records,
  from,
  to,
}: {
  records: KeywordOpinionRecord[];
  from: string;
  to: string;
}) {
  const days = new Map<string, HourlyDatum>(
    daysBetween(from, to).map((day) => [
      day,
      {
        hour: day,
        label: dayLabel(day),
        negative: 0,
        positive: 0,
        other: 0,
        unreviewed: 0,
        total: 0,
      },
    ]),
  );
  for (const { day, label } of records) {
    const datum = days.get(day);
    if (!datum) continue;
    if (label === 'positive' || label === 'negative' || label === 'unreviewed') datum[label] += 1;
    else datum.other += 1;
    datum.total += 1;
  }
  return <HourlyPlot label="일별 여론" data={[...days.values()]} daily />;
}

function Aspects({ records }: { records: KeywordOpinionRecord[] }) {
  const rows = [...opinionAspects, null]
    .map((aspect) => {
      const own = records.filter((record) =>
        aspect === null
          ? !record.aspect || !(record.aspect in opinionAspectNames)
          : record.aspect === aspect,
      );
      const count = (label: string) => own.filter((record) => record.label === label).length;
      return {
        name: aspect ? opinionAspectNames[aspect as OpinionAspect] : '주제 미지정',
        total: own.length,
        positive: count('positive'),
        negative: count('negative'),
        mixed: count('mixed'),
        neutral: count('neutral') + count('unreviewed'),
      };
    })
    .filter(({ total }) => total > 0)
    .sort((a, b) => b.total - a.total);
  if (!rows.length) return <Empty>이 기간에 기록이 없습니다.</Empty>;
  return (
    <Table.Root style={{ whiteSpace: 'nowrap' }}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>주제</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>전체</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>긍정</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>부정</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>혼합</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>중립·미분류</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map((row) => (
          <Table.Row key={row.name}>
            <Table.RowHeaderCell>{row.name}</Table.RowHeaderCell>
            <Table.Cell>{number(row.total)}</Table.Cell>
            <Table.Cell>{number(row.positive)}</Table.Cell>
            <Table.Cell>{number(row.negative)}</Table.Cell>
            <Table.Cell>{number(row.mixed)}</Table.Cell>
            <Table.Cell>{number(row.neutral)}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  );
}

function Related({
  keywords,
  choose,
  verb,
}: {
  keywords: RelatedKeyword[];
  choose: (target: string) => void;
  verb: string;
}) {
  if (!keywords.length) return <Empty>이 기간에 함께 나온 다른 키워드가 없습니다.</Empty>;
  return (
    <Table.Root style={{ whiteSpace: 'nowrap' }}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>키워드</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>함께 나온 대화·글</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>그 키워드 긍정</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>그 키워드 부정</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>중립·혼합</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {keywords.map((row) => (
          <Table.Row key={row.name}>
            <Table.RowHeaderCell>
              <Button
                type="button"
                intent="quiet"
                size="1"
                onClick={() => choose(row.name)}
                aria-label={`${row.name} ${verb}`}
              >
                {row.name}
              </Button>
            </Table.RowHeaderCell>
            <Table.Cell>{number(row.together)}</Table.Cell>
            <Table.Cell>{number(row.positive)}</Table.Cell>
            <Table.Cell>{number(row.negative)}</Table.Cell>
            <Table.Cell>{number(row.other)}</Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  );
}

function OpinionList({
  records,
  compared,
}: {
  records: KeywordOpinionRecord[];
  compared: string[];
}) {
  const [shown, setShown] = useState(pageSize);
  // Clear judgements first, then the newest.
  const sorted = [...records].sort(
    (a, b) => Number(b.strength === 'strong') - Number(a.strength === 'strong') || b.at - a.at,
  );
  if (!sorted.length) return <Empty>이 기간에 해당하는 의견이 없습니다.</Empty>;
  return (
    <Flex direction="column" gap="3">
      <ul className="keyword-opinion-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {sorted.slice(0, shown).map((record) => (
          <li
            key={`${record.target}:${record.source}:${record.id}`}
            style={{ padding: '10px 0', borderBottom: '1px solid var(--mention-border-subtle)' }}
          >
            <Flex direction="column" gap="1">
              <Flex gap="2" align="center" wrap="wrap">
                {compared.length > 1 && (
                  <Badge
                    variant="solid"
                    style={{ background: keywordColor(compared, record.target) }}
                  >
                    {record.target}
                  </Badge>
                )}
                <Sentiment label={record.label} />
                <Badge color="gray" variant="outline">
                  {sourceNames[record.source]}
                </Badge>
                {record.aspect && record.aspect in opinionAspectNames && (
                  <Badge color="gray" variant="soft">
                    {opinionAspectNames[record.aspect as OpinionAspect]}
                  </Badge>
                )}
                {record.strength === 'strong' && (
                  <Badge color="amber" variant="soft">
                    뚜렷한 의견
                  </Badge>
                )}
                <Text size="1" color="gray">
                  {dayLabel(record.day)}
                </Text>
              </Flex>
              <Link to={detailHref(record)}>
                <Text size="2">{record.summary || '요지 없음'}</Text>
              </Link>
            </Flex>
          </li>
        ))}
      </ul>
      {shown < sorted.length && (
        <Button type="button" intent="secondary" onClick={() => setShown(shown + pageSize)}>
          더 보기 ({number(sorted.length - shown)}건 남음)
        </Button>
      )}
    </Flex>
  );
}

function Opinions({ records, compared }: { records: KeywordOpinionRecord[]; compared: string[] }) {
  return (
    <ReportSection card title="주요 의견" description="뚜렷한 의견이 먼저, 그다음 최신 순입니다.">
      <Tabs.Root defaultValue="negative">
        <Tabs.List>
          {stanceTabs.map(({ label, name }) => (
            <Tabs.Trigger key={label} value={label}>
              {name} {number(records.filter((record) => record.label === label).length)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {stanceTabs.map(({ label }) => (
          <Tabs.Content key={label} value={label} style={{ paddingTop: 12 }}>
            <OpinionList
              records={records.filter((record) => record.label === label)}
              compared={compared}
            />
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </ReportSection>
  );
}

function Single({
  data,
  records,
  choose,
}: {
  data: KeywordOpinionsPayload;
  records: KeywordOpinionRecord[];
  choose: (target: string) => void;
}) {
  const [target = ''] = data.chosen;
  return (
    <Flex direction="column" gap="4">
      <ReportSection card title={`${target} 여론`} description="판단 제외는 빠집니다.">
        {records.length ? (
          <Tallies records={records} />
        ) : (
          <Empty>이 기간에 {target} 기록이 없습니다.</Empty>
        )}
      </ReportSection>
      <ReportSection
        card
        title="일별 추이"
        description="막대 위에 마우스를 올리면 그날의 건수가 보입니다."
      >
        <Daily records={records} from={data.from} to={data.to} />
      </ReportSection>
      <ReportSection card title="주제별 의견" description="단위: 건 · 의견이 무엇에 대한 것인지">
        <Aspects records={records} />
      </ReportSection>
      <ReportSection
        card
        title="관련 키워드"
        description="같은 대화·글에서 함께 평가된 키워드입니다. 이름을 누르면 비교에 추가됩니다. 출처 필터와 상관없이 두 출처를 합산합니다."
      >
        <Related keywords={data.related[0]?.keywords ?? []} choose={choose} verb="비교에 추가" />
      </ReportSection>
      <Opinions records={records} compared={data.chosen} />
    </Flex>
  );
}

type Tally = {
  total: number;
  positive: number;
  negative: number;
  mixed: number;
  neutral: number;
  unreviewed: number;
};
function tally(records: KeywordOpinionRecord[]): Tally {
  const count = (label: string) => records.filter((record) => record.label === label).length;
  return {
    total: records.length,
    positive: count('positive'),
    negative: count('negative'),
    mixed: count('mixed'),
    neutral: count('neutral'),
    unreviewed: count('unreviewed'),
  };
}
const share = (part: number, whole: number) =>
  whole ? `${((part / whole) * 100).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}%` : '-';

function Comparison({ chosen, records }: { chosen: string[]; records: KeywordOpinionRecord[] }) {
  const rows = chosen.map((name) => ({ name, ...tally(records.filter((r) => r.target === name)) }));
  return (
    <Flex direction="column" gap="4">
      <Grid columns={{ initial: '1', md: '2' }} gap="4">
        {rows.map((row) => (
          <StackedDistribution
            key={row.name}
            label={row.name}
            total={row.total}
            items={[
              { tone: 'positive', label: '긍정', count: row.positive },
              { tone: 'negative', label: '부정', count: row.negative },
              { tone: 'mixed', label: '혼합', count: row.mixed },
              { tone: 'neutral', label: '중립', count: row.neutral },
              { tone: 'unreviewed', label: '미분류', count: row.unreviewed },
            ]}
          />
        ))}
      </Grid>
      <Table.Root style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>키워드</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>전체</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>긍정</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>혼합</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>중립</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>긍정 비율</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정 비율</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => {
            const judged = row.total - row.unreviewed;
            return (
              <Table.Row key={row.name}>
                <Table.RowHeaderCell>
                  <KeywordName compared={chosen} name={row.name} />
                </Table.RowHeaderCell>
                <Table.Cell>{number(row.total)}</Table.Cell>
                <Table.Cell>{number(row.positive)}</Table.Cell>
                <Table.Cell>{number(row.negative)}</Table.Cell>
                <Table.Cell>{number(row.mixed)}</Table.Cell>
                <Table.Cell>{number(row.neutral)}</Table.Cell>
                <Table.Cell>{share(row.positive, judged)}</Table.Cell>
                <Table.Cell>{share(row.negative, judged)}</Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Root>
      <Text as="p" size="1" color="gray">
        비율은 분류를 마친 기록(미분류 제외) 가운데 차지하는 몫입니다.
      </Text>
    </Flex>
  );
}

const lineMetrics = [
  { value: 'total', label: '전체 언급' },
  { value: 'negative', label: '부정' },
  { value: 'positive', label: '긍정' },
] as const;
function DailyLines({
  chosen,
  records,
  from,
  to,
}: {
  chosen: string[];
  records: KeywordOpinionRecord[];
  from: string;
  to: string;
}) {
  const [metric, setMetric] = useState<(typeof lineMetrics)[number]['value']>('total');
  const days = new Map<string, SeriesDatum>(
    daysBetween(from, to).map((day) => [
      day,
      { key: day, label: dayLabel(day), ...Object.fromEntries(chosen.map((name) => [name, 0])) },
    ]),
  );
  for (const record of records) {
    if (metric !== 'total' && record.label !== metric) continue;
    const datum = days.get(record.day);
    if (datum) datum[record.target] = Number(datum[record.target] ?? 0) + 1;
  }
  return (
    <Flex direction="column" gap="3">
      <Tabs.Root value={metric} onValueChange={(value) => setMetric(value as typeof metric)}>
        <Tabs.List size="1">
          {lineMetrics.map(({ value, label }) => (
            <Tabs.Trigger key={value} value={value}>
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      <SeriesLinePlot
        label={`키워드별 일별 ${lineMetrics.find(({ value }) => value === metric)?.label}`}
        data={[...days.values()]}
        series={chosen}
      />
    </Flex>
  );
}

function AspectComparison({
  chosen,
  records,
}: {
  chosen: string[];
  records: KeywordOpinionRecord[];
}) {
  const named = (record: KeywordOpinionRecord) =>
    record.aspect && record.aspect in opinionAspectNames ? (record.aspect as OpinionAspect) : null;
  const rows = [...opinionAspects, null]
    .map((aspect) => ({
      name: aspect ? opinionAspectNames[aspect] : '주제 미지정',
      cells: chosen.map((target) =>
        tally(records.filter((record) => record.target === target && named(record) === aspect)),
      ),
    }))
    .filter(({ cells }) => cells.some(({ total }) => total > 0))
    .sort((a, b) => sum(b.cells) - sum(a.cells));
  if (!rows.length) return <Empty>이 기간에 기록이 없습니다.</Empty>;
  return (
    <Table.Root style={{ whiteSpace: 'nowrap' }}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>주제</Table.ColumnHeaderCell>
          {chosen.map((name) => (
            <Table.ColumnHeaderCell key={name}>
              <KeywordName compared={chosen} name={name} />
            </Table.ColumnHeaderCell>
          ))}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map((row) => (
          <Table.Row key={row.name}>
            <Table.RowHeaderCell>{row.name}</Table.RowHeaderCell>
            {row.cells.map((cell, index) => (
              <Table.Cell key={chosen[index]}>
                {cell.total ? (
                  <>
                    {number(cell.total)}{' '}
                    <Text size="1" color="gray">
                      (긍정 {number(cell.positive)} · 부정 {number(cell.negative)})
                    </Text>
                  </>
                ) : (
                  <Text color="gray">-</Text>
                )}
              </Table.Cell>
            ))}
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Root>
  );
}
const sum = (cells: Tally[]) => cells.reduce((total, cell) => total + cell.total, 0);

function KeywordName({ compared, name }: { compared: string[]; name: string }) {
  return (
    <Flex align="center" gap="2" asChild>
      <span>
        <span
          aria-hidden="true"
          style={{
            width: 10,
            height: 10,
            borderRadius: 3,
            background: keywordColor(compared, name),
            flex: 'none',
          }}
        />
        {name}
      </span>
    </Flex>
  );
}

function Compared({
  data,
  records,
  add,
}: {
  data: KeywordOpinionsPayload;
  records: KeywordOpinionRecord[];
  add: (target: string) => void;
}) {
  const [relatedOf, setRelatedOf] = useState(data.chosen[0] ?? '');
  const shownRelated = data.chosen.includes(relatedOf) ? relatedOf : (data.chosen[0] ?? '');
  return (
    <Flex direction="column" gap="4">
      <ReportSection card title="여론 비교" description="판단 제외는 빠집니다.">
        <Comparison chosen={data.chosen} records={records} />
      </ReportSection>
      <ReportSection
        card
        title="일별 추이"
        description="선 위에 마우스를 올리면 그날의 키워드별 건수가 보입니다."
      >
        <DailyLines chosen={data.chosen} records={records} from={data.from} to={data.to} />
      </ReportSection>
      <ReportSection card title="주제별 의견" description="단위: 건 · 의견이 무엇에 대한 것인지">
        <AspectComparison chosen={data.chosen} records={records} />
      </ReportSection>
      <ReportSection
        card
        title="관련 키워드"
        description="같은 대화·글에서 함께 평가된 키워드입니다. 이름을 누르면 비교에 추가됩니다. 출처 필터와 상관없이 두 출처를 합산합니다."
      >
        <Tabs.Root value={shownRelated} onValueChange={setRelatedOf}>
          <Tabs.List>
            {data.chosen.map((name) => (
              <Tabs.Trigger key={name} value={name}>
                {name}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          {data.related.map(({ target, keywords }) => (
            <Tabs.Content key={target} value={target} style={{ paddingTop: 12 }}>
              <Related keywords={keywords} choose={add} verb="비교에 추가" />
            </Tabs.Content>
          ))}
        </Tabs.Root>
      </ReportSection>
      <Opinions records={records} compared={data.chosen} />
    </Flex>
  );
}

function Content({
  data,
  source,
  add,
}: {
  data: KeywordOpinionsPayload;
  source: '' | HourlySource;
  add: (target: string) => void;
}) {
  const records = data.records.filter((record) => !source || record.source === source);
  if (!data.chosen.length) return <Empty>이 기간에 여론 기록이 없습니다.</Empty>;
  return data.chosen.length > 1 ? (
    <Compared data={data} records={records} add={add} />
  ) : (
    <Single data={data} records={records} choose={add} />
  );
}

/** The chosen keywords as removable chips, and a list to add one more, up to `maxKeywords`. */
function KeywordPicker({
  chosen,
  targets,
  setTargets,
}: {
  chosen: string[];
  targets: KeywordOpinionsPayload['targets'];
  setTargets: (targets: string[]) => void;
}) {
  const totals = new Map(targets.map(({ name, total }) => [name, total]));
  const addable = targets.filter(({ name }) => !chosen.includes(name));
  return (
    <Flex gap="2" wrap="wrap" align="center">
      {chosen.map((name) => (
        <Badge key={name} size="2" variant="soft" color="gray" style={{ paddingRight: 4 }}>
          <KeywordName compared={chosen} name={name} />
          <Text size="1" color="gray">
            {number(totals.get(name) ?? 0)}
          </Text>
          {chosen.length > 1 && (
            <Button
              type="button"
              intent="quiet"
              size="1"
              aria-label={`${name} 빼기`}
              onClick={() => setTargets(chosen.filter((other) => other !== name))}
              style={{ margin: 0, padding: '0 4px', height: 18 }}
            >
              <X size={12} aria-hidden="true" />
            </Button>
          )}
        </Badge>
      ))}
      {chosen.length < maxKeywords && addable.length > 0 && (
        // Remounted per selection so the list always reopens empty, showing its placeholder.
        <Select.Root
          key={chosen.join('\n')}
          onValueChange={(value) => setTargets([...chosen, value])}
        >
          <Select.Trigger
            aria-label="비교할 키워드 추가"
            variant="soft"
            placeholder={chosen.length ? '+ 비교할 키워드 추가' : '키워드 선택'}
          />
          <Select.Content>
            {addable.map(({ name, total }) => (
              <Select.Item key={name} value={name}>
                {name} ({number(total)})
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      )}
    </Flex>
  );
}

export default function KeywordOpinions() {
  const { period, from, to, targets, update, setTargets } = usePeriod();
  const [source, setSource] = useState<'' | HourlySource>('');
  const query = useQuery({
    queryKey: ['keyword-opinions', from, to, targets],
    queryFn: () =>
      api<KeywordOpinionsPayload>(
        `/api/keyword-opinions?${new URLSearchParams([
          ['from', from],
          ['to', to],
          ...targets.map((target) => ['target', target]),
        ])}`,
      ),
    placeholderData: keepPreviousData,
  });
  const chosen = targets.length ? targets : (query.data?.chosen ?? []);
  const add = (next: string) => {
    if (chosen.includes(next) || chosen.length >= maxKeywords) return;
    setTargets([...chosen, next]);
    window.scrollTo({ top: 0 });
  };
  return (
    <>
      <PageHeader
        title="키워드 여론"
        description={`키워드 여론을 기간별로 모아 보고, 여러 키워드를 나란히 비교합니다 · ${dayLabel(from)} ~ ${dayLabel(to)}`}
      />
      <Flex direction="column" gap="3" mb="4">
        <KeywordPicker
          chosen={chosen}
          targets={query.data?.targets ?? []}
          setTargets={setTargets}
        />
        <Flex gap="2" wrap="wrap" align="center">
          <Select.Root
            value={period}
            onValueChange={(value) =>
              update(
                value === 'custom'
                  ? { period: value, from, to }
                  : { period: value, from: undefined, to: undefined },
              )
            }
          >
            <Select.Trigger aria-label="기간" />
            <Select.Content>
              {periods.map(({ value, label }) => (
                <Select.Item key={value} value={value}>
                  {label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
          {/* The dates are always editable; a preset only fills them, and editing one makes the
            period a custom one. */}
          <Flex gap="2" align="center">
            <TextField.Root
              aria-label="시작일"
              type="date"
              value={from}
              max={to}
              onChange={(event) =>
                event.target.value && update({ period: 'custom', from: event.target.value, to })
              }
            />
            <Text size="2" color="gray">
              ~
            </Text>
            <TextField.Root
              aria-label="종료일"
              type="date"
              value={to}
              min={from}
              max={today()}
              onChange={(event) =>
                event.target.value && update({ period: 'custom', from, to: event.target.value })
              }
            />
          </Flex>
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
      </Flex>
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <Failure error={query.error} retry={query.refetch} />
      ) : (
        <Content data={query.data} source={source} add={add} />
      )}
    </>
  );
}
