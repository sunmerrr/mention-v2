import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import {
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
import { type ReactNode, useMemo, useState } from 'react';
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

/** Days of a window with collected data for the chosen source(s): the divisor of a daily mean. */
function dataDays(data: IssueOpinionsPayload, key: IssueWindowKey, source: SourceFilter) {
  return data.days.filter(
    (day) =>
      day.phase === key &&
      ((source !== 'pokergosu' && (day.messages ?? 0) > 0) ||
        (source !== 'kakao' && (day.forumPosts ?? 0) > 0)),
  ).length;
}
const perDay = (count: number, days: number) => (days ? count / days : null);
const change = (now: number | null, before: number | null) =>
  now === null || before === null
    ? null
    : before === 0
      ? now > 0
        ? '새로 생김'
        : '변화 없음'
      : `${now >= before ? '+' : ''}${(((now - before) / before) * 100).toFixed(0)}%`;
const signed = (value: number) => `${value >= 0 ? '+' : ''}${decimal(value)}`;
const aspectName = (aspect: string | null) =>
  aspect && aspect in opinionAspectNames
    ? opinionAspectNames[aspect as OpinionAspect]
    : '주제 미지정';
const negatives = (phase: EventPhaseSummary, target: string) => {
  const aspects = phase.targets.find(({ name }) => name === target)?.aspects ?? [];
  const fairness = aspects.find(({ aspect }) => aspect === 'fairness');
  return {
    aspects,
    total: aspects.reduce((sum, row) => sum + row.negative, 0),
    strong: aspects.reduce((sum, row) => sum + row.strongNegative, 0),
    fairness: fairness?.negative ?? 0,
  };
};

/** The coverage caveats of one window, each in a few words; empty when there are none. */
function caveats(data: IssueOpinionsPayload, phase: EventPhaseSummary, source: SourceFilter) {
  const notes: string[] = [];
  for (const own of ['kakao', 'pokergosu'] as const) {
    if (source && source !== own) continue;
    const info = phase.sources[own];
    const window = info.window;
    if (!window || window.status === 'upcoming') continue;
    if (window.missingDays > 0)
      notes.push(
        `${sourceNames[own]} 수집 시작(${md(info.collectedFrom)}) 전 ${window.missingDays}일 데이터 없음`,
      );
    const silent = data.days.filter(
      (day) => day.phase === phase.key && (own === 'kakao' ? day.messages : day.forumPosts) === 0,
    );
    if (silent.length)
      notes.push(
        `${sourceNames[own]} 0건인 날(수집 끊김 추정) ${silent.map(({ day }) => md(day)).join(', ')}`,
      );
    if (info.uncounted)
      notes.push(`${sourceNames[own]} 수집 전 날짜 기록 ${info.uncounted}건 제외`);
  }
  if (phase.gaps.length && source !== 'pokergosu')
    notes.push(`카톡 연결 재시작 ${phase.gaps.length}회 — 그 무렵 메시지 누락 가능`);
  return notes;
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

type Line = { key: string; text: ReactNode };

function tournamentLines(data: IssueOpinionsPayload, target: string, source: SourceFilter) {
  const lines: Line[] = [];
  const begun = data.phases.filter((p) => p.status === 'past' || p.status === 'ongoing');
  const current = begun.at(-1);
  const previous = begun.at(-2);
  if (current) {
    const tally = tallyOf(current, target, source);
    const days = dataDays(data, current.key, source);
    const now = perDay(tally?.counts.negative ?? 0, days);
    if (previous) {
      const before = perDay(
        tallyOf(previous, target, source)?.counts.negative ?? 0,
        dataDays(data, previous.key, source),
      );
      lines.push({
        key: 'mean',
        text: `${windowName(current.key)} 구간 하루 평균 부정 ${now === null ? '-' : decimal(now)}건 — ${windowName(previous.key)}(${before === null ? '-' : decimal(before)}건) 대비 ${change(now, before) ?? '-'}`,
      });
    } else
      lines.push({
        key: 'mean',
        text: `${windowName(current.key)} 구간 하루 평균 부정 ${now === null ? '-' : decimal(now)}건 · 의견 ${number(tally?.opinions ?? 0)}건 중 부정 ${tally?.opinions ? percent((tally.counts.negative ?? 0) / tally.opinions) : '-'}`,
      });
    const own = negatives(current, target);
    if (previous) {
      const then = negatives(previous, target);
      const daysNow = dataDays(data, current.key, '') || 1;
      const daysThen = dataDays(data, previous.key, '') || 1;
      const rise = own.aspects
        .map((row) => ({
          aspect: row.aspect,
          delta:
            row.negative / daysNow -
            (then.aspects.find((item) => item.aspect === row.aspect)?.negative ?? 0) / daysThen,
        }))
        .sort((a, b) => b.delta - a.delta)[0];
      if (rise && rise.delta > 0)
        lines.push({
          key: 'aspect',
          text: `가장 많이 늘어난 불만 측면: ${aspectName(rise.aspect)}(하루 ${signed(rise.delta)}건)`,
        });
    } else if (own.aspects[0])
      lines.push({
        key: 'aspect',
        text: `가장 많은 불만 측면: ${aspectName(own.aspects[0].aspect)} ${number(own.aspects[0].negative)}건(부정의 ${own.total ? percent(own.aspects[0].negative / own.total) : '-'})`,
      });
    const rooms = current.rooms.filter((room) => !source || room.source === source).slice(0, 3);
    if (rooms[0])
      lines.push({
        key: 'rooms',
        text: `처음 나온 방: ${rooms[0].room}(${time(rooms[0].firstAt)})${
          rooms.length > 1
            ? `, 이어서 ${rooms
                .slice(1)
                .map(({ room }) => room)
                .join('·')}`
            : ''
        }`,
      });
  }
  const waiting = data.phases.filter((p) => p.status === 'upcoming' && p.rule?.from);
  if (waiting.length)
    lines.push({
      key: 'upcoming',
      text: waiting
        .map((p) => `${windowName(p.key)}: ${md(p.rule?.from as string)}부터 집계`)
        .join(' · '),
    });
  return lines;
}

function periodLines(data: IssueOpinionsPayload, target: string, source: SourceFilter) {
  const lines: Line[] = [];
  const period = data.phases.find(({ key }) => key === 'period');
  const baseline = data.phases.find(({ key }) => key === 'baseline');
  if (!period || period.status === 'upcoming' || period.status === 'none') {
    if (period?.rule?.from)
      lines.push({ key: 'upcoming', text: `이슈 기간: ${md(period.rule.from)}부터 집계` });
    return lines;
  }
  const tally = tallyOf(period, target, source);
  const negative = tally?.counts.negative ?? 0;
  lines.push({
    key: 'total',
    text: `${range(period.from, period.to)} ${period.days}일 합계: 의견 ${number(tally?.opinions ?? 0)}건, 부정 ${number(negative)}건(${tally?.opinions ? percent(negative / tally.opinions) : '-'})`,
  });
  if (baseline && (baseline.status === 'past' || baseline.status === 'ongoing')) {
    const now = perDay(negative, dataDays(data, 'period', source));
    const before = perDay(
      tallyOf(baseline, target, source)?.counts.negative ?? 0,
      dataDays(data, 'baseline', source),
    );
    lines.push({
      key: 'compare',
      text: `비교 기간(${range(baseline.from, baseline.to)}) 대비 하루 부정 ${before === null ? '-' : decimal(before)} → ${now === null ? '-' : decimal(now)}건 (${change(now, before) ?? '-'})`,
    });
  }
  const own = negatives(period, target);
  lines.push({
    key: 'fairness',
    text: `부정 중 공정성·확률 ${number(own.fairness)}건(${own.total ? percent(own.fairness / own.total) : '-'}) · 뚜렷한 부정 ${number(own.strong)}건 (두 출처)`,
  });
  const rooms = [...period.rooms]
    .filter((room) => !source || room.source === source)
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);
  if (rooms.length)
    lines.push({
      key: 'rooms',
      text: `상위 방: ${rooms.map(({ room, total }) => `${room} ${number(total)}건`).join(' · ')}`,
    });
  // Records come sorted: negative first, those whose summary names a sub-keyword first.
  const strongest = period.records.find(
    (record) =>
      record.target === target &&
      record.label === 'negative' &&
      (!source || record.source === source),
  );
  if (strongest)
    lines.push({
      key: 'evidence',
      text: (
        <>
          가장 강한 근거:{' '}
          <Link to={detailHref(strongest)}>"{strongest.summary || '요지 없음'}"</Link> —{' '}
          {strongest.room || sourceNames[strongest.source]} · {time(strongest.at)}
        </>
      ),
    });
  return lines;
}

function Briefing({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  const lines =
    data.issue.kind === 'period'
      ? periodLines(data, target, source)
      : tournamentLines(data, target, source);
  const main =
    data.issue.kind === 'period'
      ? data.phases.find(({ key }) => key === 'period')
      : data.phases.filter((p) => p.status === 'past' || p.status === 'ongoing').at(-1);
  const tally = main && tallyOf(main, target, source);
  return (
    <section className="issue-briefing" aria-label="브리핑">
      <Flex justify="between" align="baseline" gap="2" wrap="wrap">
        <Text size="3" weight="bold">
          브리핑 · {target}
        </Text>
        <Text size="1" color="gray">
          {sourceOptions.find(({ value }) => value === source)?.label} · 기준 {md(data.today)}
        </Text>
      </Flex>
      {lines.length ? (
        <ul>
          {lines.map((line) => (
            <li key={line.key}>{line.text}</li>
          ))}
        </ul>
      ) : (
        <Text as="p" size="2" color="gray">
          아직 집계할 구간이 없습니다.
        </Text>
      )}
      {main && tally && main.status !== 'upcoming' && (
        <Text as="p" size="1" color="gray">
          {windowName(main.key)} 판정 완료율{' '}
          {tally.completion === null ? '-' : percent(tally.completion)} (사람 판정{' '}
          {number(humanTotal(tally))}건)
          {(['kakao', 'pokergosu'] as const)
            .filter((own) => !source || source === own)
            .map(
              (own) =>
                ` · ${sourceNames[own]} 수집 ${main.sources[own].collectedDays}/${main.sources[own].window?.days ?? 0}일`,
            )
            .join('')}
          <Caveat notes={caveats(data, main, source)} />
        </Text>
      )}
    </section>
  );
}

/** Targets × windows in one table; every number appears once on the page. */
function PhaseTable({ data, source }: { data: IssueOpinionsPayload; source: SourceFilter }) {
  return (
    <div className="event-table-scroll">
      <Table.Root size="1" style={{ whiteSpace: 'nowrap' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>대상 · 구간</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>의견</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>하루 평균</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>부정 비율</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>판정 완료율</Table.ColumnHeaderCell>
            {source !== 'pokergosu' && (
              <Table.ColumnHeaderCell>메시지 1만 건당</Table.ColumnHeaderCell>
            )}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {data.issue.targets.flatMap((target) =>
            data.phases.map((phase) => {
              const head = (
                <Table.RowHeaderCell>
                  {data.issue.targets.length > 1 && `${target} · `}
                  {windowName(phase.key)}{' '}
                  <Text size="1" color="gray">
                    {phase.from ? range(phase.from, phase.to) : ''}
                  </Text>
                  <Caveat notes={caveats(data, phase, source)} />
                </Table.RowHeaderCell>
              );
              const tally = tallyOf(phase, target, source);
              if (phase.status === 'upcoming' || phase.status === 'none' || !tally)
                return (
                  <Table.Row key={`${target}:${phase.key}`} data-phase={phase.key}>
                    {head}
                    <Table.Cell colSpan={source !== 'pokergosu' ? 5 : 4}>
                      <Text size="1" color="gray">
                        {phase.status === 'upcoming' && phase.rule?.from
                          ? `${md(phase.rule.from)}부터 집계`
                          : statusNames[phase.status]}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                );
              const own = phase.targets.find(({ name }) => name === target);
              const mean = perDay(tally.opinions, dataDays(data, phase.key, source));
              return (
                <Table.Row key={`${target}:${phase.key}`} data-phase={phase.key}>
                  {head}
                  <Table.Cell>{number(tally.opinions)}</Table.Cell>
                  <Table.Cell>{mean === null ? '-' : decimal(mean)}</Table.Cell>
                  <Table.Cell>
                    {tally.opinions ? percent(tally.counts.negative / tally.opinions) : '-'}
                  </Table.Cell>
                  <Table.Cell>
                    {tally.completion === null ? '-' : percent(tally.completion)}
                  </Table.Cell>
                  {source !== 'pokergosu' && (
                    <Table.Cell>
                      {own?.per10kMessages == null ? '-' : decimal(own.per10kMessages)}
                    </Table.Cell>
                  )}
                </Table.Row>
              );
            }),
          )}
        </Table.Body>
      </Table.Root>
    </div>
  );
}

function Rules({ data, source }: { data: IssueOpinionsPayload; source: SourceFilter }) {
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

/** The ten records at the top of the issue's main window; the full list stays folded. */
function Evidence({
  data,
  target,
  source,
}: {
  data: IssueOpinionsPayload;
  target: string;
  source: SourceFilter;
}) {
  const main = started(data)[0];
  const top = (main?.records ?? [])
    .filter((record) => record.target === target && (!source || record.source === source))
    .slice(0, 10);
  return (
    <Flex direction="column" gap="2">
      {top.length ? (
        <RecordList key={`${target}:${source}`} records={top} />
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
  source: SourceFilter;
}) {
  const period = data.issue.kind === 'period';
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
        <PhaseTable data={data} source={source} />
        <Rules data={data} source={source} />
      </ReportSection>
      <ReportSection card title="일별 추이">
        <Daily data={data} target={target} source={source} />
      </ReportSection>
      <ReportSection card title="어느 방에서 나왔나">
        <Rooms data={data} source={source} />
      </ReportSection>
      <ReportSection card title={period ? '부정 측면 · 공정성' : '주제별 부정'}>
        <Aspects data={data} target={target} />
      </ReportSection>
      <ReportSection card title="근거 목록">
        <Evidence data={data} target={target} source={source} />
      </ReportSection>
    </Flex>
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

function RoomTable({ rooms, offset }: { rooms: EventPhaseSummary['rooms']; offset: number }) {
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
          {rooms.map((room, index) => (
            <Table.Row key={`${room.source}:${room.roomId ?? room.room}`}>
              <Table.Cell>{offset + index + 1}</Table.Cell>
              <Table.RowHeaderCell>
                {room.room}
                {room.source === 'pokergosu' ? '' : ' (카톡)'}
              </Table.RowHeaderCell>
              <Table.Cell>{time(room.firstAt)}</Table.Cell>
              <Table.Cell>{number(room.total)}</Table.Cell>
              <Table.Cell>{number(room.negative)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </div>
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
              <>
                <RoomTable rooms={rooms.slice(0, 10)} offset={0} />
                {rooms.length > 10 && (
                  <Disclosure title={`나머지 ${number(rooms.length - 10)}곳`}>
                    <RoomTable rooms={rooms.slice(10)} offset={10} />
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
      <PageHeader title="이슈" description="특정 이슈를 골라 전·중·후 흐름과 근거를 봅니다." />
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
