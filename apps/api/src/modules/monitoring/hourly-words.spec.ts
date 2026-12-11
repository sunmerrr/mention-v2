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

it('leaves out grammar, sounds and counts by their shape, and keeps nouns that only look so', () => {
  const text = [
    '1등까지 빅에서 3시에 나는 까지 으로 인데 하지 들면 가면 헤헤 오우 이것도 그건',
    '한명 몇장 두판 세번 3명중 있나요 안되네 같이 가능 추가',
    '국가 결과 사이 보상 미션 토너',
  ].join(' ');
  const words = countHourlyWords(
    [record(text, ['포커룰루'], 1), record(text, ['포커룰루'], 2)],
    groups,
    now,
  )
    .filter((w) => w.period === '24h' && w.target === '포커룰루')
    .map((w) => w.word)
    .sort();
  expect(words).toEqual(['결과', '국가', '미션', '보상', '사이', '토너'].sort());
});

it('keeps at most 40 words per cloud', () => {
  const text = Array.from(
    { length: 50 },
    (_, index) => `단어${String.fromCharCode(0xac01 + index)}`,
  ).join(' ');
  const words = countHourlyWords(
    [record(text, ['APL'], 1), record(text, ['APL'], 2)],
    groups,
    now,
  ).filter((w) => w.period === '24h' && w.target === 'APL');
  expect(words).toHaveLength(40);
});
