import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import type {
  KeywordOpinionPerson,
  KeywordOpinionRecord,
  KeywordOpinionsPayload,
} from '@app/shared/monitoring/contracts/keyword-opinions';
import {
  type OpinionAspect,
  opinionAspectNames,
  opinionAspects,
} from '@app/shared/monitoring/domain/opinion-aspect';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Failure, Pending, Sentiment } from '../components/ui';
import {
  Badge,
  Button,
  Flex,
  type HourlyDatum,
  HourlyPlot,
  PageHeader,
  ReportDistribution,
  ReportSection,
  Select,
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

/** The period and keyword live in the address so a view can be shared and reopened. */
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
  return {
    period,
    from,
    to,
    target: params.get('target') ?? '',
    sub: params.get('sub') ?? '',
    q: params.get('q') ?? '',
    update,
  };
}

/** Distinct writers across the records; Kakao people are counted per room. */
const peopleIn = (records: KeywordOpinionRecord[]) =>
  new Set(records.flatMap((record) => record.people)).size;

function Tallies({ records }: { records: KeywordOpinionRecord[] }) {
  const count = (label: string) => records.filter((record) => record.label === label).length;
  const unreviewed = count('unreviewed');
  const fromSource = (source: HourlySource) => records.filter((record) => record.source === source);
  const bySource = (source: HourlySource) =>
    `${number(fromSource(source).length)}건 · ${number(peopleIn(fromSource(source)))}명`;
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
        카톡 {bySource('kakao')}(방별 기준) · 포커고수 {bySource('pokergosu')}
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
  data,
  choose,
}: {
  data: KeywordOpinionsPayload;
  choose: (target: string) => void;
}) {
  if (!data.related.length) return <Empty>이 기간에 함께 나온 다른 키워드가 없습니다.</Empty>;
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
        {data.related.map((row) => (
          <Table.Row key={row.name}>
            <Table.RowHeaderCell>
              <Button
                type="button"
                intent="quiet"
                size="1"
                onClick={() => choose(row.name)}
                aria-label={`${row.name} 여론 보기`}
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

function OpinionList({ records }: { records: KeywordOpinionRecord[] }) {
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
            key={`${record.source}:${record.id}`}
            style={{ padding: '10px 0', borderBottom: '1px solid var(--mention-border-subtle)' }}
          >
            <Flex direction="column" gap="1">
              <Flex gap="2" align="center" wrap="wrap">
                <Sentiment label={record.label} />
                {record.words.map((word) => (
                  <Badge key={word} color="indigo" variant="soft">
                    {word}
                  </Badge>
                ))}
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

function People({
  records,
  people,
}: {
  records: KeywordOpinionRecord[];
  people: KeywordOpinionPerson[];
}) {
  const [chosen, setChosen] = useState<string>();
  const [shown, setShown] = useState(pageSize);
  const rows = people
    .map((person) => {
      const own = records.filter((record) => record.people.includes(person.key));
      const count = (label: string) => own.filter((record) => record.label === label).length;
      return {
        person,
        own,
        total: own.length,
        positive: count('positive'),
        negative: count('negative'),
        mixed: count('mixed'),
        neutral: count('neutral'),
      };
    })
    .filter((row) => row.total)
    .sort(
      (a, b) =>
        b.total - a.total ||
        b.negative - a.negative ||
        a.person.name.localeCompare(b.person.name, 'ko'),
    );
  if (!rows.length) return <Empty>이 기간에 키워드를 쓴 사람을 찾지 못했습니다.</Empty>;
  const picked = rows.find((row) => row.person.key === chosen);
  return (
    <Flex direction="column" gap="3">
      <Table.Root style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>닉네임</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>출처</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>건수</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>긍정</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>혼합</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>중립</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.slice(0, shown).map((row) => (
            <Table.Row key={row.person.key}>
              <Table.RowHeaderCell>
                <Button
                  type="button"
                  intent="quiet"
                  size="1"
                  aria-pressed={chosen === row.person.key}
                  onClick={() => setChosen(chosen === row.person.key ? undefined : row.person.key)}
                >
                  {row.person.name}
                </Button>
              </Table.RowHeaderCell>
              <Table.Cell>
                {row.person.room ? `카톡 · ${row.person.room}` : sourceNames[row.person.source]}
              </Table.Cell>
              <Table.Cell>{number(row.total)}</Table.Cell>
              <Table.Cell>{number(row.positive)}</Table.Cell>
              <Table.Cell>{number(row.negative)}</Table.Cell>
              <Table.Cell>{number(row.mixed)}</Table.Cell>
              <Table.Cell>{number(row.neutral)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
      {shown < rows.length && (
        <Button type="button" intent="secondary" onClick={() => setShown(shown + pageSize * 2)}>
          더 보기 ({number(rows.length - shown)}명 남음)
        </Button>
      )}
      {picked && (
        <ReportSection
          title={`${picked.person.name}의 기록`}
          description={picked.person.room ?? sourceNames[picked.person.source]}
        >
          <OpinionList records={picked.own} />
        </ReportSection>
      )}
    </Flex>
  );
}

function Content({
  data,
  source,
  choose,
}: {
  data: KeywordOpinionsPayload;
  source: '' | HourlySource;
  choose: (target: string) => void;
}) {
  const records = data.records.filter((record) => !source || record.source === source);
  if (!data.target) return <Empty>이 기간에 여론 기록이 없습니다.</Empty>;
  const narrowed = [data.sub && `하위 키워드 '${data.sub}'`, data.q && `'${data.q}' 검색`].filter(
    Boolean,
  );
  return (
    <Flex direction="column" gap="4">
      <ReportSection
        card
        title={`${data.target} 여론`}
        description={
          narrowed.length
            ? `${narrowed.join(' · ')} 결과 ${number(data.records.length)}건 (${data.target} 전체 ${number(data.unfiltered)}건 중) · 판단 제외는 빠집니다.`
            : '판단 제외는 빠집니다.'
        }
      >
        {records.length ? (
          <Tallies records={records} />
        ) : (
          <Empty>
            {narrowed.length
              ? '이 조건에 맞는 기록이 없습니다.'
              : `이 기간에 ${data.target} 기록이 없습니다.`}
          </Empty>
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
        description="같은 대화·글에서 함께 평가된 키워드입니다. 이름을 누르면 그 키워드로 바뀝니다. 출처 필터와 상관없이 두 출처를 합산합니다."
      >
        <Related data={data} choose={choose} />
      </ReportSection>
      <ReportSection
        card
        title="사람별"
        description="이 키워드를 직접 쓴 사람입니다. 카톡은 방마다 따로 셉니다(같은 방 안의 닉네임 변경은 한 사람). 닉네임을 누르면 그 사람의 기록이 보입니다."
      >
        <People key={data.target} records={records} people={data.people} />
      </ReportSection>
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
              <OpinionList records={records.filter((record) => record.label === label)} />
            </Tabs.Content>
          ))}
        </Tabs.Root>
      </ReportSection>
    </Flex>
  );
}

export default function KeywordOpinions() {
  const { period, from, to, target, sub, q, update } = usePeriod();
  const [source, setSource] = useState<'' | HourlySource>('');
  const query = useQuery({
    queryKey: ['keyword-opinions', from, to, target, sub, q],
    queryFn: () =>
      api<KeywordOpinionsPayload>(
        `/api/keyword-opinions?${new URLSearchParams({
          from,
          to,
          ...(target ? { target } : {}),
          ...(sub ? { sub } : {}),
          ...(q ? { q } : {}),
        })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const shownTarget = target || query.data?.target || '';
  // A sub-keyword and search words belong to one keyword; a new keyword starts without them.
  const chooseTarget = (next: string) => update({ target: next, sub: undefined, q: undefined });
  const choose = (next: string) => {
    chooseTarget(next);
    window.scrollTo({ top: 0 });
  };
  return (
    <>
      <PageHeader
        title="키워드 여론"
        description={`키워드를 고르고 하위 키워드나 검색어로 좁혀 봅니다 · ${dayLabel(from)} ~ ${dayLabel(to)}`}
      />
      <Flex direction="column" gap="2" mb="4">
        <Flex gap="2" wrap="wrap" align="center">
          <Select.Root value={shownTarget || undefined} onValueChange={chooseTarget}>
            <Select.Trigger aria-label="키워드" placeholder="키워드 선택" />
            <Select.Content>
              {(query.data?.targets ?? []).map(({ name, total }) => (
                <Select.Item key={name} value={name}>
                  {name} ({number(total)})
                </Select.Item>
              ))}
              {shownTarget && !query.data?.targets.some(({ name }) => name === shownTarget) && (
                <Select.Item value={shownTarget}>{shownTarget} (0)</Select.Item>
              )}
            </Select.Content>
          </Select.Root>
          <Select.Root
            value={sub || 'all'}
            onValueChange={(value) => update({ sub: value === 'all' ? undefined : value })}
            disabled={!query.data?.subKeywords.length && !sub}
          >
            <Select.Trigger aria-label="하위 키워드">
              {sub ? `하위 키워드: ${sub}` : '전체 하위 키워드'}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="all">전체 하위 키워드</Select.Item>
              {(query.data?.subKeywords ?? []).map(({ name, total }) => (
                <Select.Item key={name} value={name} disabled={!total && name !== sub}>
                  {name} ({number(total)})
                </Select.Item>
              ))}
              {sub && !query.data?.subKeywords.some(({ name }) => name === sub) && (
                <Select.Item value={sub}>{sub}</Select.Item>
              )}
            </Select.Content>
          </Select.Root>
          <form
            // Remounted when the search changes elsewhere, so the box shows the search in effect.
            key={`${shownTarget}\n${q}`}
            onSubmit={(event) => {
              event.preventDefault();
              const words = String(new FormData(event.currentTarget).get('q') ?? '').trim();
              update({ q: words || undefined });
            }}
          >
            <Flex gap="2" align="center">
              <TextField.Root
                name="q"
                aria-label="대화·글 내용 검색"
                placeholder="대화·글 내용 검색"
                defaultValue={q}
                maxLength={100}
              />
              <Button type="submit" intent="secondary">
                검색
              </Button>
              {(q || sub) && (
                <Button
                  type="button"
                  intent="quiet"
                  onClick={() => update({ sub: undefined, q: undefined })}
                >
                  조건 지우기
                </Button>
              )}
            </Flex>
          </form>
        </Flex>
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
        <Content data={query.data} source={source} choose={choose} />
      )}
    </>
  );
}
