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

it('reads one keyword with the keywords judged in the same conversations and posts', async () => {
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
  const read = await opinions.read({ from: '2026-11-01', to: '2026-12-01' });
  // With no keyword asked for, the busiest one is shown.
  expect(read.target).toBe('포커룰루');
  expect(read.targets).toEqual([
    { name: '포커룰루', total: 3 },
    { name: 'APL', total: 2 },
    { name: 'SENT', total: 1 },
  ]);
  const apl = await opinions.read({ from: '2026-11-01', to: '2026-12-01', target: 'APL' });
  expect(apl.records.map(({ id, summary }) => [id, summary])).toEqual([
    ['a', '요지'],
    // Neutral records are counted without their gist.
    ['b', null],
  ]);
  // Pokergosu post "a" is not Kakao conversation "a".
  expect(apl.related).toEqual([
    { name: '포커룰루', together: 1, positive: 1, negative: 0, other: 0 },
  ]);
});
