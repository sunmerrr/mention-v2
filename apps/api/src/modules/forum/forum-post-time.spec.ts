import { forumPostTime, koreanDay } from '@app/shared/monitoring/domain/time';
import { describe, expect, it } from 'vitest';

describe('forum post time', () => {
  it('reads dotted and dashed stamps as Korean wall-clock time', () => {
    // 20:58 KST on 11/22 is still 11/22 in Korea, not 11/23.
    expect(koreanDay(forumPostTime('2026.11.22 20:58:51'))).toBe('2026-11-22');
    expect(forumPostTime('2026.11.22 20:58:51')).toBe(Date.parse('2026-11-22T11:58:51Z'));
    expect(forumPostTime('2026-11-22 20:58')).toBe(Date.parse('2026-11-22T11:58:00Z'));
  });

  it('falls back to Date.parse and leaves missing stamps undated', () => {
    expect(forumPostTime('2026-11-22T11:58:51Z')).toBe(Date.parse('2026-11-22T11:58:51Z'));
    expect(forumPostTime(null)).toBeNaN();
    expect(forumPostTime('')).toBeNaN();
  });
});

describe('report cutoff', () => {
  it('covers through yesterday in Korean time and keys it within ten characters', async () => {
    const { reportThrough, throughKey, isThroughKey } = await import(
      '@app/shared/monitoring/domain/time'
    );
    // 2026-11-25 00:10 KST is still 11/24 in UTC, but yesterday in Korea is 11/24.
    expect(reportThrough(Date.parse('2026-11-24T15:10:00Z'))).toBe('2026-11-24');
    // 2026-11-24 23:50 KST: yesterday is 11/23.
    expect(reportThrough(Date.parse('2026-11-24T14:50:00Z'))).toBe('2026-11-23');
    expect(throughKey('2026-11-24')).toBe('to20261124');
    expect(throughKey('2026-11-24')).toHaveLength(10);
    expect(isThroughKey('to20261124')).toBe(true);
    expect(isThroughKey('2026-11-24')).toBe(false);
  });
});
