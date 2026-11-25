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
