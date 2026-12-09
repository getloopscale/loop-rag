/**
 * M1 crag-corrective T3.1 — shared QueryRewriter selection helper.
 * Mirrors `grader-selection.ts` at the role level.
 *
 * Selection rule (ADR D1):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else: an LLM-backed query rewriter reusing the SAME `LlmProvider` already
 *      selected for answer generation (zero new deps).
 *
 * Pure selection, no side-effects. Invoked only when a request sets
 * `corrective=true`; with the deterministic stub LLM provider corrective fail-softs.
 */
import type { LlmProvider } from 'looprag-core/llm-providers';
import { createLlmQueryRewriter } from 'looprag-core/query-rewriter';
import type { QueryRewriter } from 'looprag-core/query-rewriter';

export interface SelectQueryRewriterOptions {
  /** Explicit QueryRewriter injection (test seam). Wins over the default. */
  readonly explicit?: QueryRewriter;
  /** The LlmProvider the default rewriter reuses. Required when no explicit rewriter. */
  readonly llmProvider?: LlmProvider;
}

export function selectQueryRewriter(opts: SelectQueryRewriterOptions = {}): QueryRewriter | undefined {
  if (opts.explicit !== undefined) return opts.explicit;
  if (opts.llmProvider !== undefined) return createLlmQueryRewriter(opts.llmProvider);
  return undefined;
}
