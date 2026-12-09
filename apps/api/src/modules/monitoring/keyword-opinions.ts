import { type HourlySource, hourlyLabels } from '@app/shared/monitoring/contracts/hourly';
import type {
  KeywordOpinionPerson,
  KeywordOpinionRecord,
  KeywordOpinionsPayload,
  RelatedKeyword,
} from '@app/shared/monitoring/contracts/keyword-opinions';
import { type KeywordPolicy, policyMatcher } from '@app/shared/monitoring/contracts/keyword-policy';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import {
  evidenceClassifications,
  evidenceConversations,
  forumPosts,
  kakaoMessages,
  nativeEvidenceReferences,
} from '../../db/schema.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';
import { KeywordSettingsRepository } from '../settings/keyword-settings.repository.js';

type Row = Omit<KeywordOpinionRecord, 'words'> & {
  target: string;
  /** Every word the conversation or post matched, of any keyword. */
  words: string[] | null;
  /** Whether the search words appear in the conversation's messages or the post's text. */
  hit: boolean;
} & Record<string, unknown>;
const stances = new Set(['positive', 'negative', 'mixed']);

/**
 * Every opinion of a period, so one keyword can be read as a whole: its stances over the days,
 * what they are about, and which keywords come up in the same conversations and posts. A
 * sub-keyword or search words narrow it to the conversations and posts that carry them.
 */
@Injectable()
export class KeywordOpinions {
  constructor(
    @Inject(EvidenceRepository) private readonly evidence: Pick<EvidenceRepository, 'db'>,
    @Inject(KeywordSettingsRepository)
    private readonly settings: Pick<KeywordSettingsRepository, 'policy'>,
  ) {}
  async read(input: {
    from: string;
    to: string;
    target?: string;
    sub?: string;
    q?: string;
  }): Promise<KeywordOpinionsPayload> {
    const { from, to } = input;
    const sub = input.sub?.trim() ?? '';
    const q = input.q?.trim().toLowerCase() ?? '';
    const labels = sql.join(
      hourlyLabels.map((label) => sql`${label}`),
      sql`,`,
    );
    const [{ rows }, { policy }] = await Promise.all([
      this.evidence.db.execute<Row>(
        sql`
      select 'kakao' as source, c.source_id as id, k.target as target, k.label as label,
        to_char(k.occurred_at at time zone 'Asia/Seoul', 'YYYY-MM-DD') as day,
        (extract(epoch from k.occurred_at) * 1000)::float8 as at,
        k.body->>'aspect' as aspect, k.body->>'strength' as strength, k.body->>'summary' as summary,
        array(select jsonb_object_keys(coalesce(c.detail->'conversation'->'keywords', '{}'::jsonb)))
          as words,
        ${q} = '' or exists (
          select 1 from jsonb_array_elements(coalesce(c.detail->'messages', '[]'::jsonb)) m
          where position(${q} in lower(m->>'text')) > 0
        ) as hit
      from ${evidenceClassifications} k
      join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
      where k.occurred_at >= (${from}::date::timestamp at time zone 'Asia/Seoul')
        and k.occurred_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Seoul')
        and k.label in (${labels})
      union all
      select 'pokergosu' as source, p.source_id as id, e->>'target' as target,
        e->>'label' as label, to_char(p.published, 'YYYY-MM-DD') as day,
        (extract(epoch from p.published at time zone 'Asia/Seoul') * 1000)::float8 as at,
        e->>'aspect' as aspect, e->>'strength' as strength, e->>'summary' as summary,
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
        and e->>'label' in (${labels})`,
      ),
      this.settings.policy(),
    ]);
    const totals = new Map<string, number>();
    for (const { target } of rows) totals.set(target, (totals.get(target) ?? 0) + 1);
    const targets = [...totals]
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko'));
    // A keyword asked for stays chosen even in a quiet period, so the page can say it was quiet.
    const target = input.target || targets[0]?.name || '';
    // Sub-keywords are the words the keyword settings group under the chosen keyword.
    const own = new Set(policy.keyword_groups.find(({ name }) => name === target)?.keywords ?? []);
    const ownWords = (row: Row) => (row.words ?? []).filter((word) => own.has(word));
    const all = rows.filter((row) => row.target === target);
    const subCounts = new Map([...own].map((word) => [word, 0]));
    for (const row of all)
      for (const word of ownWords(row)) subCounts.set(word, (subCounts.get(word) ?? 0) + 1);
    const chosen = all.filter((row) => row.hit && (!sub || ownWords(row).includes(sub)));
    const doc = ({ source, id }: { source: HourlySource; id: string }) => `${source}:${id}`;
    const shared = new Set(chosen.map(doc));
    const related = new Map<string, RelatedKeyword>();
    for (const row of rows) {
      if (row.target === target || !shared.has(doc(row))) continue;
      const entry = related.get(row.target) ?? {
        name: row.target,
        together: 0,
        positive: 0,
        negative: 0,
        other: 0,
      };
      entry.together += 1;
      if (row.label === 'positive' || row.label === 'negative') entry[row.label] += 1;
      else entry.other += 1;
      related.set(row.target, entry);
    }
    const { people, byRecord } = await this.people(chosen, target, policy);
    return {
      from,
      to,
      target,
      sub,
      q: input.q?.trim() ?? '',
      targets,
      subKeywords: [...subCounts]
        .map(([name, total]) => ({ name, total }))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko')),
      unfiltered: all.length,
      records: chosen
        .map((row) => ({
          source: row.source,
          id: row.id,
          day: row.day,
          at: Number(row.at),
          label: row.label,
          aspect: row.aspect ?? null,
          strength: row.strength ?? null,
          summary: stances.has(row.label) ? (row.summary ?? null) : null,
          words: ownWords(row),
          people: byRecord.get(doc(row)) ?? [],
        }))
        .sort((a, b) => b.at - a.at),
      people: [...people.values()],
      related: [...related.values()].sort(
        (a, b) => b.together - a.together || a.name.localeCompare(b.name, 'ko'),
      ),
    };
  }

  /**
   * Who voiced each record's opinion. When an AI verdict named the messages, post or comments it
   * rests on, their writers; otherwise who wrote the target's keyword: the Kakao members whose
   * keyword lines started the conversation, and the Pokergosu post author and commenters whose
   * own text names it.
   */
  private async people(
    records: readonly Pick<Row, 'source' | 'id'>[],
    target: string,
    policy: KeywordPolicy,
  ) {
    const people = new Map<string, KeywordOpinionPerson>();
    const byRecord = new Map<string, string[]>();
    const add = (record: string, person: KeywordOpinionPerson) => {
      people.set(person.key, person);
      const keys = byRecord.get(record) ?? [];
      if (!keys.includes(person.key)) keys.push(person.key);
      byRecord.set(record, keys);
    };
    const ids = (source: HourlySource) =>
      records.filter((record) => record.source === source).map(({ id }) => id);
    const kakaoIds = ids('kakao'),
      forumIds = ids('pokergosu');
    const kakao = policyMatcher(policy, 'kakao'),
      forum = policyMatcher(policy, 'pokergosu');
    if (kakaoIds.length) {
      const { rows } = await this.evidence.db.execute<{
        id: string;
        room_id: string;
        room: string | null;
        text: string | null;
        author_id: string | null;
        name: string | null;
        cited: boolean;
      }>(sql`
        select c.source_id as id, r.room_id, c.detail->'conversation'->>'room' as room,
          k.body->>'text' as text, k.body->>'authorId' as author_id,
          k.body->>'authorName' as name, jsonb_array_length(e.ids) > 0 as cited
        from ${evidenceConversations} c
        join ${nativeEvidenceReferences} r on r.conversation_pk = c.pk
        cross join lateral (
          select coalesce((
            select l.body->'evidence' from ${evidenceClassifications} l
            where l.conversation_pk = c.pk and l.target = ${target}
              and jsonb_typeof(l.body->'evidence') = 'array'
          ), '[]'::jsonb) as ids
        ) e
        cross join lateral jsonb_array_elements(coalesce(c.detail->'messages', '[]'::jsonb)) m
        join ${kakaoMessages} k on k.room_id = r.room_id and k.log_id = m->>'id'
        where c.source_id in (${sql.join(
          kakaoIds.map((id) => sql`${id}`),
          sql`,`,
        )})
          and (case when jsonb_array_length(e.ids) > 0
            then e.ids @> jsonb_build_array(jsonb_build_object('id', m->>'id'))
            else (m->>'anchor')::boolean end)
        order by (k.body->>'sortAt')::bigint`);
      for (const row of rows)
        if (row.author_id && (row.cited || kakao(row.text ?? '').targets.includes(target)))
          add(`kakao:${row.id}`, {
            key: `kakao:${row.room_id}:${row.author_id}`,
            source: 'kakao',
            name: row.name || '이름 없음',
            room: row.room,
          });
    }
    if (forumIds.length) {
      const { rows } = await this.evidence.db.execute<{
        id: string;
        author: string | null;
        own: string;
        comments: { id?: string; author?: string; text?: string }[] | null;
        cited: string[] | null;
      }>(sql`
        select f.source_id as id, f.detail->'post'->>'author' as author,
          concat_ws(E'\n', f.detail->'post'->>'title', f.detail->>'body') as own,
          f.detail->'comments' as comments,
          (select jsonb_agg(x->>'id')
            from jsonb_array_elements(coalesce(f.evaluations, f.detail->'evaluations', '[]'::jsonb)) v
            cross join lateral jsonb_array_elements(coalesce(v->'evidence', '[]'::jsonb)) x
            where v->>'target' = ${target}) as cited
        from ${forumPosts} f
        where f.source_id in (${sql.join(
          forumIds.map((id) => sql`${id}`),
          sql`,`,
        )})`);
      const person = (name: string): KeywordOpinionPerson => ({
        key: `pokergosu:${name}`,
        source: 'pokergosu',
        name,
        room: null,
      });
      for (const row of rows) {
        if (row.cited?.length) {
          const cited = new Set(row.cited);
          const voices = [
            ...(cited.has(row.id) && row.author ? [row.author] : []),
            ...(row.comments ?? []).flatMap((comment) =>
              comment.id && cited.has(comment.id) && comment.author ? [comment.author] : [],
            ),
          ];
          if (voices.length) {
            for (const name of voices) add(`pokergosu:${row.id}`, person(name));
            continue;
          }
        }
        const writers = [
          ...(forum(row.own).targets.includes(target) && row.author ? [row.author] : []),
          ...(row.comments ?? []).flatMap((comment) =>
            comment.author && forum(comment.text ?? '').targets.includes(target)
              ? [comment.author]
              : [],
          ),
        ];
        // A post that names the target only in its title or a quote still has its author.
        if (!writers.length && row.author) writers.push(row.author);
        for (const name of writers) add(`pokergosu:${row.id}`, person(name));
      }
    }
    return { people, byRecord };
  }
}
