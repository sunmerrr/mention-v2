import type {
  HourlySource,
  HourlyWord,
  HourlyWordPeriod,
  HourlyWordsPayload,
} from '@app/shared/monitoring/contracts/hourly';
import { hourlyLabels } from '@app/shared/monitoring/contracts/hourly';
import { sharedPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import { forumKeywordIdentity } from '@app/shared/monitoring/domain/forum-topics';
import { relatedKeywords } from '@app/shared/monitoring/domain/related-keywords';
import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import {
  evidenceClassifications,
  evidenceConversations,
  forumPosts,
  monitoringSettings,
} from '../../db/schema.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';

const periods: Record<HourlyWordPeriod, number> = { '24h': 24 * 3_600_000, '7d': 7 * 86_400_000 };
/** Words per period, source and keyword; a cloud cannot show more than this anyway. */
const perCloud = 40;
const cacheMs = 60_000;
/** Filler that the shared related-word rules keep but that says nothing in a cloud. */
const filler = new Set(
  `제가 내가 니가 너가 가서 갑자기 아니면 그래 그래요 에서 들어가서 등하면 굳이 정도 시간
  하면 해도 해야 하고 하는데 했는데 있는 없는 되는 같은 같아 같아요 있어 없어 있음 없음
  어제 오늘 내일 지금 이제 이거 그거 저거 근데 다들 거기 여기 저기 언제 뭐가 뭔데 왜케
  아까 이따 많이 너무 진짜 정말 완전 그냥 혹시 이렇게 그렇게 저렇게 어떻게 하나 둘이
  보고 봐도 봤는데 해서 하러 해요 했어요 했음 할게 할때 하는거 하는데요 좋아 좋은 좋네
  그런거 그러다 그럴 그걸 이걸 저걸 간다 갑니다 오늘도 네네 아하 오오 ㅇㅇ 저번 다행 나름 역시 누가 부럽다
  같이 다같 가능 추가 거의`.split(/\s+/),
);

export type WordRecord = { source: HourlySource; at: number; targets: string[]; text: string };
type Group = { name: string; keywords: string[] };

/** Every spelling of a keyword's own name, so its cloud shows what is said around it. */
function seeds(groups: Group[]) {
  return groups.map(
    ({ name, keywords }) =>
      [
        name,
        new Set(
          [name, ...keywords].flatMap((word) => [
            forumKeywordIdentity(word),
            ...relatedKeywords(word),
          ]),
        ),
      ] as const,
  );
}

/**
 * Counts each word once per record: a Kakao conversation or a PokerGosu post. A record counts
 * toward its classified keywords and toward every keyword (''), which leaves out all the
 * keywords' own names.
 */
export function countHourlyWords(records: WordRecord[], groups: Group[], now: number) {
  const own = new Map(seeds(groups));
  const all = new Set([...own.values()].flatMap((words) => [...words]));
  const counts = new Map<string, number>();
  for (const { source, at, targets, text } of records) {
    const words = [...relatedKeywords(text)];
    for (const [period, span] of Object.entries(periods) as [HourlyWordPeriod, number][]) {
      if (at < now - span) continue;
      for (const target of ['', ...new Set(targets)]) {
        const skip = target ? (own.get(target) ?? new Set<string>()) : all;
        for (const word of words) {
          if (filler.has(word) || skip.has(word) || skip.has(forumKeywordIdentity(word))) continue;
          const key = JSON.stringify([period, source, target, word]);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
  }
  const clouds = new Map<string, HourlyWord[]>();
  for (const [key, count] of counts) {
    // One mention is noise, not a topic.
    if (count < 2) continue;
    const [period, source, target, word] = JSON.parse(key) as [
      HourlyWordPeriod,
      HourlySource,
      string,
      string,
    ];
    const cloud = `${period}\u0000${source}\u0000${target}`;
    clouds.set(cloud, [...(clouds.get(cloud) ?? []), { period, source, target, word, count }]);
  }
  return [...clouds.values()].flatMap((words) =>
    words
      .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word, 'ko'))
      .slice(0, perCloud),
  );
}

/** Words said around each keyword in the last 24 hours and 7 days, read at most once a minute. */
@Injectable()
export class HourlyWords {
  private cached?: { at: number; payload: Promise<HourlyWordsPayload> };
  constructor(
    @Inject(EvidenceRepository) private readonly evidence: Pick<EvidenceRepository, 'db'>,
  ) {}
  read(now = Date.now()) {
    if (!this.cached || now - this.cached.at >= cacheMs) {
      const payload = this.load(now);
      this.cached = { at: now, payload };
      payload.catch(() => {
        if (this.cached?.payload === payload) this.cached = undefined;
      });
    }
    return this.cached.payload;
  }
  private async load(now: number): Promise<HourlyWordsPayload> {
    const start = new Date(now - periods['7d']).toISOString();
    const labels = sql.join(
      hourlyLabels.map((label) => sql`${label}`),
      sql`,`,
    );
    const [settings] = await this.evidence.db
      .select({ value: monitoringSettings.value })
      .from(monitoringSettings)
      .where(eq(monitoringSettings.key, 'keywords'));
    const groups = settings ? sharedPolicy(settings.value).keyword_groups : [];
    const { rows: kakao } = await this.evidence.db.execute<{
      at: string;
      targets: string[];
      text: string | null;
    }>(sql`
      select extract(epoch from max(k.occurred_at)) * 1000 as at,
        array_agg(distinct k.target) as targets,
        (select string_agg(m->>'text', E'\n')
           from jsonb_array_elements(c.detail->'messages') m
          where coalesce((m->>'own')::boolean, false) = false
            and coalesce((m->>'background')::boolean, false) = false) as text
      from ${evidenceClassifications} k
      join ${evidenceConversations} c on c.pk = k.conversation_pk and c.active
      where k.occurred_at >= ${start}::timestamptz and k.label in (${labels})
      group by c.pk`);
    const { rows: forum } = await this.evidence.db.execute<{
      at: string;
      targets: string[];
      text: string;
    }>(sql`
      select extract(epoch from (p.published at time zone 'Asia/Seoul')) * 1000 as at,
        array_agg(distinct e->>'target') as targets, p.search_text as text
      from (
        select f.pk, f.evaluations, f.search_text,
          replace(f.detail->'post'->>'publishedAt', '.', '-')::timestamp as published
        from ${forumPosts} f
        where f.evaluations is not null
          and f.detail->'post'->>'publishedAt' ~ '^\\d{4}\\.\\d{2}\\.\\d{2} \\d{2}:\\d{2}:\\d{2}$'
      ) p, jsonb_array_elements(p.evaluations) e
      where p.published >= (${start}::timestamptz at time zone 'Asia/Seoul')
        and e->>'label' in (${labels})
      group by p.pk, p.published, p.search_text`);
    const records: WordRecord[] = [
      ...kakao.map((row) => ({ ...row, source: 'kakao' as const })),
      ...forum.map((row) => ({ ...row, source: 'pokergosu' as const })),
    ].map(({ source, at, targets, text }) => ({
      source,
      at: Number(at),
      targets,
      text: text ?? '',
    }));
    return { readAt: now, words: countHourlyWords(records, groups, now) };
  }
}
