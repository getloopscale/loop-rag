/**
 * WebSearch port for `@usetheo/rag/web-search` (M3 crag-web-fallback, ADR D1).
 *
 * The CRAG corpus-miss branch: when a rewrite + re-retrieve still returns zero
 * chunks (the corpus genuinely has nothing), optionally fall back to a web
 * search and answer from the web results. DIP boundary — the pipeline consumes
 * it; the Tavily-backed impl satisfies it; tests inject a stub. Mirrors the M0
 * `Grader` + M1 `QueryRewriter` ports.
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

/** Per-call web-search options. */
export interface WebSearchOptions {
  /** Max results to request (adapter default: 6). */
  readonly maxResults?: number;
  /** Tavily search depth (adapter default: 'advanced'). */
  readonly searchDepth?: 'basic' | 'advanced';
  /** Optional AbortSignal — propagated to the underlying HTTP call. */
  readonly signal?: AbortSignal;
}

export interface WebSearch {
  /**
   * Search the web for `query` and return the results as `ScoredChunk`s (one
   * per result). The adapter FAILS SOFT: any failure (timeout / 5xx / rate-limit
   * / empty / missing key) resolves to `[]`, never throws — the corrective flow
   * then keeps the original chunks (ADR D4). Empty `query` is a valid input.
   *
   * SECURITY NOTE (prompt-injection): web results are UNTRUSTED text fed into LLM
   * answer synthesis. Every web chunk is tagged `metadata.source='web'` so a
   * consumer can distinguish it from trusted corpus content. Hardening the answer
   * against adversarial web pages is the consuming Agent's responsibility — theo-rag
   * is a measurable primitive, not an orchestrator. The feature is off by default.
   */
  search(query: string, opts?: WebSearchOptions): Promise<ScoredChunk[]>;
}

/** Raised when a web search cannot produce a result. The Tavily adapter itself
 * fail-softs to `[]` (ADR D4); this type exists for callers that want to signal
 * a hard web-search failure explicitly. Mirrors `QueryRewriterError`. */
export class WebSearchError extends Error {
  override readonly name = 'WebSearchError';
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}
