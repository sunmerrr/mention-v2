import { type HourlySource, hourlyLabels } from '@app/shared/monitoring/contracts/hourly';
import type {
  KeywordOpinionRecord,
  KeywordOpinionsPayload,
  RelatedKeyword,
} from '@app/shared/monitoring/contracts/keyword-opinions';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { evidenceClassifications, evidenceConversations, forumPosts } from '../../db/schema.js';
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
        }))
        .sort((a, b) => b.at - a.at),
      related: [...related.values()].sort(
        (a, b) => b.together - a.together || a.name.localeCompare(b.name, 'ko'),
      ),
    };
  }
}
