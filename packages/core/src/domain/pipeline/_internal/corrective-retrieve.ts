/**
 * CRAG corrective retrieval (M1 crag-corrective, ADR D1/D2/D3).
 *
 * retrieve → grade relevance → if not relevant, rewrite the query + re-retrieve
 * ONCE → return the best chunks. Bounded (one rewrite + one re-retrieve, no loop)
 * and fail-soft (a grader/rewriter failure falls back to the original chunks;
 * corrective never fails the answer). Abort propagates (rejects), mirroring M0.
 *
 * Plain sequential function — no graph framework (blueprint stages-not-graph ADR;
 * Unbreakable Rule 9).
 */
import type { ScoredChunk } from '../../../contract/chunk/scored-chunk.js';
import { queryImpl } from '../query.js';
import type { AnswerOptions, PipelineDeps } from '../types.js';

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Retrieve chunks for `question`, applying the CRAG corrective loop when
 * `opts.corrective` is set and both a grader and a rewriter are injected.
 */
export async function correctiveRetrieve(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): Promise<ScoredChunk[]> {
  const chunks = await queryImpl(deps, question, opts);

  // EC-2: skip the whole block (including the grade LLM call) when corrective is
  // off OR either port is missing — grading is wasted if we cannot act on it.
  if (opts.corrective !== true || deps.grader === undefined || deps.rewriter === undefined) {
    return chunks;
  }

  const gradeOpts = opts.signal !== undefined ? { signal: opts.signal } : {};
  try {
    const relevant = await deps.grader.gradeRelevance(question, chunks, gradeOpts);
    if (!relevant) {
      const rewritten = await deps.rewriter.rewrite(question, gradeOpts);
      const reRetrieved = await queryImpl(deps, rewritten, opts); // bounded: one re-retrieve
      // EC-1: only adopt the re-retrieved set when non-empty; a rewrite that
      // finds nothing must not make the answer worse than the original retrieval
      // (the genuine corpus-miss case is M3's web fallback).
      return reRetrieved.length > 0 ? reRetrieved : chunks;
    }
  } catch (e) {
    // Abort must reject (the caller cancelled); fail-soft only on grader/rewriter failure.
    if (isAbort(e)) throw e;
    // fail-soft → original chunks
  }
  return chunks;
}
