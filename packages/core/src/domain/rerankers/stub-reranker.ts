/**
 * Stub reranker — passthrough for CI/test. Returns chunks in original order
 * with `rerank_score` = `score` (identity mapping).
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import type { Reranker, RerankOptions } from './types.js';

export function createStubReranker(): Reranker {
  return {
    provider: 'stub',
    model: 'stub',

    rerank(
      _query: string,
      chunks: ScoredChunk[],
      opts?: RerankOptions,
    ): Promise<ScoredChunk[]> {
      const result = chunks.map((c) => ({ ...c, rerank_score: c.score }));
      const topN = opts?.top_n ?? result.length;
      return Promise.resolve(result.slice(0, topN));
    },
  };
}
