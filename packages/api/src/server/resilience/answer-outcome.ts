/**
 * Map a `/v1/answers` failure to an external-call outcome label (v9-M3 T1.2).
 *
 * Extracted from the handler for two reasons: `answers.ts` is against the 500-line
 * budget in `rules/architecture.md`, and "which failures count as PROVIDER failures" is
 * a decision worth testing on its own rather than only through an HTTP round trip.
 */
import { EmbedderError } from '@usetheo/rag/embedders';
import { LlmProviderError } from '@usetheo/rag/llm-providers';
import { explainExternalFailure } from '@usetheo/rag/resilience';

import type { ExternalCallOutcome } from './external-call-metrics.js';

/**
 * @returns the outcome to count, or `undefined` when the failure is NOT an external
 *          provider failure and must not be counted at all.
 *
 * The `undefined` case is the load-bearing one. A `PipelineError` is our own
 * orchestration failing and a `RetrieverError` is Postgres; neither says anything about
 * provider health. Counting them would inflate the error rate that T2.2's breaker
 * threshold is derived from — and, because no classifier rule matches their shape, each
 * would register as `unclassified`, firing the EC-3 "a vendor error shape is escaping
 * the classifier" alarm for something that was never a vendor error.
 */
export function classifyAnswerFailureOutcome(err: unknown): ExternalCallOutcome | undefined {
  if (!(err instanceof LlmProviderError) && !(err instanceof EmbedderError)) return undefined;

  // T1.1's classifier decides the label, so this metric and the breaker that consumes
  // the same function agree by construction rather than by convention (ADR D7).
  const explained = explainExternalFailure(err);
  if (!explained.matched) return 'unclassified';
  return explained.class === 'retryable' ? 'retryable_failure' : 'terminal_failure';
}
