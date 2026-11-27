import type { Detail } from '@app/shared/monitoring/contracts/api';
import type { KeywordPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import { correctedOpinionDetail } from '@app/shared/monitoring/domain/opinion-aspect';
import { describe, expect, it } from 'vitest';
import {
  type ClassifierVerdict,
  checkedEvidence,
  classifierSystem,
  conversationPrompt,
} from './classifier-prompt.js';

const policy = {
  version: 1,
  keywords: ['룰루'],
  keyword_groups: [
    { id: 'lulu', kind: 'service', name: '포커룰루', keywords: ['포커룰루', '룰루'] },
  ],
  sources: { kakao: { disabled: [] }, pokergosu: { disabled: [] } },
} as unknown as KeywordPolicy;

const verdict = (evidence: ClassifierVerdict['evidence']): ClassifierVerdict => ({
  verdict: 'negative',
  summary: '요지',
  reason: '근거',
  aspect: 'fairness',
  strength: 'strong',
  evidence,
});

describe('AI classifier prompt', () => {
  it('keeps the fixed criteria free of per-request values so the cache can hold', () => {
    expect(classifierSystem).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(classifierSystem).toContain('excluded');
  });

  it('lists conversation lines with ids, marks the keyword line and skips background', () => {
    const detail = {
      conversation: { room: '테스트방' },
      messages: [
        {
          id: '1',
          author: 'A',
          text: '룰루 백도어 너무 잘 뜸',
          time: 0,
          anchor: true,
          own: false,
          background: false,
          phase: 'discussion',
        },
        {
          id: '2',
          author: 'B',
          text: '광고',
          time: 0,
          own: false,
          background: true,
          phase: 'before',
        },
      ],
    } as unknown as Detail;
    const prompt = conversationPrompt(detail, '포커룰루', policy);
    expect(prompt).toContain('분석 대상: 포커룰루');
    expect(prompt).toContain('[1]');
    expect(prompt).toContain('(키워드)');
    expect(prompt).not.toContain('[2]');
  });

  it('drops evidence the source text does not contain', () => {
    const texts = new Map([['1', '룰루 백도어 너무 잘 뜸']]);
    expect(
      checkedEvidence(
        verdict([
          { id: '1', quote: '백도어 너무 잘 뜸' },
          { id: '1', quote: '지어낸 문장' },
          { id: '9', quote: '룰루' },
        ]),
        texts,
      ),
    ).toEqual([{ id: '1', quote: '백도어 너무 잘 뜸' }]);
  });
});

describe('corrected opinion detail', () => {
  it('takes sent detail, keeps old detail for the same label and clears it on a relabel', () => {
    const current = { label: 'negative', aspect: 'reward' as const, strength: 'light' as const };
    expect(correctedOpinionDetail(current, { verdict: 'positive', aspect: 'person' })).toEqual({
      aspect: 'person',
    });
    expect(correctedOpinionDetail(current, { verdict: 'negative' })).toEqual({
      aspect: 'reward',
      strength: 'light',
    });
    expect(correctedOpinionDetail(current, { verdict: 'positive' })).toEqual({});
  });
});
