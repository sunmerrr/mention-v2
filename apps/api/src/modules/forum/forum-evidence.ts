import { createHash } from 'node:crypto';
import type { PokergosuRawThread } from '@app/shared';
import type { ForumEvaluation } from '@app/shared/monitoring/contracts/forum-opinions';
import {
  type KeywordPolicy,
  policyMatcher,
  sourceKeywords,
} from '@app/shared/monitoring/contracts/keyword-policy';
import type { PokergosuDetail, PokergosuImage } from '@app/shared/monitoring/contracts/pokergosu';
import { supportedPokergosuImage } from '@app/shared/monitoring/domain/pokergosu-media';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = (word: string) =>
  word
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._-]+/g, '');
const image = (i: PokergosuRawThread['images'][number]): PokergosuImage => ({
  ...i,
  key: createHash('sha256').update(i.url).digest('hex'),
  state: supportedPokergosuImage(i.url) ? 'not_cached' : 'unsupported',
});

/**
 * The board's header line, e.g. `제목 조회 수 34추천 수 02026.11.24 14:35:13Numgi https://…`. The
 * recommendation count runs straight into the year, so the stamp is found by its own shape.
 */
export function metadataByline(text: string) {
  const found = /(\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2})(.{1,60}?) https?:\/\//.exec(text);
  const author = found?.[2]?.trim();
  return found?.[1] && author ? { publishedAt: found[1], author } : null;
}

/** A comment's header line, e.g. `둘리2026.12.04 15:17:56 @딥컷 답글달기`. */
export function commentByline(text: string) {
  const found = /^(.{1,60}?)(\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2})/.exec(text.trim());
  const author = found?.[1]?.trim();
  return found?.[2] && author ? { publishedAt: found[2], author } : null;
}

/** Preserve the old public DTO contract; raw inbox retains every captured comment. */
export function forumDetail(
  raw: PokergosuRawThread,
  checkedAt: number,
  policy: KeywordPolicy,
): PokergosuDetail {
  const matchText = policyMatcher(policy, 'pokergosu');
  const own = matchText(`${raw.title}\n${raw.body}`).keywords;
  const comments = raw.comments.map((c) => {
    // The collector leaves comment author and time blank; the header line still carries both.
    const byline = !c.author && !c.published_at ? commentByline(c.metadata_text) : null;
    return {
      id: c.id,
      author: c.author || byline?.author || '',
      publishedAt: c.published_at || byline?.publishedAt || null,
      ...(byline ? { bylineRecovered: true } : {}),
      text: c.text,
      ...(c.formatted_text ? { formattedText: c.formatted_text } : {}),
      hasMedia: c.has_media,
      images: c.images.map(image),
      imagesSkipped: c.images_skipped,
      keywords: matchText(c.text).keywords,
      parentId: c.parent_id ?? null,
    };
  });
  const keywords = [...new Set([...own, ...comments.flatMap((c) => c.keywords)])].sort();
  // Some captures leave the post's author and time empty; the header line still carries both.
  const byline = raw.author && raw.published_at ? null : metadataByline(raw.metadata_text);
  return {
    post: {
      id: raw.id,
      url: raw.url,
      title: raw.title,
      author: raw.author || byline?.author || '',
      publishedAt: raw.published_at || byline?.publishedAt || null,
      checkedAt,
      excerpt: raw.body.slice(0, 240),
      keywords,
      matched: keywords.length > 0,
      commentCount: comments.length,
      matchedComments: comments.filter((c) => c.keywords.length).length,
      imageCount: raw.images.length + comments.reduce((n, c) => n + c.images.length, 0),
    },
    body: raw.body,
    // Display only: the signature below keeps using `body`, so existing reviews stay current.
    ...(raw.formatted_body ? { formattedBody: raw.formatted_body } : {}),
    images: raw.images.map(image),
    imagesSkipped: raw.images_skipped,
    comments: comments.slice(0, 100),
    commentsLimited: comments.length > 100,
    coverage: raw.comment_coverage,
    reportedComments: raw.reported_comments ?? null,
    skippedComments: raw.skipped_comments.length,
    unavailableComments: raw.unavailable_comments ?? 0,
  };
}

/** Byte-compatible with the original forum evidence signature. */
export function forumSignature(detail: PokergosuDetail, targetId: string, policy: KeywordPolicy) {
  const target = policy.keyword_groups.find((g) => g.id === targetId);
  return hash([
    targetId,
    target?.keywords.filter((w) => detail.post.keywords.some((k) => identity(k) === identity(w))),
    detail.post.title,
    detail.post.author,
    detail.post.publishedAt,
    detail.body,
    detail.images.map((i) => i.url),
    // Recovered bylines are display-only, so existing human reviews stay current.
    detail.comments.map((c) => [
      c.id,
      c.bylineRecovered ? '' : c.author,
      c.bylineRecovered ? null : c.publishedAt,
      c.text,
      c.images.map((i) => i.url),
    ]),
    detail.coverage,
    detail.commentsLimited,
    detail.skippedComments,
    detail.unavailableComments,
  ]);
}

export type RetainedForumReview = { signature: string; evaluation: ForumEvaluation };
/** Removed targets stay retained separately and can reappear without losing human work. */
export function forumEvaluations(
  detail: PokergosuDetail,
  policy: KeywordPolicy,
  retained: Map<string, RetainedForumReview>,
  previous?: PokergosuDetail,
  revision = 0,
) {
  const active = new Set(sourceKeywords(policy, 'pokergosu').map(identity));
  const hits = new Set(detail.post.keywords.filter((w) => active.has(identity(w))).map(identity));
  return policy.keyword_groups
    .filter((g) => g.keywords.some((w) => hits.has(identity(w))))
    .map((target) => {
      const signature = forumSignature(detail, target.id, policy);
      const legacy = previous?.evaluations?.find((e) => e.targetId === target.id);
      const saved =
        retained.get(target.id) ??
        (legacy && previous
          ? {
              signature: forumSignature(previous, target.id, policy),
              evaluation: legacy,
            }
          : undefined);
      const old = saved?.evaluation;
      const changed = !!saved && saved.signature !== signature;
      const date = detail.post.publishedAt;
      const at = date
        ? Date.parse(
            /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date)
              ? date.replace(' ', 'T') + '+09:00'
              : date,
          )
        : NaN;
      const value: ForumEvaluation = {
        id: `${detail.post.id}:${target.id}`,
        conversationId: detail.post.id,
        targetId: target.id,
        target: target.name,
        label: old?.label ?? 'unreviewed',
        summary: old?.summary ?? '',
        origin: old?.origin ?? null,
        stale: (old?.stale ?? false) || changed,
        expected:
          old && !changed && old.target === target.name
            ? old.expected
            : hash([
                signature,
                revision,
                old?.label ?? 'unreviewed',
                old?.summary ?? '',
                old?.origin ?? null,
                old?.expected ?? null,
              ]),
        room: '포커고수 자유게시판',
        at: Number.isFinite(at) ? at : detail.post.checkedAt,
        history: old?.history ?? [],
        // The detail of the kept label travels with it: a rebuilt post is not a new judgement.
        ...(old?.aspect ? { aspect: old.aspect } : {}),
        ...(old?.strength ? { strength: old.strength } : {}),
        ...(old?.reason ? { reason: old.reason } : {}),
        ...(old?.topic ? { topic: old.topic } : {}),
        ...(old?.evidence ? { evidence: old.evidence } : {}),
      };
      return { signature, evaluation: value };
    });
}
