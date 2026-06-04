/**
 * Query pipeline — thin wrapper composing embedder.embed (delegated
 * inside R1.4 retriever) → retriever.retrieve.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.3 + ADR D1. Most logic
 * delegates to R1.4 `createVectorRetriever` — this file just enforces
 * input validation and error layering.
 */

import type { ScoredChunk } from '../core/chunk/scored-chunk.js';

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
    return await deps.retriever.retrieve({
      query: question,
      top_k: opts.top_k ?? DEFAULT_TOP_K,
      strategy: 'vector',
      rerank: false,
      recency_bias: false,
      ...(opts.filter && { filter: opts.filter }),
      ...(opts.collection && { collection: opts.collection }),
    });
  } catch (e) {
    // RetrieverError propagates unwrapped — caller can inspect domain error.
    if (e instanceof Error && e.name === 'RetrieverError') throw e;
    throw new PipelineError('query failed', e, { question });
  }
}
