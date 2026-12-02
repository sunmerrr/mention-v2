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

type Row = KeywordOpinionRecord & Record<string, unknown>;
const stances = new Set(['positive', 'negative', 'mixed']);

/**
 * Every opinion of a period, so keywords can be read as a whole and side by side: its stances over the days,
 * what they are about, and which keywords come up in the same conversations and posts.
 */
@Injectable()
export class KeywordOpinions {
  constructor(
    @Inject(EvidenceRepository) private readonly evidence: Pick<EvidenceRepository, 'db'>,
  ) {}
  async read(input: {
    from: string;
    to: string;
    targets?: string[];
  }): Promise<KeywordOpinionsPayload> {
    const { from, to } = input;
    const labels = sql.join(
      hourlyLabels.map((label) => sql`${label}`),
      sql`,`,
    );
    const { rows } = await this.evidence.db.execute<Row>(
      sql`
      select 'kakao' as source, c.source_id as id, k.target as target, k.label as label,
        to_char(k.occurred_at at time zone 'Asia/Seoul', 'YYYY-MM-DD') as day,
        (extract(epoch from k.occurred_at) * 1000)::float8 as at, k.body->>'aspect' as aspect, k.body->>'strength' as strength,
        k.body->>'summary' as summary
      from ${evidenceClassifications} k
      join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
      where k.occurred_at >= (${from}::date::timestamp at time zone 'Asia/Seoul')
        and k.occurred_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Seoul')
        and k.label in (${labels})
      union all
      select 'pokergosu' as source, p.source_id as id, e->>'target' as target,
        e->>'label' as label, to_char(p.published, 'YYYY-MM-DD') as day,
        (extract(epoch from p.published at time zone 'Asia/Seoul') * 1000)::float8 as at, e->>'aspect' as aspect,
        e->>'strength' as strength, e->>'summary' as summary
      from (
        -- Pokergosu prints Korean wall-clock time.
        select f.source_id, f.evaluations,
          replace(f.detail->'post'->>'publishedAt', '.', '-')::timestamp as published
        from ${forumPosts} f
        where f.evaluations is not null
          and f.detail->'post'->>'publishedAt' ~ '^\\d{4}\\.\\d{2}\\.\\d{2} \\d{2}:\\d{2}:\\d{2}$'
      ) p, jsonb_array_elements(p.evaluations) e
      where p.published >= ${from}::date::timestamp
        and p.published < (${to}::date + 1)::timestamp
        and e->>'label' in (${labels})`,
    );
    const totals = new Map<string, number>();
    for (const { target } of rows) totals.set(target, (totals.get(target) ?? 0) + 1);
    const targets = [...totals]
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'ko'));
    // Keywords asked for stay chosen even in a quiet period, so the page can say it was quiet.
    const chosen = input.targets?.length
      ? [...new Set(input.targets)]
      : targets.slice(0, 1).map(({ name }) => name);
    const doc = ({ source, id }: { source: HourlySource; id: string }) => `${source}:${id}`;
    const related = chosen.map((target) => {
      const shared = new Set(rows.filter((row) => row.target === target).map(doc));
      const keywords = new Map<string, RelatedKeyword>();
      for (const row of rows) {
        if (row.target === target || !shared.has(doc(row))) continue;
        const entry = keywords.get(row.target) ?? {
          name: row.target,
          together: 0,
          positive: 0,
          negative: 0,
          other: 0,
        };
        entry.together += 1;
        if (row.label === 'positive' || row.label === 'negative') entry[row.label] += 1;
        else entry.other += 1;
        keywords.set(row.target, entry);
      }
      return {
        target,
        keywords: [...keywords.values()].sort(
          (a, b) => b.together - a.together || a.name.localeCompare(b.name, 'ko'),
        ),
      };
    });
    const wanted = new Set(chosen);
    return {
      from,
      to,
      chosen,
      targets,
      records: rows
        .filter((row) => wanted.has(row.target))
        .map(({ target, source, id, day, at, label, aspect, strength, summary }) => ({
          target,
          source,
          id,
          day,
          at: Number(at),
          label,
          aspect: aspect ?? null,
          strength: strength ?? null,
          summary: stances.has(label) ? (summary ?? null) : null,
        }))
        .sort((a, b) => b.at - a.at),
      related,
    };
  }
}
