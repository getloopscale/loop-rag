/**
 * QueryRewriter port for `looprag-core/query-rewriter` (M1 crag-corrective).
 *
 * The CRAG `transform_query` step: reformulate a question to retrieve better
 * chunks when the first retrieval was judged irrelevant. DIP boundary — the
 * pipeline consumes it; the LLM-backed impl satisfies it; tests inject a stub.
 */

/** Per-call options. */
export interface RewriteOptions {
  /** Optional AbortSignal — propagated to the underlying LLM call. */
  signal?: AbortSignal;
  /**
   * v9-M3 review F-wire-3: the tenant this rewrite belongs to, propagated to
   * `LlmProvider.generate` so the rewrite resolves the SAME per-`(provider, workspace)`
   * circuit as the completion it serves, instead of the shared `openai:__unknown__` one.
   */
  workspaceId?: string;
}

export interface QueryRewriter {
  /** Rewrite `question` to improve retrieval; preserves user intent. Returns a
   * non-empty reformulated question (throws QueryRewriterError on a blank reply). */
  rewrite(question: string, opts?: RewriteOptions): Promise<string>;
}

/** Raised when the rewriter cannot produce a rewrite. Callers treat this
 * fail-soft (keep the original chunks) per crag-corrective ADR D3. */
export class QueryRewriterError extends Error {
  override readonly name = 'QueryRewriterError';
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}
