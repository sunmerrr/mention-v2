import type { OpinionAspect, OpinionStrength } from '@app/shared/monitoring/domain/opinion-aspect';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { evidenceClassifications, evidenceConversations, forumPosts } from '../../db/schema.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';

export type ClassifierSource = 'kakao' | 'pokergosu';
export interface ClassifierItem {
  source: ClassifierSource;
  id: string;
  target: string;
  expected: string;
  label: string;
  summary: string;
  /** The context changed after an AI label; the AI judges it again. */
  recheck?: boolean;
}
const opinionLabels = ['positive', 'negative', 'mixed'];

/**
 * Finds what the AI classifier still owes and stores detail-only annotations. Label changes go
 * through the guarded correction paths, never through here.
 */
@Injectable()
export class ClassifierRepository {
  constructor(private readonly evidence: EvidenceRepository) {}
  private get db() {
    return this.evidence.db;
  }
  /** Newest first: this week's briefing needs them before the older backlog. */
  async unclassified(source: ClassifierSource, limit: number): Promise<ClassifierItem[]> {
    const { rows } =
      source === 'kakao'
        ? await this.db.execute<Omit<ClassifierItem, 'source'>>(sql`
            select c.source_id id, k.target, k.body->>'expected' expected, k.label,
              coalesce(k.body->>'summary','') summary, k.review_state = 'recheck' recheck
            from ${evidenceClassifications} k
            join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
            where (k.label = 'unreviewed' and k.review_state = 'unclassified')
              or (k.review_state = 'recheck' and coalesce(k.body->>'origin','') <> 'human')
            order by k.occurred_at desc limit ${limit}`)
        : await this.db.execute<Omit<ClassifierItem, 'source'>>(sql`
            select f.source_id id, e->>'target' target, e->>'expected' expected, e->>'label' label,
              coalesce(e->>'summary','') summary
            from ${forumPosts} f,
              jsonb_array_elements(coalesce(f.evaluations, f.detail->'evaluations', '[]'::jsonb)) e
            where e->>'label' = 'unreviewed' and coalesce(e->>'origin','') <> 'human'
            order by f.order_id desc limit ${limit}`);
    return rows.map((row) => ({ ...row, source }));
  }
  /** Decided opinions that predate aspect and strength. */
  async unannotated(source: ClassifierSource, limit: number): Promise<ClassifierItem[]> {
    const labels = sql.join(
      opinionLabels.map((l) => sql`${l}`),
      sql`,`,
    );
    const { rows } =
      source === 'kakao'
        ? await this.db.execute<Omit<ClassifierItem, 'source'>>(sql`
            select c.source_id id, k.target, k.body->>'expected' expected, k.label,
              coalesce(k.body->>'summary','') summary
            from ${evidenceClassifications} k
            join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
            where k.label in (${labels}) and not (k.body ? 'aspect')
            order by k.occurred_at desc limit ${limit}`)
        : await this.db.execute<Omit<ClassifierItem, 'source'>>(sql`
            select f.source_id id, e->>'target' target, e->>'expected' expected, e->>'label' label,
              coalesce(e->>'summary','') summary
            from ${forumPosts} f, jsonb_array_elements(f.evaluations) e
            where f.evaluations is not null and e->>'label' in (${labels}) and not (e ? 'aspect')
            order by f.order_id desc limit ${limit}`);
    return rows.map((row) => ({ ...row, source }));
  }
  /**
   * Adds aspect and strength only while the record still carries the label they were judged
   * against and nobody has annotated it meanwhile. Returns whether it was stored.
   */
  async annotate(
    item: ClassifierItem,
    detail: { aspect: OpinionAspect; strength: OpinionStrength },
  ): Promise<boolean> {
    const patch = JSON.stringify(detail);
    if (item.source === 'kakao')
      return this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(271814,hashtext(${item.id}))`);
        const updated = await tx.execute(sql`
          update ${evidenceClassifications} k set body = k.body || ${patch}::jsonb
          from ${evidenceConversations} c
          where c.pk = k.conversation_pk and c.active and c.source_id = ${item.id}
            and k.target = ${item.target} and k.label = ${item.label} and not (k.body ? 'aspect')`);
        if (!updated.rowCount) return false;
        await tx.execute(sql`
          update ${evidenceConversations} set detail = jsonb_set(detail,
            array['conversation','evaluations',${item.target}]::text[],
            coalesce(detail->'conversation'->'evaluations'->${item.target}, '{}'::jsonb) || ${patch}::jsonb)
          where source_id = ${item.id} and active
            and detail->'conversation'->'evaluations' ? ${item.target}`);
        await tx.execute(sql`select pg_notify('mention_projection_refresh','')`);
        return true;
      });
    return this.db.transaction(async (tx) => {
      const updated = await tx.execute(sql`
        update ${forumPosts} f set evaluations = (
          select jsonb_agg(case when x->>'target' = ${item.target} and x->>'label' = ${item.label}
            and not (x ? 'aspect') then x || ${patch}::jsonb else x end order by n)
          from jsonb_array_elements(f.evaluations) with ordinality as t(x, n))
        where f.source_id = ${item.id} and f.evaluations is not null
          and exists (select 1 from jsonb_array_elements(f.evaluations) x
            where x->>'target' = ${item.target} and x->>'label' = ${item.label} and not (x ? 'aspect'))`);
      if (!updated.rowCount) return false;
      await tx.execute(sql`select pg_notify('mention_forum_refresh','')`);
      return true;
    });
  }
}
