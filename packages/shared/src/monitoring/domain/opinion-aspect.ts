import { z } from 'zod';

/** What an opinion is about, so a briefing can tell a fan's cheer from a complaint about the service. */
export const opinionAspects = [
  'service',
  'reward',
  'operation',
  'fairness',
  'person',
  'match',
  'other',
] as const;
export type OpinionAspect = (typeof opinionAspects)[number];
export const opinionAspectNames: Record<OpinionAspect, string> = {
  service: '서비스·기능',
  reward: '보상·이벤트',
  operation: '운영·정책',
  fairness: '공정성·확률',
  person: '인물·팬심',
  match: '경기·결과',
  other: '기타',
};

/** A clear judgement from experience versus a passing reaction, cheer or joke. */
export const opinionStrengths = ['strong', 'light'] as const;
export type OpinionStrength = (typeof opinionStrengths)[number];
export const opinionStrengthNames: Record<OpinionStrength, string> = {
  strong: '뚜렷한 의견',
  light: '가벼운 반응',
};

/**
 * What a complaint or praise is about in the community's own terms ("티켓 시상·남발"), so a
 * briefing can group judgements by matter. Free text: the list of topics grows with the issues.
 */
export const OPINION_TOPIC_MAX = 20;

/** Optional fields every classification may carry; older records simply lack them. */
export const opinionDetailSchema = {
  aspect: z.enum(opinionAspects).optional(),
  strength: z.enum(opinionStrengths).optional(),
  reason: z.string().max(2000).optional(),
  topic: z.string().trim().min(1).max(OPINION_TOPIC_MAX).optional(),
};
export interface OpinionDetail {
  aspect?: OpinionAspect;
  strength?: OpinionStrength;
  /** Why the label was chosen; the summary stays a short gist for readers. */
  reason?: string;
  topic?: string;
}

/**
 * The detail a saved correction leaves behind: what it sent, or, when it sent none, the previous
 * detail as long as the label did not change (a human relabel without detail clears stale detail).
 */
export function correctedOpinionDetail(
  current: OpinionDetail & { label: string },
  input: OpinionDetail & { verdict: string },
): OpinionDetail {
  const sent = input.aspect || input.strength || input.reason || input.topic;
  const source: OpinionDetail = sent ? input : current.label === input.verdict ? current : {};
  // A person adjusting the aspect of an unchanged label does not unsay what it is about.
  const topic = source.topic ?? (current.label === input.verdict ? current.topic : undefined);
  return {
    ...(source.aspect ? { aspect: source.aspect } : {}),
    ...(source.strength ? { strength: source.strength } : {}),
    ...(source.reason ? { reason: source.reason } : {}),
    ...(topic ? { topic } : {}),
  };
}

/** One count of positive or negative opinions sharing a target, aspect and strength. */
export interface AspectCount {
  target: string;
  label: 'positive' | 'negative';
  aspect: OpinionAspect | null;
  strength: OpinionStrength | null;
  n: number;
}
export interface AspectSide {
  total: number;
  strong: number;
  light: number;
}
export interface AspectRow {
  /** null gathers opinions decided before aspects were recorded. */
  aspect: OpinionAspect | null;
  positive: AspectSide;
  negative: AspectSide;
}
const side = (): AspectSide => ({ total: 0, strong: 0, light: 0 });
const asAspect = (value: unknown) => opinionAspects.find((aspect) => aspect === value) ?? null;
const asStrength = (value: unknown) =>
  opinionStrengths.find((strength) => strength === value) ?? null;

/** Per target, aspects ordered by how many opinions they drew; unrecorded aspects go last. */
export function aspectBreakdown(targets: readonly string[], counts: readonly AspectCount[]) {
  return targets.map((target) => {
    const rows = new Map<OpinionAspect | null, AspectRow>();
    for (const count of counts) {
      if (count.target !== target || count.n <= 0) continue;
      const aspect = asAspect(count.aspect);
      const row = rows.get(aspect) ?? { aspect, positive: side(), negative: side() };
      const part = row[count.label];
      part.total += count.n;
      const strength = asStrength(count.strength);
      if (strength) part[strength] += count.n;
      rows.set(aspect, row);
    }
    const ordered = [...rows.values()].sort(
      (a, b) =>
        Number(a.aspect === null) - Number(b.aspect === null) ||
        b.positive.total + b.negative.total - (a.positive.total + a.negative.total) ||
        opinionAspects.indexOf(a.aspect ?? 'other') - opinionAspects.indexOf(b.aspect ?? 'other'),
    );
    return { target, rows: ordered };
  });
}
