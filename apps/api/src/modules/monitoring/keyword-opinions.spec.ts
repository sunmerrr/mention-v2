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
const opinions = (rows: ReturnType<typeof row>[], writers: Record<string, unknown[]> = {}) => {
  let calls = 0;
  return new KeywordOpinions(
    {
      db: {
        // The first query reads the records; the next ones read who wrote them.
        execute: async (query: { queryChunks?: unknown[] }) => {
          calls += 1;
          if (calls === 1) return { rows };
          const text = (query.queryChunks ?? [])
            .map((chunk) => ((chunk as { value?: unknown }).value ?? []).toString())
            .join('');
          return { rows: (text.includes('authorId') ? writers.kakao : writers.forum) ?? [] };
        },
      },
    } as unknown as ConstructorParameters<typeof KeywordOpinions>[0],
    {
      policy: async () => ({
        policy: {
          version: 1,
          keywords: ['포커룰루', '룰루', '팀전', 'APL'],
          keyword_groups: [
            {
              id: 'lulu',
              name: '포커룰루',
              kind: 'service',
              keywords: ['포커룰루', '룰루', '팀전'],
            },
            { id: 'apl', name: 'APL', kind: 'event', keywords: ['APL'] },
          ],
          sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
        },
      }),
    } as unknown as ConstructorParameters<typeof KeywordOpinions>[1],
  );
};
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

it('names who wrote the keyword, per Kakao room and per Pokergosu nickname', async () => {
  const kakao = (id: string, room: string, author: string, name: string, text: string) => ({
    id,
    room_id: room,
    room: `방${room}`,
    text,
    author_id: author,
    name,
  });
  const read = await opinions(
    [
      row('kakao', 'a', '포커룰루', 'negative', ['룰루']),
      row('kakao', 'b', '포커룰루', 'negative', ['룰루']),
      row('pokergosu', '9', '포커룰루', 'positive', ['룰루']),
    ],
    {
      kakao: [
        kakao('a', '1', 'u1', '예전닉', '룰루 또 튕김'),
        kakao('a', '1', 'u2', '다른사람', 'APL 언제해요'),
        // The same member renamed in the same room stays one person under the newest name.
        kakao('b', '1', 'u1', '새닉', '룰루 문의 남김'),
        // The same id in another room is someone else.
        kakao('b', '2', 'u1', '새닉', '룰루 별로'),
      ],
      forum: [
        {
          id: '9',
          author: '글쓴이',
          own: '오늘 일기',
          comments: [
            { author: '댓글러', text: '룰루 좋던데' },
            { author: '구경꾼', text: 'ㅋㅋ' },
          ],
        },
      ],
    },
  ).read(period);
  expect(read.people).toEqual([
    { key: 'kakao:1:u1', source: 'kakao', name: '새닉', room: '방1' },
    { key: 'kakao:2:u1', source: 'kakao', name: '새닉', room: '방2' },
    { key: 'pokergosu:댓글러', source: 'pokergosu', name: '댓글러', room: null },
  ]);
  expect(read.records.map(({ id, people }) => [id, people])).toEqual(
    expect.arrayContaining([
      ['a', ['kakao:1:u1']],
      ['b', ['kakao:1:u1', 'kakao:2:u1']],
      ['9', ['pokergosu:댓글러']],
    ]),
  );
});

it('counts only the writers an AI verdict cited, when it cited any', async () => {
  const read = await opinions(
    [
      row('kakao', 'a', '포커룰루', 'negative', ['룰루']),
      row('pokergosu', '9', '포커룰루', 'positive', ['룰루']),
    ],
    {
      // A cited message counts even without the keyword in it.
      kakao: [
        {
          id: 'a',
          room_id: '1',
          room: '방1',
          text: '진짜 짜증나',
          author_id: 'u3',
          name: '불만러',
          cited: true,
        },
      ],
      forum: [
        {
          id: '9',
          author: '글쓴이',
          own: '룰루 어때요',
          comments: [
            { id: 'c1', author: '추천러', text: '좋아요' },
            { id: 'c2', author: '구경꾼', text: '룰루 저도 궁금' },
          ],
          cited: ['c1'],
        },
      ],
    },
  ).read(period);
  expect(read.records.map(({ id, people }) => [id, people])).toEqual(
    expect.arrayContaining([
      ['a', ['kakao:1:u3']],
      ['9', ['pokergosu:추천러']],
    ]),
  );
});
