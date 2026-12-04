import { expect, it } from 'vitest';
import { countHourlyWords, type WordRecord } from './hourly-words.js';

const now = Date.parse('2026-12-04T09:00:00Z');
const hour = 3_600_000;
const groups = [
  { name: '포커룰루', keywords: ['포커룰루', '룰루'] },
  { name: 'APL', keywords: ['APL', '에이피엘'] },
];
const record = (
  text: string,
  targets: string[],
  ago: number,
  source: WordRecord['source'] = 'kakao',
): WordRecord => ({ source, at: now - ago * hour, targets, text });

it('counts a word once per record, by period, source and keyword', () => {
  const words = countHourlyWords(
    [
      record('룰루 미션 미션 보상 좋네요', ['포커룰루'], 1),
      record('룰루 미션 끝났다 APL 티켓', ['포커룰루', 'APL'], 2),
      record('미션 보상 언제 나와요', ['포커룰루'], 30),
      record('티켓 티켓', ['APL'], 3, 'pokergosu'),
      record('티켓 받았어요', ['APL'], 4, 'pokergosu'),
    ],
    groups,
    now,
  );
  const find = (period: string, source: string, target: string, word: string) =>
    words.find(
      (w) => w.period === period && w.source === source && w.target === target && w.word === word,
    )?.count;
  // Repeated in one conversation, still one record.
  expect(find('24h', 'kakao', '포커룰루', '미션')).toBe(2);
  expect(find('7d', 'kakao', '포커룰루', '미션')).toBe(3);
  // A keyword's own names never fill its cloud; other keywords may.
  expect(find('24h', 'kakao', '포커룰루', '룰루')).toBeUndefined();
  expect(find('24h', 'kakao', '', 'apl')).toBeUndefined();
  // Every keyword counts the conversation once, not once per keyword.
  expect(find('24h', 'kakao', '', '미션')).toBe(2);
  expect(find('24h', 'pokergosu', 'APL', '티켓')).toBe(2);
  // A single mention is noise.
  expect(find('24h', 'kakao', '포커룰루', '보상')).toBeUndefined();
  expect(find('7d', 'kakao', '포커룰루', '보상')).toBe(2);
});
