import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { KeywordPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { z } from 'zod';
import { config } from '../../shared/config/index.js';
import { EvidenceRepository } from '../evidence/evidence.repository.js';
import { ForumRepository } from '../forum/forum.repository.js';
import { KeywordSettingsRepository } from '../settings/keyword-settings.repository.js';
import { type ClassifierItem, ClassifierRepository } from './classifier.repository.js';
import {
  annotationPrompt,
  annotationSchema,
  checkedEvidence,
  classifierSystem,
  conversationPrompt,
  postPrompt,
  trimmedVerdict,
  verdictSchema,
} from './classifier-prompt.js';

/** Give up on one record after this many failed attempts until the worker restarts. */
const attemptLimit = 3;

/**
 * Classifies new Kakao conversations and Pokergosu posts with Claude, then adds aspect and
 * strength to opinions decided before those fields existed. Human labels are never replaced: the
 * correction paths reject AI writes over them.
 */
@Injectable()
export class AiClassifier implements OnModuleInit {
  private readonly logger = new Logger(AiClassifier.name);
  private client?: Anthropic;
  private flight?: Promise<void>;
  private readonly failures = new Map<string, number>();
  constructor(
    private readonly queue: ClassifierRepository,
    private readonly evidence: EvidenceRepository,
    private readonly forum: ForumRepository,
    private readonly settings: KeywordSettingsRepository,
  ) {}
  onModuleInit() {
    if (config.MONITORING_EVIDENCE_BACKEND !== 'postgres') return;
    const file = config.ANTHROPIC_API_KEY_FILE;
    let apiKey = '';
    try {
      apiKey = file ? readFileSync(file, 'utf8').trim() : '';
    } catch {
      apiKey = '';
    }
    if (!apiKey) {
      this.logger.warn(
        { event: 'ai_classifier_disabled' },
        'No Anthropic API key file; AI classification is off',
      );
      return;
    }
    this.client = new Anthropic({ apiKey, maxRetries: 3 });
    this.logger.log(
      { event: 'ai_classifier_ready', model: config.AI_CLASSIFIER_MODEL },
      'AI classifier ready',
    );
  }
  @Interval('ai-classification', 60000) tick() {
    if (!this.client || this.flight) return this.flight;
    this.flight = this.run().finally(() => {
      this.flight = undefined;
    });
    return this.flight;
  }
  private async run() {
    try {
      const { policy } = await this.settings.policy();
      let budget = config.AI_CLASSIFIER_BATCH;
      for (const pick of [
        () => this.queue.unclassified('kakao', budget * 2),
        () => this.queue.unclassified('pokergosu', budget * 2),
        () => this.queue.unannotated('kakao', budget * 2),
        () => this.queue.unannotated('pokergosu', budget * 2),
      ]) {
        for (const item of await pick()) {
          if (budget <= 0) return;
          const key = `${item.source}:${item.id}:${item.target}:${item.label}`;
          if ((this.failures.get(key) ?? 0) >= attemptLimit) continue;
          budget--;
          try {
            if (item.label === 'unreviewed' || item.recheck) await this.classify(item, policy);
            else await this.annotate(item, policy);
            this.failures.delete(key);
          } catch (error) {
            this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
            this.logger.warn(
              {
                event: 'ai_classification_failed',
                source: item.source,
                id: item.id,
                target: item.target,
                error: String(error),
              },
              'AI classification failed for one record',
            );
          }
        }
      }
    } catch (error) {
      this.logger.error(
        { event: 'ai_classification_round_failed', error: String(error) },
        'AI classification round failed',
      );
    }
  }
  private async ask<T extends z.ZodType>(prompt: string, schema: T): Promise<z.infer<T>> {
    if (!this.client) throw Error('AI_CLASSIFIER_DISABLED');
    const response = await this.client.beta.messages.parse({
      model: config.AI_CLASSIFIER_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: classifierSystem, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(schema) },
    });
    this.logger.log(
      {
        event: 'ai_classifier_usage',
        model: response.model,
        input: response.usage.input_tokens,
        cached: response.usage.cache_read_input_tokens,
        output: response.usage.output_tokens,
      },
      'AI classifier call',
    );
    if (response.stop_reason === 'refusal') throw Error('AI_REFUSED');
    if (response.stop_reason === 'max_tokens') throw Error('AI_TRUNCATED');
    if (!response.parsed_output) throw Error('AI_UNPARSED');
    return response.parsed_output as z.infer<T>;
  }
  private async source(item: ClassifierItem, policy: KeywordPolicy) {
    if (item.source === 'kakao') {
      const detail = await this.evidence.detail(item.id);
      return {
        prompt: conversationPrompt(detail, item.target, policy),
        texts: new Map(detail.messages.map((m) => [m.id, m.text])),
      };
    }
    const detail = await this.forum.detail(item.id);
    if (!detail) throw Error('POST_NOT_FOUND');
    return {
      prompt: postPrompt(detail, item.target, policy),
      texts: new Map([
        [detail.post.id, `${detail.post.title}\n${detail.body}`],
        ...detail.comments.map((c) => [c.id, c.text] as [string, string]),
      ]),
    };
  }
  private async classify(item: ClassifierItem, policy: KeywordPolicy) {
    const { prompt, texts } = await this.source(item, policy);
    const verdict = trimmedVerdict(await this.ask(prompt, verdictSchema));
    const evidence = checkedEvidence(verdict, texts);
    if (!evidence.length) throw Error('AI_EVIDENCE_NOT_IN_SOURCE');
    const detail =
      verdict.verdict === 'excluded'
        ? { reason: verdict.reason }
        : { aspect: verdict.aspect, strength: verdict.strength, reason: verdict.reason };
    const common = {
      id: item.id,
      service: item.target,
      verdict: verdict.verdict,
      summary: verdict.summary,
      expected: item.expected,
      request_id: randomUUID(),
      origin: 'ai' as const,
      ...detail,
    };
    if (item.source === 'kakao')
      await this.evidence.correct({
        ...common,
        evidence: evidence.map((e) => ({ log_id: e.id, quote: e.quote })),
      });
    else await this.forum.save({ ...common, evidence });
    this.logger.log(
      {
        event: 'ai_classified',
        source: item.source,
        id: item.id,
        target: item.target,
        verdict: verdict.verdict,
      },
      'AI classified one record',
    );
  }
  private async annotate(item: ClassifierItem, policy: KeywordPolicy) {
    const { prompt } = await this.source(item, policy);
    const detail = await this.ask(
      annotationPrompt(prompt, item.label, item.summary),
      annotationSchema,
    );
    const stored = await this.queue.annotate(item, detail);
    this.logger.log(
      { event: 'ai_annotated', source: item.source, id: item.id, target: item.target, stored },
      'AI added aspect and strength',
    );
  }
}
