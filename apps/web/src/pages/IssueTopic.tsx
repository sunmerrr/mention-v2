import type { EventRecord, IssueOpinionsPayload } from '@app/shared/monitoring/contracts/issues';
import {
  dayRange,
  formatCount,
  koreanClock,
  monthDay,
  recordPath,
  topicReport,
  windowName,
} from '@app/shared/monitoring/domain/issue-report';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { relatedHref } from '../navigation';

const number = formatCount;
const FIRST_VOICES = 8;

/** The places of a source in words: rooms are counted, forum posts are the records themselves. */
const spreadText = (spread: { short: string; places: number; records: number }[]) =>
  spread
    .map(({ short, places, records }) =>
      places > 1 && places < records
        ? `${short} ${number(places)}곳 ${number(records)}건`
        : `${short} ${number(records)}건`,
    )
    .join(' · ');

function Voice({ data, record }: { data: IssueOpinionsPayload; record: EventRecord }) {
  return (
    <li>
      <span className="issue-topic-strength" data-strength={record.strength ?? 'light'}>
        {record.strength === 'strong' ? '뚜렷' : '가벼움'}
      </span>
      <span>
        <Link to={relatedHref(recordPath(data.sources, record), '/issues')}>
          {record.summary || '요지 없음 — 눌러서 원문 보기'}
        </Link>
        <small>
          {' '}
          — {record.room || record.source} · {koreanClock(record.at)}
        </small>
      </span>
    </li>
  );
}

/**
 * One topic of one target as a one-page report: what it is in numbers, a few sentences on how it
 * went, each day, where it spread in order, and what was said with links to the evidence.
 */
export function IssueTopic({
  data,
  target,
  topic,
  back,
}: {
  data: IssueOpinionsPayload;
  target: string;
  topic: string;
  back: string;
}) {
  const [all, setAll] = useState(false);
  const report = topicReport(data, target, topic);
  if (!report)
    return (
      <div className="issue-topic-page">
        <Link to={back}>← 이슈 브리핑</Link>
        <article className="issue-topic">
          <section>
            {target} · {topic}: 이 구간에 이 주제의 부정 판정이 없습니다.
          </section>
        </article>
      </div>
    );
  const dayMax = Math.max(1, ...report.days.map(({ negative }) => negative));
  const placeMax = Math.max(1, ...report.places.map(({ records }) => records));
  const voices = all ? report.records : report.records.slice(0, FIRST_VOICES);
  return (
    <div className="issue-topic-page">
      <Link to={back}>← 이슈 브리핑</Link>
      <article className="issue-topic" aria-label={`${report.target} ${report.topic} 보고`}>
        <div className="issue-topic-lead">
          <header>
            <h2>
              {report.target} · {report.topic}
            </h2>
            <p className="issue-topic-meta">
              {data.issue.name} · {windowName(report.phase)} 구간 {dayRange(report.from, report.to)}{' '}
              · {koreanClock(data.readAt)} 기준
            </p>
          </header>
          <dl className="issue-topic-stats">
            <div>
              <dt>부정</dt>
              <dd>
                <b data-tone="negative">{number(report.negative)}건</b>{' '}
                <small>뚜렷 {number(report.strong)}</small>
              </dd>
            </div>
            <div>
              <dt>오늘 ({monthDay(data.today)})</dt>
              <dd>
                <b>{number(report.today)}건</b> <small>전날 {number(report.yesterday)}건</small>
              </dd>
            </div>
            <div>
              <dt>나온 곳</dt>
              <dd>{spreadText(report.spread)}</dd>
            </div>
            <div>
              <dt>처음</dt>
              <dd>{koreanClock(report.firstAt)}</dd>
            </div>
          </dl>
          <ul className="issue-topic-summary">
            {report.summary.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <section>
          <h3>
            날짜별 부정
            <span className="issue-focus-legend">
              <i data-key="strong" /> 뚜렷한 부정 <i data-key="light" /> 가벼운 부정
            </span>
          </h3>
          {report.days.map((day) => (
            <div className="issue-topic-row" key={day.day}>
              <span>{monthDay(day.day)}</span>
              <span className="issue-focus-track">
                <span
                  className="issue-focus-bar"
                  style={{ width: `${(day.negative / dayMax) * 100}%` }}
                  hidden={day.negative === 0}
                >
                  <i data-key="strong" style={{ flexGrow: day.strong }} />
                  <i data-key="light" style={{ flexGrow: day.negative - day.strong }} />
                </span>
              </span>
              <span className="issue-focus-value">
                {number(day.negative)}건<small> (뚜렷 {number(day.strong)})</small>
              </span>
            </div>
          ))}
        </section>
        <section>
          <h3>퍼진 순서</h3>
          {report.places.map((place, index) => (
            <div className="issue-topic-row" data-wide key={`${place.source}:${place.name}`}>
              <span>
                {index + 1}. {place.name}
                <small> {koreanClock(place.firstAt)}</small>
              </span>
              <span className="issue-focus-track">
                <span
                  className="issue-focus-bar"
                  style={{ width: `${(place.records / placeMax) * 100}%` }}
                >
                  <i data-key="any" style={{ flexGrow: 1 }} />
                </span>
              </span>
              <span className="issue-focus-value">{number(place.records)}건</span>
            </div>
          ))}
        </section>
        <section>
          <h3>무슨 말이 나왔나</h3>
          <ul className="issue-topic-voices">
            {voices.map((record) => (
              <Voice data={data} record={record} key={`${record.source}:${record.id}`} />
            ))}
          </ul>
          {!all && report.records.length > FIRST_VOICES && (
            <button type="button" className="issue-topic-more" onClick={() => setAll(true)}>
              나머지 {number(report.records.length - FIRST_VOICES)}건 보기
            </button>
          )}
        </section>
        {report.mixed.length > 0 && (
          <section>
            <h3>반박이 섞인 대화 {number(report.mixed.length)}건</h3>
            <ul className="issue-topic-voices">
              {report.mixed.map((record) => (
                <Voice data={data} record={record} key={`${record.source}:${record.id}`} />
              ))}
            </ul>
          </section>
        )}
        <p className="issue-topic-foot">
          주제는 분류할 때 붙인 이름입니다. 주제가 붙은 판정만 세며, 요지를 누르면 원문으로 갑니다.
        </p>
      </article>
    </div>
  );
}
