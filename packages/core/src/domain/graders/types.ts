/**
 * Grader port for `looprag-core/graders` (M0 self-rag-self-check, ADR D1).
 *
 * A `Grader` returns a binary verdict for a critique question. M0 ships the
 * groundedness check (Self-RAG ISSUP): is the generated answer supported by the
 * retrieved chunks? The port is a DIP boundary — the pipeline consumes it; the
 * LLM-backed impl satisfies it; tests inject a stub. M1 (CRAG) reuses this port.
 */
import type { ScoredChunk } from 'looprag-contract/chunk';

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

/** Options of the groundedness check. */
export interface GroundednessOptions extends GradeOptions {
  /**
   * What the person asked. An answer may rely on facts of the question, such as a date, and
   * without it the grader rejects them as unsupported.
   */
  question?: string;
}

export interface Grader {
  /**
   * Binary groundedness verdict: is `answer` supported by `chunks`?
   * Empty `chunks` → `false` (cannot be grounded in nothing).
   */
  gradeGroundedness(
    answer: string,
    chunks: readonly ScoredChunk[],
    opts?: GroundednessOptions,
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

  /**
   * M10 T2.1: *answer relevancy*: is the ANSWER relevant to the QUESTION?
   *
   * Distinct from `gradeRelevance`, which compares CONTEXT vs question. They are not the same
   * measure, and confusing them makes the report say "answer relevancy" while measuring something
   * else: the most expensive failure mode of a harness, because the number looks right.
   * `llama-index` keeps the two separate for the same reason (`answer_relevancy.py` vs
   * `context_relevancy.py`).
   *
   * OPTIONAL by necessity, not by convenience: adding a required method to this
   * interface is a breaking change for every implementer, and 12 files of this repository
   * implement it, seven of them with inline object literals in tests. Whoever does not implement it
   * simply does not measure this metric (the evaluator reports `null`).
   */
  gradeAnswerRelevance?(
    question: string,
    answer: string,
    opts?: GradeOptions,
  ): Promise<boolean>;

  /**
   * M10 T2.1: *correctness* on a scale of 1 to 5 against a reference answer.
   *
   * Returns the NUMBER, not a boolean, and the cutoff stays with the caller. The aggregate metric
   * needs the mean of the scores; with a boolean that information is lost at the source and does not
   * come back. The scale and anchors follow `correctness.py:29-41` of llama-index, where 1 is
   * "not relevant", 2-3 "relevant but contains a mistake" and 4-5 "relevant and correct".
   */
  gradeCorrectness?(
    question: string,
    answer: string,
    reference: string,
    opts?: GradeOptions,
  ): Promise<number>;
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
