import { shiftDay } from '@app/shared/monitoring/contracts/issues';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { forumPosts, intakeGaps, kakaoMessages, monitoringRooms } from '../../db/schema.js';
import {
  type OpinionRow,
  type OpinionRowQuery,
  readForumOpinionRows,
  readKakaoOpinionRows,
} from './opinion-rows.js';

/** One stored judgement of one target, from any source. */
export type IssueRow = Omit<OpinionRow, 'source'> & { source: string };

/**
 * How the issues report reads one source. The report only walks a list of these, so a new
 * source is a new reader plus an entry in the issue settings' `sources`.
 */
export interface IssueSourceReader {
  /** Matches an `id` of the issue settings' `sources`. */
  id: string;
  /** Judgements of the period, dated by the source's own Korean day. */
  rows(input: OpinionRowQuery): Promise<IssueRow[]>;
  /** Everything the source collected per Korean day (judged or not): the volume. */
  volume(from: string, to: string): Promise<Map<string, number>>;
  /** Collection breaks the source recorded, if it records any. */
  gaps?(from: string, to: string): Promise<{ at: number; reason: string }[]>;
}

const dayStart = (day: string) => Date.parse(`${day}T00:00:00+09:00`);
type Database = Pick<NodePgDatabase, 'execute'>;

/** Kakao: classified conversations; volume is every message outside excluded rooms. */
export function kakaoReader(db: Database): IssueSourceReader {
  return {
    id: 'kakao',
    rows: (input) => readKakaoOpinionRows(db, input),
    async volume(from, to) {
      const start = dayStart(from),
        end = dayStart(shiftDay(to, 1));
      // Whole-day integer arithmetic (Korea has no daylight saving) keeps this one cheap scan.
      const { rows } = await db.execute<{ day: string; count: string }>(sql`
        select to_char(date '1970-01-01' + x.d::int, 'YYYY-MM-DD') as day, count(*) as count
        from (
          select ((k.body->>'sortAt')::bigint + 32400000) / 86400000 as d
          from ${kakaoMessages} k
          where (k.body->>'sortAt')::bigint >= ${start} and (k.body->>'sortAt')::bigint < ${end}
            and not exists (
              select 1 from ${monitoringRooms} r where r.room_id = k.room_id and r.excluded
            )
        ) x
        group by x.d`);
      return new Map(rows.map(({ day, count }) => [day, Number(count)]));
    },
    async gaps(from, to) {
      const { rows } = await db.execute<{ at: number; reason: string }>(sql`
        select (extract(epoch from g.created_at) * 1000)::float8 as at, g.reason
        from ${intakeGaps} g
        where g.created_at >= ${new Date(dayStart(from)).toISOString()}::timestamptz
          and g.created_at < ${new Date(dayStart(shiftDay(to, 1))).toISOString()}::timestamptz
        order by g.created_at`);
      return rows.map(({ at, reason }) => ({ at: Number(at), reason }));
    },
  };
}

/** Pokergosu: judged posts; volume is every captured post with a publish time. */
export function forumReader(db: Database): IssueSourceReader {
  return {
    id: 'pokergosu',
    rows: (input) => readForumOpinionRows(db, input),
    async volume(from, to) {
      const { rows } = await db.execute<{ day: string; count: string }>(sql`
        select to_char(p.published, 'YYYY-MM-DD') as day, count(*) as count
        from (
          select replace(f.detail->'post'->>'publishedAt', '.', '-')::timestamp as published
          from ${forumPosts} f
          where f.detail->'post'->>'publishedAt' ~ '^\\d{4}\\.\\d{2}\\.\\d{2} \\d{2}:\\d{2}:\\d{2}$'
        ) p
        where p.published >= ${from}::date::timestamp and p.published < (${to}::date + 1)::timestamp
        group by 1`);
      return new Map(rows.map(({ day, count }) => [day, Number(count)]));
    },
  };
}

export const ISSUE_SOURCE_READERS = Symbol('ISSUE_SOURCE_READERS');
export const defaultIssueSourceReaders = (db: Database) => [kakaoReader(db), forumReader(db)];
