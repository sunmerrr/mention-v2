import { z } from 'zod';
import type { Conversation, Label, Origin, Overview, Scope } from '../domain/model';
import { type OpinionDetail, opinionDetailSchema } from '../domain/opinion-aspect';
export const scopeSchema = z.object({
  day: z
    .string()
    .refine((value) => value === '' || z.iso.date().safeParse(value).success, 'Invalid date')
    .default(''),
  target: z.string().max(100).default(''),
});
export const listSchema = scopeSchema.extend({
  mention: z.string().trim().max(200).optional(),
  /** Words to find in the conversation's messages. */
  q: z.string().trim().max(100).optional(),
  status: z.enum(['', 'pending', 'unclassified', 'recheck', 'classified', 'excluded']).optional(),
  label: z
    .enum(['', 'positive', 'negative', 'neutral', 'mixed', 'uncertain', 'unreviewed', 'excluded'])
    .default(''),
  /** Inclusive Korean-day range, used to open one reporting week's opinions. */
  from: z
    .string()
    .refine((value) => value === '' || z.iso.date().safeParse(value).success)
    .default(''),
  through: z
    .string()
    .refine((value) => value === '' || z.iso.date().safeParse(value).success)
    .default(''),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});
export type ListInput = z.infer<typeof listSchema>;
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
  capturedAt: string;
  source: 'legacy' | 'synthetic';
}
export interface Message {
  id: string;
  author: string;
  text: string;
  time: number;
  phase: string;
  background: boolean;
  backgroundLabel?: string;
  own: boolean;
  relation?: string;
  anchor?: boolean;
  promotionReference?: {
    logId: string;
    at: number;
    keywords: string[];
    targets: string[];
    method: 'explicit_reply' | 'topic_candidate';
    ambiguousTargets: boolean;
  };
  photos?: { url: string; thumbnail?: string | null }[];
}
export interface Detail {
  conversation: Conversation;
  messages: Message[];
  limited: boolean;
  promotionFollowupNeeded?: boolean;
  before: number;
  after: number;
  contextPaging?: { beforeTotal: number; afterTotal: number };
  source: 'legacy' | 'synthetic';
  episodes?: { id: string; title: string }[];
}
export interface Classification extends OpinionDetail {
  id: string;
  conversationId: string;
  target: string;
  label: Label;
  summary: string;
  origin: Origin | null;
  stale: boolean;
  expected: string;
  room: string;
  at: number;
  /**
   * The messages (Kakao log ids) or post and comment ids an AI verdict rests on, so people are
   * counted by who voiced the opinion rather than everyone who wrote the keyword. People's
   * labels carry none.
   */
  evidence?: { id: string; quote: string }[];
  history: {
    at: string;
    origin: Origin | null;
    before: string;
    after: string;
    note: string;
  }[];
}
export const correctionSchema = z.object({
  id: z.string().min(1).max(100),
  service: z.string().min(1).max(100),
  verdict: z.enum(['positive', 'negative', 'neutral', 'mixed', 'uncertain', 'excluded']),
  summary: z.string().max(2800),
  expected: z.string().min(1).max(200),
  request_id: z.string().uuid(),
  origin: z.enum(['ai', 'human']).optional(),
  ...opinionDetailSchema,
  evidence: z
    .array(
      z.object({
        log_id: z.string().min(1).max(100),
        quote: z.string().min(1).max(2000),
      }),
    )
    .min(1)
    .max(5)
    .optional(),
});
export type Correction = z.infer<typeof correctionSchema>;
export interface Metadata {
  targets: { name: string; aliases: string[] }[];
  days: string[];
  source: 'legacy' | 'synthetic';
}
export interface OverviewPayload {
  overview: Overview;
  metadata: Metadata;
}
export type { Scope };
