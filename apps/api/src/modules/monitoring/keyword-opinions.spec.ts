import { expect, it } from 'vitest';
import { KeywordOpinions } from './keyword-opinions.js';

const row = (source: string, id: string, target: string, label: string, summary = '요지') => ({
  source,
  id,
  target,
  label,
  day: '2026-12-01',
  at: 1,
  aspect: null,
  strength: null,
  summary,
});
const rows = [
  row('kakao', 'a', 'APL', 'negative'),
  row('kakao', 'a', '포커룰루', 'positive'),
  row('kakao', 'b', 'APL', 'neutral'),
  row('pokergosu', 'a', 'SENT', 'negative'),
  row('kakao', 'c', '포커룰루', 'neutral'),
  row('kakao', 'd', '포커룰루', 'mixed'),
];
const opinions = new KeywordOpinions({
  db: { execute: async () => ({ rows }) },
} as unknown as ConstructorParameters<typeof KeywordOpinions>[0]);
const period = { from: '2026-11-01', to: '2026-12-01' };

it('shows the busiest keyword when none was asked for', async () => {
  const read = await opinions.read(period);
  expect(read.chosen).toEqual(['포커룰루']);
  expect(read.targets).toEqual([
    { name: '포커룰루', total: 3 },
    { name: 'APL', total: 2 },
    { name: 'SENT', total: 1 },
  ]);
});

it('reads several keywords with the keywords judged beside each', async () => {
  const read = await opinions.read({ ...period, targets: ['APL', 'SENT', 'APL'] });
  expect(read.chosen).toEqual(['APL', 'SENT']);
  expect(read.records.map(({ target, id, summary }) => [target, id, summary])).toEqual([
    ['APL', 'a', '요지'],
    // Neutral records are counted without their gist.
    ['APL', 'b', null],
    ['SENT', 'a', '요지'],
  ]);
  expect(read.related).toEqual([
    // Pokergosu post "a" is not Kakao conversation "a".
    {
      target: 'APL',
      keywords: [{ name: '포커룰루', together: 1, positive: 1, negative: 0, other: 0 }],
    },
    { target: 'SENT', keywords: [] },
  ]);
});
