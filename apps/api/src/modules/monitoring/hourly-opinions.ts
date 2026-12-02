import {
  type HourlyCount,
  type HourlyOpinionsPayload,
  hourlyLabels,
} from '@app/shared/monitoring/contracts/hourly';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { evidenceClassifications, evidenceConversations, forumPosts } from '../../db/schema.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';

const hours = 7 * 24;
const hourKey = (date: Date) => new Date(date.getTime() + 9 * 3_600_000).toISOString().slice(0, 13);

/**
 * Opinions of the last seven days counted per Korean-time hour, straight from the stored
 * labels, so a classification shows up on the next read instead of after the daily report.
 */
@Injectable()
export class HourlyOpinions {
  constructor(
    @Inject(EvidenceRepository) private readonly evidence: Pick<EvidenceRepository, 'db'>,
  ) {}
  async read(now = new Date()): Promise<HourlyOpinionsPayload> {
    const through = hourKey(now);
    // The window starts on a whole hour so the oldest bar is never a partial hour.
    const start = new Date(`${through}:00:00+09:00`);
    start.setTime(start.getTime() - (hours - 1) * 3_600_000);
    const labels = sql.join(
      hourlyLabels.map((label) => sql`${label}`),
      sql`,`,
    );
    const { rows } = await this.evidence.db.execute<Omit<HourlyCount, 'count'> & { count: string }>(
      sql`
      select to_char(k.occurred_at at time zone 'Asia/Seoul', 'YYYY-MM-DD"T"HH24') as hour,
        'kakao' as source, k.target, k.label, count(*) as count
      from ${evidenceClassifications} k
      join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
      where k.occurred_at >= ${start.toISOString()}::timestamptz and k.label in (${labels})
      group by 1, 3, 4
      union all
      select to_char(p.published, 'YYYY-MM-DD"T"HH24') as hour,
        'pokergosu' as source, e->>'target' as target, e->>'label' as label, count(*) as count
      from (
        -- Pokergosu prints Korean wall-clock time; a plain timestamp keeps it independent of
        -- the session time zone.
        select f.evaluations,
          replace(f.detail->'post'->>'publishedAt', '.', '-')::timestamp as published
        from ${forumPosts} f
        where f.evaluations is not null
          and f.detail->'post'->>'publishedAt' ~ '^\\d{4}\\.\\d{2}\\.\\d{2} \\d{2}:\\d{2}:\\d{2}$'
      ) p, jsonb_array_elements(p.evaluations) e
      where p.published >= (${start.toISOString()}::timestamptz at time zone 'Asia/Seoul')
        and e->>'label' in (${labels})
      group by 1, 3, 4`,
    );
    return {
      from: hourKey(start),
      through,
      readAt: now.getTime(),
      counts: rows
        .filter(({ hour }) => hour >= hourKey(start) && hour <= through)
        .map((row) => ({ ...row, count: Number(row.count) })),
    };
  }
}
