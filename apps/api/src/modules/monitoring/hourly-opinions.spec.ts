import { expect, it } from 'vitest';
import { HourlyOpinions } from './hourly-opinions.js';

it('reads a whole-hour Korean-time week and keeps only rows inside it', async () => {
  const rows = [
    { hour: '2026-11-25T14', source: 'kakao', target: 'APL', label: 'negative', count: '9' },
    { hour: '2026-11-25T15', source: 'kakao', target: 'APL', label: 'negative', count: '2' },
    { hour: '2026-12-02T14', source: 'pokergosu', target: 'APL', label: 'positive', count: '1' },
  ];
  const hourly = new HourlyOpinions({
    db: { execute: async () => ({ rows }) },
  } as unknown as ConstructorParameters<typeof HourlyOpinions>[0]);
  // 14:30 in Korea: the window is the 168 hours ending with the current 14시.
  const read = await hourly.read(new Date('2026-12-02T05:30:00Z'));
  expect(read.from).toBe('2026-11-25T15');
  expect(read.through).toBe('2026-12-02T14');
  expect(read.counts).toEqual([
    { hour: '2026-11-25T15', source: 'kakao', target: 'APL', label: 'negative', count: 2 },
    { hour: '2026-12-02T14', source: 'pokergosu', target: 'APL', label: 'positive', count: 1 },
  ]);
});
