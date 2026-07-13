/**
 * ROADMAP-v7 M0 — shared QueryClassifier selection helper. Mirrors `grader-selection.ts`
 * at the role level.
 *
 * Selection rule (ADR-M0-1/M0-4, extended by ADR-M2-1/M2-5):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else, when the router is ENABLED (`THEORAG_QUERY_ROUTER` on, read at the composition root):
 *      the LLM classifier when an `llmProvider` is present (bounded: sha-cache + ceiling + HEURISTIC
 *      fallback — M2); otherwise the heuristic classifier (zero new deps).
 *   3. Else `undefined` → the router intercept is a no-op → answer/retrieval byte-identical.
 *
 * Pure selection, no side-effects.
 */
import type { Cache } from '@usetheo/rag/caches';
import type { LlmProvider } from '@usetheo/rag/llm-providers';
import { createHeuristicQueryClassifier, createLlmQueryClassifier } from '@usetheo/rag/query-classifier';
import type { QueryClassifier } from '@usetheo/rag/query-classifier';

export interface SelectQueryClassifierOptions {
  /** Explicit QueryClassifier injection (test seam). Wins over the default. */
  readonly explicit?: QueryClassifier;
  /** Whether the router is enabled (composition root passes `isEnvFlagTrue(THEORAG_QUERY_ROUTER)`). */
  readonly enabled?: boolean;
  /** When present (and enabled), the LLM classifier reuses this provider (heuristic is the fallback). */
  readonly llmProvider?: LlmProvider;
  /** Optional sha-cache for the LLM classifier (repeat query → zero LLM). */
  readonly cache?: Cache;
  /** Optional fail-closed token ceiling for the LLM classifier. */
  readonly tokenCap?: number;
}

export function selectQueryClassifier(opts: SelectQueryClassifierOptions = {}): QueryClassifier | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  if (opts.enabled !== true) return undefined;
  if (opts.llmProvider !== undefined) {
    // M2: bounded LLM classifier (semantic multi_hop discrimination), heuristic fallback baked in.
    return createLlmQueryClassifier(opts.llmProvider, {
      ...(opts.cache !== undefined ? { cache: opts.cache } : {}),
      ...(opts.tokenCap !== undefined ? { tokenCap: opts.tokenCap } : {}),
    });
  }
  return createHeuristicQueryClassifier();
}
