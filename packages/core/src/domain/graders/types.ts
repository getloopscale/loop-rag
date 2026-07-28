/**
 * Grader port for `@usetheo/rag/graders` (M0 self-rag-self-check, ADR D1).
 *
 * A `Grader` returns a binary verdict for a critique question. M0 ships the
 * groundedness check (Self-RAG ISSUP): is the generated answer supported by the
 * retrieved chunks? The port is a DIP boundary — the pipeline consumes it; the
 * LLM-backed impl satisfies it; tests inject a stub. M1 (CRAG) reuses this port.
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

/** Per-call grader options. */
export interface GradeOptions {
  /** Optional AbortSignal — propagated to the underlying LLM call. */
  signal?: AbortSignal;
  /**
   * v9-M3 review F-wire-3: the tenant this critique call belongs to, propagated to
   * `LlmProvider.generate` so the grader resolves the SAME per-`(provider, workspace)`
   * circuit as the completion it is grading. Without it every grade went out on the
   * shared `openai:__unknown__` circuit, which one noisy tenant can open — denying
   * grading to every other tenant, the counter-example ADR D2 rejects.
   */
  workspaceId?: string;
}

export interface Grader {
  /**
   * Binary groundedness verdict: is `answer` supported by `chunks`?
   * Empty `chunks` → `false` (cannot be grounded in nothing).
   */
  gradeGroundedness(
    answer: string,
    chunks: readonly ScoredChunk[],
    opts?: GradeOptions,
  ): Promise<boolean>;

  /**
   * M1 CRAG relevance gate (set-level): are `chunks` relevant enough to answer
   * `question`? Empty `chunks` → `false` (nothing relevant). One LLM call.
   */
  gradeRelevance(
    question: string,
    chunks: readonly ScoredChunk[],
    opts?: GradeOptions,
  ): Promise<boolean>;
}

/** Raised when the grader cannot produce a verdict (e.g. ungradeable LLM reply).
 * Callers treat this fail-soft (leave confidence unset) per ADR D3. */
export class GraderError extends Error {
  override readonly name = 'GraderError';
  override readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}
