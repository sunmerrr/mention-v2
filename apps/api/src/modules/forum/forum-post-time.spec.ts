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

describe('forum header byline', () => {
  it('reads the stamp and author even when the recommendation count touches the year', async () => {
    const { metadataByline } = await import('./forum-evidence.js');
    expect(
      metadataByline(
        '피망이 망고따라하네 조회 수 34추천 수 02026.11.24 14:35:13Numgi https://www.pokergosu.com/free/1004868930BB0BB첨부(1)',
      ),
    ).toEqual({ publishedAt: '2026.11.24 14:35:13', author: 'Numgi' });
    expect(
      metadataByline('제목 조회 수 5추천 수 122026.11.24 14:30:13프로 백수 https://x/1'),
    ).toEqual({ publishedAt: '2026.11.24 14:30:13', author: '프로 백수' });
    expect(metadataByline('작성자 정보 없음')).toBeNull();
  });
});

describe('forum line breaks', () => {
  it('keeps the page line breaks for reading without changing the review signature', async () => {
    const { forumDetail, forumSignature } = await import('./forum-evidence.js');
    const { pokergosuRawThreadSchema } = await import('@app/shared');
    const policy = {
      version: 1 as const,
      keywords: ['APL'],
      keyword_groups: [{ id: 'apl', name: 'APL', kind: 'event' as const, keywords: ['APL'] }],
      sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
    };
    const base = {
      id: '100465033',
      url: 'https://www.pokergosu.com/free/100465033',
      title: '제목',
      body: '첫 줄APL 둘째 줄',
      images: [],
      comments: [{ id: '1', text: '댓글 하나댓글 둘', images: [] }],
      comment_coverage: 'unknown',
      expected_comments: null,
      unavailable_comments: null,
    };
    const plain = forumDetail(pokergosuRawThreadSchema.parse(base), 1, policy);
    const lined = forumDetail(
      pokergosuRawThreadSchema.parse({
        ...base,
        formatted_body: '첫 줄\nAPL 둘째 줄',
        comments: [{ ...base.comments[0], formatted_text: '댓글 하나\n댓글 둘' }],
      }),
      1,
      policy,
    );
    expect(plain.formattedBody).toBeUndefined();
    expect(lined.formattedBody).toBe('첫 줄\nAPL 둘째 줄');
    expect(lined.comments[0]?.formattedText).toBe('댓글 하나\n댓글 둘');
    expect(lined.body).toBe(plain.body);
    expect(forumSignature(lined, 'apl', policy)).toBe(forumSignature(plain, 'apl', policy));
  });
});

describe('forum comment byline', () => {
  it('shows the author and time from the header line without changing the review signature', async () => {
    const { commentByline, forumDetail, forumSignature } = await import('./forum-evidence.js');
    const { pokergosuRawThreadSchema } = await import('@app/shared');
    expect(commentByline('둘리2026.12.04 15:17:56 @딥컷 답글달기')).toEqual({
      author: '둘리',
      publishedAt: '2026.12.04 15:17:56',
    });
    expect(commentByline('답글달기')).toBeNull();
    const policy = {
      version: 1 as const,
      keywords: ['APL'],
      keyword_groups: [{ id: 'apl', name: 'APL', kind: 'event' as const, keywords: ['APL'] }],
      sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
    };
    const base = {
      id: '100465034',
      url: 'https://www.pokergosu.com/free/100465034',
      title: '제목',
      body: 'APL 본문',
      images: [],
      comments: [{ id: '1', text: '축하해', images: [] }],
      comment_coverage: 'unknown',
      expected_comments: null,
      unavailable_comments: null,
    };
    const blank = forumDetail(pokergosuRawThreadSchema.parse(base), 1, policy);
    const lined = forumDetail(
      pokergosuRawThreadSchema.parse({
        ...base,
        comments: [{ ...base.comments[0], metadata_text: '딥컷2026.12.04 15:17:10 답글달기' }],
      }),
      1,
      policy,
    );
    expect(lined.comments[0]).toMatchObject({
      author: '딥컷',
      publishedAt: '2026.12.04 15:17:10',
    });
    expect(blank.comments[0]?.author).toBe('');
    expect(forumSignature(lined, 'apl', policy)).toBe(forumSignature(blank, 'apl', policy));
  });
});
