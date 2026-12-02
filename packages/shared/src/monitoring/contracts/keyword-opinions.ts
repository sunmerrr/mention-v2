import type { HourlyLabel, HourlySource } from './hourly';

/** One stored opinion about a chosen keyword: a Kakao conversation or a Pokergosu post. */
export interface KeywordOpinionRecord {
  target: string;
  source: HourlySource;
  /** Conversation or post id, for the link to its detail page. */
  id: string;
  /** Korean-time day, `YYYY-MM-DD`. */
  day: string;
  /** Epoch milliseconds, for ordering. */
  at: number;
  label: HourlyLabel;
  aspect: string | null;
  strength: string | null;
  /** Only stances carry their gist; neutral and unreviewed records are counted, not quoted. */
  summary: string | null;
}
/** Another keyword judged in the same conversations or posts as a chosen one. */
export interface RelatedKeyword {
  name: string;
  /** Conversations and posts that carry both keywords. */
  together: number;
  /** How the related keyword itself was judged in those shared conversations and posts. */
  positive: number;
  negative: number;
  other: number;
}
export interface KeywordOpinionsPayload {
  /** The period, Korean-time days `YYYY-MM-DD`, both ends included. */
  from: string;
  to: string;
  /** The keywords shown, in the order asked for; the busiest one when none was asked for. */
  chosen: string[];
  /** Every keyword with an opinion in the period, busiest first. */
  targets: { name: string; total: number }[];
  records: KeywordOpinionRecord[];
  /** For each chosen keyword, the other keywords of its conversations and posts. */
  related: { target: string; keywords: RelatedKeyword[] }[];
}
