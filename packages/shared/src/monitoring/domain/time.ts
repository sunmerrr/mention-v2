import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);
dayjs.extend(timezone);
export const reportingTimezone = 'Asia/Seoul';
// Native message times remain UTC epoch milliseconds; only the day boundary is KST.
const dayCache = new Map<number, string>();
export function koreanDay(timestamp: number): string {
  const cached = dayCache.get(timestamp);
  if (cached !== undefined) return cached;
  const result = dayjs.utc(timestamp).tz(reportingTimezone).format('YYYY-MM-DD');
  if (dayCache.size >= 20000) {
    const oldest = dayCache.keys().next().value;
    if (oldest !== undefined) dayCache.delete(oldest);
  }
  dayCache.set(timestamp, result);
  return result;
}
/**
 * Forum posts carry Korean wall-clock stamps such as `2026.11.22 20:58:51` or
 * `2026-11-22 20:58:51`; other strings fall back to Date.parse.
 */
export function forumPostTime(stamp: string | null | undefined): number {
  if (!stamp) return Number.NaN;
  const local = /^(\d{4})[-.](\d{2})[-.](\d{2}) (\d{2}:\d{2}(?::\d{2})?)$/u.exec(stamp);
  return Date.parse(local ? `${local[1]}-${local[2]}-${local[3]}T${local[4]}+09:00` : stamp);
}
/** Reports without a chosen day cover every record through yesterday 23:59 in Korea. */
export function reportThrough(now = Date.now()): string {
  return koreanDay(now - 86400000);
}
/** Read-model key for "every record through this day"; fits the 10-character day column. */
export function throughKey(day: string): string {
  return `to${day.replaceAll('-', '')}`;
}
export function isThroughKey(key: string): boolean {
  return /^to\d{8}$/u.test(key);
}
export function koreanLocalToEpoch(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Invalid local date/time');
  const parsed = dayjs.utc(`${value}:00+09:00`);
  if (!parsed.isValid() || parsed.tz(reportingTimezone).format('YYYY-MM-DDTHH:mm') !== value)
    throw new Error('Invalid local date/time');
  return parsed.valueOf();
}
