import type { HourlySource } from '@app/shared/monitoring/contracts/hourly';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  evidenceClassifications,
  evidenceConversations,
  forumPosts,
  nativeEvidenceReferences,
} from '../../db/schema.js';

/** One stored judgement of one target: a Kakao conversation's or a Pokergosu post's. */
export interface OpinionRow {
  source: HourlySource;
  /** Conversation or post id. */
  id: string;
  target: string;
  label: string;
  /** Korean-time day, `YYYY-MM-DD`. */
  day: string;
  /** Epoch milliseconds. */
  at: number;
  aspect: string | null;
  strength: string | null;
  /** What the judgement is about, where the classifier named it. */
  topic: string | null;
  summary: string | null;
  /** Who set the label: `human` labels replace AI ones and are never overwritten by the AI. */
  origin: string | null;
  /** The label was set before the conversation or post changed and waits for a new one. */
  stale: boolean;
  /** Kakao room id and name; null room id and '포커고수' on Pokergosu. */
  roomId: string | null;
  room: string | null;
  /** Every word the conversation or post matched, of any keyword. */
  words: string[] | null;
  /** Whether the search words appear in the conversation's messages or the post's text. */
  hit: boolean;
}

export interface OpinionRowQuery {
  from: string;
  to: string;
  labels: readonly string[];
  /** Only these keyword groups; every group when absent. */
  targets?: readonly string[];
  /** Lower-cased search words; empty matches everything. */
  q?: string;
}
type Database = Pick<NodePgDatabase, 'execute'>;
const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`,`,
  );

/**
 * Every stored judgement of a Korean-day period from both sources, shared by the keyword and
 * issue reports so they count the same records. Kakao conversations are dated by their
 * classification time; Pokergosu posts by their Korean wall-clock publish time.
 */
export async function readOpinionRows(db: Database, input: OpinionRowQuery) {
  const [kakao, forum] = await Promise.all([
    readKakaoOpinionRows(db, input),
    readForumOpinionRows(db, input),
  ]);
  return [...kakao, ...forum];
}

/** Kakao conversations' judgements, dated by their classification time. */
export async function readKakaoOpinionRows(
  db: Database,
  input: OpinionRowQuery,
): Promise<OpinionRow[]> {
  const { from, to } = input;
  const q = input.q ?? '';
  const labels = list(input.labels.length ? input.labels : ['']);
  const targets = input.targets
    ? sql`and k.target in (${list(input.targets.length ? input.targets : [''])})`
    : sql``;
  const { rows } = await db.execute<OpinionRow & Record<string, unknown>>(sql`
      select 'kakao' as source, c.source_id as id, k.target as target, k.label as label,
        to_char(k.occurred_at at time zone 'Asia/Seoul', 'YYYY-MM-DD') as day,
        (extract(epoch from k.occurred_at) * 1000)::float8 as at,
        k.body->>'aspect' as aspect, k.body->>'strength' as strength, k.body->>'topic' as topic,
        k.body->>'summary' as summary,
        k.body->>'origin' as origin, coalesce((k.body->>'stale')::boolean, false) as stale,
        r.room_id as "roomId", c.detail->'conversation'->>'room' as room,
        array(select jsonb_object_keys(coalesce(c.detail->'conversation'->'keywords', '{}'::jsonb)))
          as words,
        ${q} = '' or exists (
          select 1 from jsonb_array_elements(coalesce(c.detail->'messages', '[]'::jsonb)) m
          where position(${q} in lower(m->>'text')) > 0
        ) as hit
      from ${evidenceClassifications} k
      join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
      left join ${nativeEvidenceReferences} r on r.conversation_pk = c.pk
      where k.occurred_at >= (${from}::date::timestamp at time zone 'Asia/Seoul')
        and k.occurred_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Seoul')
        and k.label in (${labels}) ${targets}`);
  return rows.map((row) => ({ ...row, at: Number(row.at) }));
}

/** Pokergosu posts' judgements, dated by their Korean wall-clock publish time. */
export async function readForumOpinionRows(
  db: Database,
  input: OpinionRowQuery,
): Promise<OpinionRow[]> {
  const { from, to } = input;
  const q = input.q ?? '';
  const labels = list(input.labels.length ? input.labels : ['']);
  const targets = input.targets
    ? sql`and e->>'target' in (${list(input.targets.length ? input.targets : [''])})`
    : sql``;
  const { rows } = await db.execute<OpinionRow & Record<string, unknown>>(sql`
      select 'pokergosu' as source, p.source_id as id, e->>'target' as target,
        e->>'label' as label, to_char(p.published, 'YYYY-MM-DD') as day,
        (extract(epoch from p.published at time zone 'Asia/Seoul') * 1000)::float8 as at,
        e->>'aspect' as aspect, e->>'strength' as strength, e->>'topic' as topic,
        e->>'summary' as summary,
        e->>'origin' as origin, coalesce((e->>'stale')::boolean, false) as stale,
        null as "roomId", '포커고수' as room,
        array(select jsonb_array_elements_text(p.keywords)) as words,
        ${q} = '' or position(${q} in lower(p.search_text)) > 0 as hit
      from (
        -- Pokergosu prints Korean wall-clock time.
        select f.source_id, f.evaluations, f.keywords, f.search_text,
          replace(f.detail->'post'->>'publishedAt', '.', '-')::timestamp as published
        from ${forumPosts} f
        where f.evaluations is not null
          and f.detail->'post'->>'publishedAt' ~ '^\\d{4}\\.\\d{2}\\.\\d{2} \\d{2}:\\d{2}:\\d{2}$'
      ) p, jsonb_array_elements(p.evaluations) e
      where p.published >= ${from}::date::timestamp
        and p.published < (${to}::date + 1)::timestamp
        and e->>'label' in (${labels}) ${targets}`);
  return rows.map((row) => ({ ...row, at: Number(row.at) }));
}
