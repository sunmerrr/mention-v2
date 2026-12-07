import type { HourlyLabel, HourlySource } from './hourly';

/** One stored opinion about the chosen keyword: a Kakao conversation or a Pokergosu post. */
export interface KeywordOpinionRecord {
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
  /** The chosen keyword's sub-keywords this conversation or post matched. */
  words: string[];
  /** Keys into `people`: who wrote the keyword here. */
  people: string[];
}
/**
 * Someone who wrote the chosen keyword. Kakao gives each open-chat member a different id in every
 * room, so a Kakao person is one member of one room (renames kept together); a Pokergosu person
 * is one forum nickname.
 */
export interface KeywordOpinionPerson {
  key: string;
  source: HourlySource;
  /** The latest nickname seen. */
  name: string;
  /** The Kakao room; null on Pokergosu. */
  room: string | null;
}
/** Another keyword judged in the same conversations or posts as the chosen one. */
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
  /** The keyword shown; the busiest one when none was asked for. */
  target: string;
  /** The sub-keyword and the search words the records were narrowed to; empty when not. */
  sub: string;
  q: string;
  /** Every keyword with an opinion in the period, busiest first. */
  targets: { name: string; total: number }[];
  /**
   * The chosen keyword's sub-keywords from the keyword settings, with how many of its records
   * in the period matched each, busiest first.
   */
  subKeywords: { name: string; total: number }[];
  /** The chosen keyword's records in the period before the sub-keyword and search narrow them. */
  unfiltered: number;
  records: KeywordOpinionRecord[];
  people: KeywordOpinionPerson[];
  related: RelatedKeyword[];
}
