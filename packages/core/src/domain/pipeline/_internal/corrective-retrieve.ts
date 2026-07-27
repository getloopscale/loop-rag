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

/** Errors that must NOT be fail-softed: an abort (caller cancelled) and a genuine
 * retrieval/rerank infra outage on the re-retrieve (an outage IS an error, not a
 * best-effort miss — plan Failure-scenarios row 3). These propagate unwrapped. */
function mustPropagate(e: unknown): boolean {
  return (
    e instanceof Error &&
    (e.name === 'AbortError' || e.name === 'RetrieverError' || e.name === 'RerankerError')
  );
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

  // v9-M3 review F-wire-3: the tenant rides into the CRAG critique calls (relevance
  // grade + query rewrite). Both went out untenanted, so both resolved the shared
  // `openai:__unknown__` circuit instead of the caller's own — ADR D2's counter-example.
  const gradeOpts = {
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
  };
  try {
    const relevant = await deps.grader.gradeRelevance(question, chunks, gradeOpts);
    if (!relevant) {
      const rewritten = await deps.rewriter.rewrite(question, gradeOpts);
      const reRetrieved = await queryImpl(deps, rewritten, opts); // bounded: one re-retrieve
      // EC-1: only adopt the re-retrieved set when non-empty; a rewrite that
      // finds nothing must not make the answer worse than the original retrieval.
      if (reRetrieved.length > 0) return reRetrieved;
      // M3 crag-web-fallback (ADR D3): genuine corpus-miss — fall back to a web
      // search when the flag is on AND a webSearch port is injected. Searches with
      // the ORIGINAL `question` (natural language serves web engines better than
      // the retrieval-tuned rewrite, EC-1). The adapter fail-softs to [] (D4), so
      // a web miss keeps the original chunks — never worse than today.
      if (opts.corrective_web_fallback === true && deps.webSearch !== undefined) {
        const webOpts = opts.signal !== undefined ? { signal: opts.signal } : {};
        const web = await deps.webSearch.search(question, webOpts);
        if (web.length > 0) return web;
      }
      return chunks;
    }
  } catch (e) {
    // Abort + genuine retrieval/rerank outage on the re-retrieve must reject;
    // fail-soft only on a grader/rewriter (best-effort) failure.
    if (mustPropagate(e)) throw e;
    // fail-soft → original chunks
  }
  return chunks;
}
