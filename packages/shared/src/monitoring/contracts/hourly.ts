/** Stances an hourly bucket counts. Excluded records are left out: they are not opinions. */
export const hourlyLabels = ['positive', 'negative', 'mixed', 'neutral', 'unreviewed'] as const;
export type HourlyLabel = (typeof hourlyLabels)[number];
export type HourlySource = 'kakao' | 'pokergosu';

/** One keyword's records of one source in one Korean-time hour. */
export interface HourlyCount {
  /** Hour start in Korean time, `YYYY-MM-DDTHH`. */
  hour: string;
  source: HourlySource;
  target: string;
  label: HourlyLabel;
  count: number;
}
export interface HourlyOpinionsPayload {
  /** The first and the current hour of the window, `YYYY-MM-DDTHH` in Korean time. */
  from: string;
  through: string;
  /** When the window was read, epoch milliseconds. */
  readAt: number;
  counts: HourlyCount[];
}

export const hourlyWordPeriods = ['24h', '7d'] as const;
export type HourlyWordPeriod = (typeof hourlyWordPeriods)[number];
/** How many records of one source mentioned a word in the period; target '' is every keyword. */
export interface HourlyWord {
  period: HourlyWordPeriod;
  source: HourlySource;
  target: string;
  word: string;
  count: number;
}
export interface HourlyWordsPayload {
  readAt: number;
  words: HourlyWord[];
}
