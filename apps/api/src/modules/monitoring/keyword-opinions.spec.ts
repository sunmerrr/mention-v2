import { expect, it } from 'vitest';
import { KeywordOpinions } from './keyword-opinions.js';

const row = (
  source: string,
  id: string,
  target: string,
  label: string,
  words: string[] = [],
  hit = true,
) => ({
  source,
  id,
  target,
  label,
  day: '2026-12-01',
  at: 1,
  aspect: null,
  strength: null,
  summary: '요지',
  words,
  hit,
});
const opinions = (rows: ReturnType<typeof row>[]) =>
  new KeywordOpinions(
    { db: { execute: async () => ({ rows }) } } as unknown as ConstructorParameters<
      typeof KeywordOpinions
    >[0],
    {
      policy: async () => ({
        policy: {
          keyword_groups: [
            { name: '포커룰루', keywords: ['포커룰루', '룰루', '팀전'] },
            { name: 'APL', keywords: ['APL'] },
          ],
        },
      }),
    } as unknown as ConstructorParameters<typeof KeywordOpinions>[1],
  );
const period = { from: '2026-11-01', to: '2026-12-01' };

it('reads the busiest keyword with the keywords judged in the same conversations and posts', async () => {
  const read = await opinions([
    row('kakao', 'a', 'APL', 'negative', ['APL', '룰루']),
    row('kakao', 'a', '포커룰루', 'positive', ['APL', '룰루']),
    row('kakao', 'b', '포커룰루', 'neutral', ['팀전']),
    row('pokergosu', 'a', 'APL', 'negative', ['APL']),
  ]).read(period);
  expect(read.target).toBe('포커룰루');
  expect(read.targets).toEqual([
    { name: '포커룰루', total: 2 },
    { name: 'APL', total: 2 },
  ]);
  // Only the chosen keyword's own words count as its sub-keywords, unmatched ones included.
  expect(read.subKeywords).toEqual([
    { name: '룰루', total: 1 },
    { name: '팀전', total: 1 },
    { name: '포커룰루', total: 0 },
  ]);
  expect(read.records.map(({ id, words, summary }) => [id, words, summary])).toEqual([
    ['a', ['룰루'], '요지'],
    // Neutral records are counted without their gist.
    ['b', ['팀전'], null],
  ]);
  // Pokergosu post "a" is not Kakao conversation "a".
  expect(read.related).toEqual([{ name: 'APL', together: 1, positive: 0, negative: 1, other: 0 }]);
});

it('narrows the keyword to a sub-keyword and to the search words', async () => {
  const rows = [
    row('kakao', 'a', '포커룰루', 'positive', ['룰루']),
    row('kakao', 'b', '포커룰루', 'negative', ['팀전'], false),
    row('kakao', 'c', '포커룰루', 'negative', ['룰루', '팀전']),
    row('kakao', 'c', 'APL', 'neutral', ['룰루', '팀전']),
  ];
  const read = await opinions(rows).read({ ...period, target: '포커룰루', sub: '팀전', q: '확률' });
  expect(read.unfiltered).toBe(3);
  expect(read.records.map(({ id }) => id)).toEqual(['c']);
  expect(read.related).toEqual([{ name: 'APL', together: 1, positive: 0, negative: 0, other: 1 }]);
  expect([read.sub, read.q]).toEqual(['팀전', '확률']);
});
