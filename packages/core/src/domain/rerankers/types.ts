/**
 * Public reranker contract for `@usetheo/rag/rerankers`.
 *
 * Mirrors the Embedder/LlmProvider DIP pattern:
 *  - Interface with `provider` + `model` readonly fields
 *  - Factory functions per implementation
 *  - `RerankerError` for fail-fast (Unbreakable Rule 8)
 *
 * R2.2 resolves question #5 (reranker provider/model/interface).
 */

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

export interface RerankOptions {
  /** Max results to return after reranking. Defaults to input length. */
  top_n?: number;
  /** Optional cancellation signal. */
  signal?: AbortSignal;
}

/**
 * Reranker — re-scores and re-orders retrieval results by query relevance.
 *
 * Implementations:
 *  - `createStubReranker()` — passthrough (CI/test)
 *  - `createLocalReranker({model?})` — local cross-encoder via @huggingface/transformers
 */
export interface Reranker {
  readonly provider: string;
  readonly model: string;
  /**
   * Re-score chunks against the query and return sorted by relevance (desc).
   * Each returned chunk has `rerank_score` populated.
   */
  rerank(query: string, chunks: ScoredChunk[], opts?: RerankOptions): Promise<ScoredChunk[]>;
  /** Optional cleanup hook. Idempotent. */
  dispose?(): void;
}

/**
 * Domain error raised by rerankers for fail-fast scenarios.
 * Mirrors LoaderError/ChunkerError/EmbedderError/RetrieverError shape.
 */
export class RerankerError extends Error {
  override readonly name = 'RerankerError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
