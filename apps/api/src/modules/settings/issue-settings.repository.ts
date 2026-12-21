import {
  defaultIssueDefinitions,
  type IssueDefinitions,
  issueDefinitionsSchema,
} from '@app/shared/monitoring/contracts/issues';
import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { createDatabase } from '../../db/client.js';
import { monitoringSettings } from '../../db/schema.js';
import { config } from '../../shared/config/index.js';
import { AppError } from '../../shared/errors/app-error.js';

/**
 * The key moved from `events` to `issues` when the definition became issue-shaped. Nothing had
 * been saved under `events` (production read the code default), so it is not read.
 */
const KEY = 'issues';

/**
 * Issue definitions in the shared settings table under `issues`. Nothing is written until a
 * person saves one; until then the code default (APL Winter Games and team-play abuse) is read.
 */
@Injectable()
export class IssueSettingsRepository {
  private connection?: ReturnType<typeof createDatabase>;
  get db() {
    if (!this.connection) {
      if (!config.DATABASE_URL) throw Error('DATABASE_REQUIRED');
      this.connection = createDatabase(config.DATABASE_URL);
    }
    return this.connection.db;
  }
  async onApplicationShutdown() {
    await this.close();
  }
  async close() {
    await this.connection?.pool.end();
    this.connection = undefined;
  }
  async read(): Promise<{
    definitions: IssueDefinitions;
    revision: number;
    stored: 'default' | 'saved';
  }> {
    const [row] = await this.db
      .select()
      .from(monitoringSettings)
      .where(eq(monitoringSettings.key, KEY));
    if (!row) return { definitions: defaultIssueDefinitions, revision: 0, stored: 'default' };
    const parsed = issueDefinitionsSchema.safeParse(row.value);
    // A saved definition always passed this schema; a broken one must not silently fall back.
    if (!parsed.success)
      throw new AppError('ISSUE_SETTINGS_INVALID', '저장된 이슈 정의를 읽지 못했습니다.', 500);
    return { definitions: parsed.data, revision: row.revision, stored: 'saved' };
  }
  /** Saves a whole definition edited from `revision`; a newer save in between is a conflict. */
  async save(input: { revision: number; definitions: IssueDefinitions }) {
    const definitions = issueDefinitionsSchema.parse(input.definitions);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(271832,1)`);
      const [row] = await tx
        .select()
        .from(monitoringSettings)
        .where(eq(monitoringSettings.key, KEY))
        .for('update');
      if ((row?.revision ?? 0) !== input.revision)
        throw new AppError(
          'ISSUE_SETTINGS_CONFLICT',
          '다른 곳에서 이슈 정의가 바뀌었습니다. 새로고침해 주세요.',
          409,
        );
      const revision = input.revision + 1;
      const value = definitions as unknown as Record<string, unknown>;
      if (row)
        await tx
          .update(monitoringSettings)
          .set({ value, revision, updatedAt: new Date() })
          .where(eq(monitoringSettings.pk, row.pk));
      else await tx.insert(monitoringSettings).values({ key: KEY, value, revision });
      return { ok: true, revision };
    });
  }
}
