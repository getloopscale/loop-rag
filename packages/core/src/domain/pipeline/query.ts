/**
 * Query pipeline — thin wrapper composing embedder.embed (delegated
 * inside R1.4 retriever) → retriever.retrieve.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.3 + ADR D1. Most logic
 * delegates to R1.4 `createVectorRetriever` — this file just enforces
 * input validation and error layering.
 */

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import { PipelineError } from './types.js';
import type { PipelineDeps, QueryOptions } from './types.js';

const DEFAULT_TOP_K = 5;

export async function queryImpl(
  deps: PipelineDeps,
  question: string,
  opts: QueryOptions = {},
): Promise<ScoredChunk[]> {
  if (!question || question.trim().length === 0) {
    throw new PipelineError('query question must be non-empty', null, { question });
  }
  try {
    const chunks = await deps.retriever.retrieve(
      {
        query: question,
        top_k: opts.top_k ?? DEFAULT_TOP_K,
        // M23: honor the caller-selected strategy; default 'vector' keeps every
        // existing caller byte-identical. correctiveRetrieve forwards the same opts,
        // so both the direct and corrective (rewrite→re-retrieve) paths are covered.
        strategy: opts.strategy ?? 'vector',
        rerank: false, // retriever-level rerank stays false; pipeline handles it
        // M10 — thread the activated retrieval knobs from the pipeline options.
        recency_bias: opts.recency_bias ?? false,
        ...(opts.max_chunks_per_document !== undefined
          ? { max_chunks_per_document: opts.max_chunks_per_document }
          : {}),
        ...(opts.filter && { filter: opts.filter }),
        ...(opts.collection && { collection: opts.collection }),
        // issue #61 — thread the tenant workspace into the retriever's chunk SELECT.
        ...(opts.workspaceId && { workspaceId: opts.workspaceId }),
      },
      // ROADMAP-v7 M5 — forward the fallback observer so a graph/global→vector
      // fallback is visible on the answer path (undefined → unobserved, as before).
      opts.onRetrieverFallback,
    );

    // R2.2: optional reranking post-retrieval
    if (opts.rerank && deps.reranker !== undefined) {
      return await deps.reranker.rerank(question, chunks, {
        top_n: opts.rerank_top_n ?? (opts.top_k ?? DEFAULT_TOP_K),
      });
    }

    return chunks;
  } catch (e) {
    // RetrieverError / RerankerError propagate unwrapped.
    if (e instanceof Error && (e.name === 'RetrieverError' || e.name === 'RerankerError')) throw e;
    throw new PipelineError('query failed', e, { question });
  }
}
