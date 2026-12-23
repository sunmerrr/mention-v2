import { describe, expect, it } from 'vitest';

describe('forum evaluations on a rebuilt post', () => {
  it('keeps the aspect, strength, reason and evidence of a kept label', async () => {
    const { forumDetail, forumEvaluations, forumSignature } = await import('./forum-evidence.js');
    const { pokergosuRawThreadSchema } = await import('@app/shared');
    const policy = {
      version: 1 as const,
      keywords: ['APL'],
      keyword_groups: [{ id: 'apl', name: 'APL', kind: 'event' as const, keywords: ['APL'] }],
      sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
    };
    const raw = pokergosuRawThreadSchema.parse({
      id: '100465040',
      url: 'https://www.pokergosu.com/free/100465040',
      title: '제목',
      body: 'APL 본문',
      images: [],
      comments: [],
      comment_coverage: 'unknown',
      expected_comments: null,
      unavailable_comments: null,
    });
    const detail = forumDetail(raw, 1, policy);
    const [fresh] = forumEvaluations(detail, policy, new Map());
    expect(fresh?.evaluation.label).toBe('unreviewed');
    expect(fresh?.evaluation).not.toHaveProperty('aspect');

    const judged = {
      // biome-ignore lint/style/noNonNullAssertion: asserted above
      ...fresh!.evaluation,
      label: 'negative' as const,
      summary: '운영 비판',
      origin: 'ai' as const,
      aspect: 'operation' as const,
      strength: 'strong' as const,
      reason: '덱 사고를 지적',
      evidence: [{ id: '100465040', quote: 'APL 본문' }],
    };
    const retained = new Map([
      ['apl', { signature: forumSignature(detail, 'apl', policy), evaluation: judged }],
    ]);
    // The same post checked again later: the label and everything said about it stay.
    const [again] = forumEvaluations(forumDetail(raw, 2, policy), policy, retained, detail, 1);
    expect(again?.evaluation).toMatchObject({
      label: 'negative',
      stale: false,
      expected: judged.expected,
      aspect: 'operation',
      strength: 'strong',
      reason: '덱 사고를 지적',
      evidence: [{ id: '100465040', quote: 'APL 본문' }],
    });
  });
});
