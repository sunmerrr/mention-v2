import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import {
  type EventDay,
  type EventLabel,
  type EventPhaseSummary,
  type EventRecord,
  type EventTally,
  eventLabels,
  type IssueListPayload,
  type IssueOpinionsPayload,
  type IssueWindowKey,
  issueKindNames,
  issueWindowNames,
} from '@app/shared/monitoring/contracts/issues';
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
  TextField,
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
const bandClasses: Record<IssueWindowKey, string> = {
  before: 'event-band-before',
  during: 'event-band-during',
  after: 'event-band-after',
  baseline: 'event-band-before',
  period: 'event-band-during',
};
const windowName = (key: IssueWindowKey) => issueWindowNames[key];
/** The windows that have begun, the issue period first for a period issue. */
const started = (data: IssueOpinionsPayload) => {
  const phases = data.phases.filter(
    (phase) => phase.status === 'past' || phase.status === 'ongoing',
  );
  return data.issue.kind === 'period' ? [...phases].reverse() : phases;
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
    '/issues',
  );
}
const tallyOf = (phase: EventPhaseSummary, target: string, source: SourceFilter) => {
  const own = phase.targets.find(({ name }) => name === target);
  return own ? own[source || 'all'] : undefined;
};
const humanTotal = (tally: EventTally) =>
  eventLabels.reduce((sum, label) => sum + tally.human[label], 0);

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
  const begun = phase.status === 'past' || phase.status === 'ongoing';
  return (
    <section
      className="event-phase"
      data-phase={phase.key}
      aria-label={`${windowName(phase.key)} 구간`}
    >
      <Flex justify="between" align="center" gap="2" wrap="wrap">
        <Text size="4" weight="bold">
          {windowName(phase.key)}
        </Text>
        <Badge color={phase.status === 'ongoing' ? 'jade' : 'gray'} variant="soft">
          {statusNames[phase.status]}
        </Badge>
      </Flex>
      <Text as="p" size="1" color="gray">
        {phase.rule ? range(phase.rule.from, phase.rule.to) : '앞뒤 회차가 붙어 있어 구간 없음'}
        {begun && phase.to && phase.rule?.to !== phase.to && ` (오늘 ${md(phase.to)}까지 집계)`}
      </Text>
      {!begun || !tally ? (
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
  data: IssueOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  if (!data.days.length) return <Empty>아직 집계할 날이 없습니다.</Empty>;
  const kakaoFrom = data.phases[0]?.sources.kakao.collectedFrom ?? '';
  const forumFrom = data.phases[0]?.sources.pokergosu.collectedFrom ?? '';
  const rows: HourlyDatum[] = data.days.map((day) => {
    const datum: HourlyDatum = {
      hour: day.day,
      label: `${md(day.day)}${day.phase ? ` · ${windowName(day.phase)}` : ''}`,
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
            label: windowName(phase.key),
            className: bandClasses[phase.key],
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
    if (last) bands.push({ from: first, to: last, label: '', className: 'event-band-missing' });
  }
  return (
    <>
      <HourlyPlot label="일별 여론" data={rows} daily bands={bands} />
      <Flex gap="3" wrap="wrap" mt="2" className="event-legend">
        {data.phases
          .filter((phase) => phase.from && phase.status !== 'upcoming')
          .map((phase) => (
            <Text key={phase.key} size="1" color="gray" data-phase={phase.key}>
              {windowName(phase.key)} {range(phase.from, phase.to)}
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

function Rooms({ data, source }: { data: IssueOpinionsPayload; source: SourceFilter }) {
  const phases = started(data);
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  return (
    <Tabs.Root defaultValue={phases[0]?.key}>
      <Tabs.List>
        {phases.map((phase) => (
          <Tabs.Trigger key={phase.key} value={phase.key}>
            {windowName(phase.key)}{' '}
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

/** Where the negative opinions of one window went: how many, how many clear, how many unfair. */
function negativeShare(phase: EventPhaseSummary, target: string) {
  const aspects = phase.targets.find(({ name }) => name === target)?.aspects ?? [];
  const sum = (pick: (row: (typeof aspects)[number]) => number) =>
    aspects.reduce((total, row) => total + pick(row), 0);
  const fairness = aspects.find(({ aspect }) => aspect === 'fairness');
  return {
    negative: sum((row) => row.negative),
    strong: sum((row) => row.strongNegative),
    fairness: fairness?.negative ?? 0,
    fairnessStrong: fairness?.strongNegative ?? 0,
  };
}

function Fairness({ data, target }: { data: IssueOpinionsPayload; target: string }) {
  const phases = started(data);
  if (!phases.length) return null;
  return (
    <div className="issue-fairness">
      {phases.map((phase) => {
        const share = negativeShare(phase, target);
        return (
          <div key={phase.key} className="issue-fairness-item" data-phase={phase.key}>
            <Text as="p" size="1" color="gray">
              {windowName(phase.key)} · 두 출처 합산
            </Text>
            <Text as="p" size="2">
              부정 <strong>{number(share.negative)}</strong>건 중 공정성·확률{' '}
              <strong>{number(share.fairness)}</strong>건 (
              <strong>{share.negative ? percent(share.fairness / share.negative) : '-'}</strong>)
            </Text>
            <Text as="p" size="1" color="gray">
              뚜렷한 부정 {number(share.strong)}건 중 공정성 {number(share.fairnessStrong)}건
            </Text>
          </div>
        );
      })}
    </div>
  );
}

function Aspects({ data, target }: { data: IssueOpinionsPayload; target: string }) {
  const phases = started(data);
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
  const row = (phase: EventPhaseSummary, aspect: string) =>
    phase.targets
      .find(({ name }) => name === target)
      ?.aspects.find((item) => (item.aspect ?? '') === aspect);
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
      <Table.Root style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>주제</Table.ColumnHeaderCell>
            {phases.map((phase) => (
              <Table.ColumnHeaderCell key={phase.key}>
                {windowName(phase.key)} 부정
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
  data: IssueOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  const [label, setLabel] = useState<'' | EventLabel>('');
  const [search, setSearch] = useState('');
  const phases = started(data);
  if (!phases.length) return <Empty>아직 집계할 구간이 없습니다.</Empty>;
  const words = search.trim().toLowerCase();
  const pick = (phase: EventPhaseSummary) =>
    phase.records.filter(
      (record) =>
        record.target === target &&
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
              {windowName(phase.key)} {number(pick(phase).length)}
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
            <RecordList key={`${target}:${source}:${label}:${words}`} records={pick(phase)} />
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </Flex>
  );
}

function Rules({ data }: { data: IssueOpinionsPayload }) {
  return (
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
  );
}

function Scope({ data }: { data: IssueOpinionsPayload }) {
  const { issue } = data;
  const tournament = issue.tournament;
  return (
    <Flex gap="2" wrap="wrap" align="center" className="issue-scope">
      <Badge color="iris" variant="solid">
        {issueKindNames[issue.kind]}
      </Badge>
      <Text size="2">대상 {issue.targets.join('·')}</Text>
      {tournament && (
        <Text size="2" color="gray">
          · {tournament.occurrence.name} {md(tournament.occurrence.start)}~
          {md(tournament.occurrence.end)}
          {tournament.occurrence.venue ? ` · ${tournament.occurrence.venue}` : ''}
        </Text>
      )}
      {issue.period && (
        <>
          <Text size="2" color="gray">
            · 기간 {issue.period.start} ~ {issue.period.end ?? '열림(오늘까지)'}
          </Text>
          {issue.period.keywords.length > 0 && (
            <Text size="2" color="gray">
              · 하위 키워드 {issue.period.keywords.join('·')}
            </Text>
          )}
          {issue.period.query && (
            <Text size="2" color="gray">
              · 검색어 '{issue.period.query}'
            </Text>
          )}
          <Text size="2" color="gray">
            · {issue.period.compare ? '앞 같은 길이 비교 기간 있음' : '비교 기간 없음'}
          </Text>
        </>
      )}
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
  source: SourceFilter;
}) {
  const period = data.issue.kind === 'period';
  const sourceLabel = sourceOptions.find(({ value }) => value === source)?.label;
  return (
    <Flex direction="column" gap="4">
      {data.unknownTargets.length > 0 && (
        <Callout.Root color="red">
          <Callout.Text>
            키워드 관리에 없는 대상이라 셀 수 없습니다: {data.unknownTargets.join(', ')}
          </Callout.Text>
        </Callout.Root>
      )}
      {data.unknownKeywords.length > 0 && (
        <Callout.Root color="amber">
          <Callout.Text>
            대상의 키워드 그룹에 없는 하위 키워드라 잡히지 않습니다:{' '}
            {data.unknownKeywords.join(', ')}
          </Callout.Text>
        </Callout.Root>
      )}
      <ReportSection
        card
        title={`${target} · ${period ? '이슈 기간' : '전/중/후 비교'}`}
        description={`${data.issue.description ? `${data.issue.description} · ` : ''}기준 ${data.today} · ${sourceLabel}`}
      >
        <Scope data={data} />
        <div className="event-phases" data-count={data.phases.length}>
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
        <Rules data={data} />
      </ReportSection>
      <ReportSection
        card
        title="일별 추이"
        description={`${period ? '배경색은 이슈 기간·비교 기간' : '배경색은 구간'}, 회색은 수집 전(데이터 없음)입니다. 판단 제외는 빠집니다.`}
      >
        <Daily data={data} target={target} source={source} />
      </ReportSection>
      <ReportSection
        card
        title="방별 퍼짐"
        description={`${data.issue.targets.join('·')} 의견이 처음 나온 순서입니다. 한 대화에 대상이 둘이어도 한 번만 셉니다.`}
      >
        <Rooms data={data} source={source} />
      </ReportSection>
      <ReportSection
        card
        title={period ? '부정 측면 · 공정성' : '주제별 부정'}
        description={`${target} · 두 출처 합산 · 단위: 건 · 괄호는 뚜렷한 부정`}
      >
        {period && <Fairness data={data} target={target} />}
        <Aspects data={data} target={target} />
      </ReportSection>
      <ReportSection
        card
        title="근거 목록"
        description={
          period
            ? '부정·혼합·긍정·중립 순(뚜렷한 의견과 공정성 먼저), 맨 뒤에 판단 제외까지 있습니다. 누르면 대화·글 상세로 갑니다.'
            : '부정·혼합·긍정이 먼저, 그다음 최신 순입니다. 누르면 대화·글 상세로 갑니다.'
        }
      >
        <Records data={data} target={target} source={source} />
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
  const target =
    (issue?.targets.includes(params.get('target') ?? '') ? params.get('target') : null) ||
    issue?.targets[0] ||
    '';
  const [source, setSource] = useState<SourceFilter>('');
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
      <PageHeader
        title="이슈"
        description="등록한 특정 이슈 하나를 골라 그 이슈에 대한 여론만 봅니다. 대회형은 대회 전·중·후를, 기간형은 정한 기간의 추이·퍼짐·공정성 불만·근거를 보여 줍니다."
      />
      {list.isPending ? (
        <Pending />
      ) : list.isError ? (
        <Failure error={list.error} retry={list.refetch} />
      ) : !list.data.issues.length ? (
        <Empty>수집 기간과 겹치는 등록 이슈가 없습니다.</Empty>
      ) : (
        <>
          <Flex gap="2" wrap="wrap" align="center" mb="2">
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
            <Select.Root value={target} onValueChange={(value) => update({ target: value })}>
              <Select.Trigger aria-label="대상" />
              <Select.Content>
                {(issue?.targets ?? []).map((name) => (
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
          {list.data.hidden.length > 0 && (
            <Text as="p" size="1" color="gray" mb="4">
              수집 기간(카톡 {list.data.collectedFrom.kakao}~, 포커고수{' '}
              {list.data.collectedFrom.pokergosu}~)과 하루도 겹치지 않아 숨긴 이슈{' '}
              {number(list.data.hidden.length)}개:{' '}
              {list.data.hidden.map(({ name }) => name).join(', ')}
            </Text>
          )}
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
