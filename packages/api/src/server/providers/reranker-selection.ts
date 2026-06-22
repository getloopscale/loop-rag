/**
 * r4-api-reranking T1.1 — shared Reranker selection helper.
 * Mirrors `embedder-selection.ts` / `llm-provider-selection.ts` at the role level.
 *
 * Selection rule (ADR D2):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else: local cross-encoder when `LOOPKNOWLEDGE_RERANKER=local` (opt-in — the
 *      local reranker dynamic-imports `@huggingface/transformers` and downloads
 *      a model on first use, so it MUST be explicitly enabled).
 *   3. Else: stub reranker (identity passthrough — CI/dev default, zero cost).
 *
 * Pure selection, ≤ 30 LoC — no logging, no side-effects. The reranker is ALWAYS
 * resolved (stub default), so `PipelineDeps.reranker` is never undefined in
 * production and rerank fires whenever `rerank=true` is requested.
 */
import {
  createLocalReranker,
  createStubReranker,
} from 'looprag/rerankers';
import type { Reranker } from 'looprag/rerankers';

export interface SelectRerankerOptions {
  /** Explicit Reranker injection (test seam). Wins over env-based pick. */
  readonly explicit?: Reranker;
  /** Env source. Defaults to `process.env` when omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

export function selectReranker(opts: SelectRerankerOptions = {}): Reranker {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  return env['LOOPKNOWLEDGE_RERANKER'] === 'local' ? createLocalReranker({}) : createStubReranker();
}
