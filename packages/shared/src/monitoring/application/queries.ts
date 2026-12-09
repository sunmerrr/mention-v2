import { createHash } from 'node:crypto';
import type { Classification, ListInput, Metadata, Page } from '../contracts/api';
import { forumKeywordIdentity } from '../domain/forum-topics';
import type { Conversation, Dataset, Scope } from '../domain/model';
import { koreanDay, matchesReviewState, scopedConversations, summarize } from '../domain/model';
import type { MonitoringProjection, MonitoringReader } from './ports';
export class InvalidCursor extends Error {}
export function cursorKey(input: ListInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.day,
        input.target,
        input.label,
        input.status || '',
        ...(input.mention ? [input.mention] : []),
        ...(input.q ? ['q', input.q] : []),
        ...(input.from || input.through ? [input.from, input.through] : []),
      ]),
    )
    .digest('hex')
    .slice(0, 16);
}
function paginate<T extends { id: string; at: number }>(
  items: T[],
  input: ListInput,
  capturedAt: string,
  source: Dataset['source'],
): Page<T> {
  const sorted = [...items].sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  let remaining = sorted;
  if (input.cursor) {
    let decoded: { at: number; id: string; scope: string };
    try {
      decoded = JSON.parse(Buffer.from(input.cursor, 'base64url').toString());
      if (
        !Number.isFinite(decoded.at) ||
        typeof decoded.id !== 'string' ||
        decoded.scope !== cursorKey(input)
      )
        throw Error();
    } catch {
      throw new InvalidCursor('이 조건에 맞지 않는 페이지입니다. 처음부터 다시 조회해 주세요.');
    }
    remaining = sorted.filter(
      (i) => i.at < decoded.at || (i.at === decoded.at && i.id.localeCompare(decoded.id) < 0),
    );
  }
  const page = remaining.slice(0, input.limit),
    last = page.at(-1);
  const nextCursor =
    remaining.length > input.limit && last
      ? Buffer.from(JSON.stringify({ at: last.at, id: last.id, scope: cursorKey(input) })).toString(
          'base64url',
        )
      : null;
  return { items: page, nextCursor, total: sorted.length, capturedAt, source };
}
export class MonitoringQueries {
  constructor(
    private readonly reader: MonitoringReader,
    private readonly projection?: MonitoringProjection,
  ) {}
  async overview(scope: Scope) {
    if (this.projection) return this.projection.overview(scope);
    const dataset = await this.reader.read();
    return {
      overview: summarize(dataset, scope),
      metadata: this.metadata(dataset),
    };
  }
  async conversations(input: ListInput): Promise<Page<Conversation>> {
    if (this.projection) return this.projection.conversations(input);
    const data = await this.reader.read();
    const mention = input.mention ? forumKeywordIdentity(input.mention) : undefined;
    const items = scopedConversations(data, input).filter((conversation) => {
      const day = koreanDay(conversation.at);
      if ((input.from && day < input.from) || (input.through && day > input.through)) return false;
      if (
        mention &&
        !Object.keys(conversation.keywords).some((word) => forumKeywordIdentity(word) === mention)
      )
        return false;
      if (!input.label && !input.status) return true;
      return conversation.targets.some((target) => {
        const evaluation = conversation.evaluations[target];
        return (
          (!input.target || target === input.target) &&
          matchesReviewState(evaluation, input.status) &&
          (!input.label ||
            (evaluation?.stale ? 'unreviewed' : evaluation?.label || 'unreviewed') === input.label)
        );
      });
    });
    return paginate(items, input, data.capturedAt, data.source);
  }
  async classifications(input: ListInput): Promise<Page<Classification>> {
    const items = await this.reader.classifications(),
      data = this.projection ? await this.projection.info() : await this.reader.read();
    return paginate(
      items.filter(
        (i) =>
          (!input.day || koreanDay(i.at) === input.day) &&
          (!input.target || i.target === input.target) &&
          (!input.label || i.label === input.label),
      ),
      input,
      data.capturedAt,
      data.source,
    );
  }
  async conversationClassifications(id: string) {
    if (this.reader.classificationOptions) return this.reader.classificationOptions(id);
    return (await this.reader.classifications()).filter((item) => item.conversationId === id);
  }
  detail(id: string, q?: string) {
    return this.reader.detail(id, q);
  }
  refresh() {
    return this.projection ? this.projection.refresh(true) : this.reader.refresh();
  }
  private metadata(data: Dataset): Metadata {
    return {
      targets: data.targets.map((t) => ({ name: t.name, aliases: t.aliases })),
      days: [...new Set(data.conversations.map((c) => koreanDay(c.at)))].sort().reverse(),
      source: data.source,
    };
  }
}
