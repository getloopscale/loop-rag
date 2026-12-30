/**
 * R2.1 — Hybrid retriever: vector + keyword combined via Reciprocal Rank Fusion.
 *
 * Per ADR D2: RRF formula = 1/(k + rank_vector) + 1/(k + rank_keyword)
 * with k=60 (standard constant). Chunks found by only one strategy
 * get half-RRF: 1/(k + rank).
 */

import type { ScoredChunk } from 'looprag-contract/chunk';
import type { RetrieveParams } from 'looprag-contract/retrieval';
import type { Pool } from 'pg';

import type { Embedder } from '../embedders/types.js';
import { BreakerOpenError } from '../resilience/circuit-breaker.js';

import { capChunksPerDocument } from './_internal/cap-per-document.js';
import { createKeywordRetriever } from './keyword-retriever.js';
import { RetrieverError } from './types.js';
import type { Retriever } from './types.js';
import { createVectorRetriever } from './vector-retriever.js';

const RRF_K = 60;

export interface HybridRetrieverOptions {
  pool: Pool;
  embedder: Embedder;
  /** How fast the recency bias fades. */
  recencyDecay?: number;
}

export function createHybridRetriever(opts: HybridRetrieverOptions): Retriever {
  const vectorRetriever = createVectorRetriever(opts);
  // The fusion reads positions, not scores: a passage with one word of the question would weigh as much
  // as one with all of them. With any word accepted, nDCG@10 in English fell below the vector search (#359).
  const keywordRetriever = createKeywordRetriever({
    pool: opts.pool,
    everyWord: true,
    ...(opts.recencyDecay !== undefined ? { recencyDecay: opts.recencyDecay } : {}),
  });

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      if (params.top_k === 0) return [];

      // Each side applies the recency bias to its own list, and the limit for each document is applied
      // again to the joined list. A side that fails fails the search: an answer from half of it would
      // look like a complete one (#365).
      const vectorParams = { ...params, strategy: 'vector' as const };
      const keywordParams = { ...params, strategy: 'keyword' as const };

      // Both settle before either error is read, so the reason is the same on every run. A shed call of
      // the embedder comes first: it is the one that tells the caller to wait.
      const [vectorSide, keywordSide] = await Promise.allSettled([
        vectorRetriever.retrieve(vectorParams),
        keywordRetriever.retrieve(keywordParams),
      ]);
      if (vectorSide.status === 'rejected') throw failed(vectorSide.reason, params.query);
      if (keywordSide.status === 'rejected') throw failed(keywordSide.reason, params.query);

      const joined = rrfCombine(vectorSide.value, keywordSide.value);
      const capped =
        params.max_chunks_per_document != null ? capChunksPerDocument(joined, params.max_chunks_per_document) : joined;
      return capped.slice(0, params.top_k);
    },

    dispose(): void {
      vectorRetriever.dispose?.();
    },
  };
}

/**
 * v9-M3 review F-api-2: a SHED call is not a retrieval failure — the provider
 * was never contacted. Wrapping it made the boundary answer 422
 * `retrieval_failed` (a client error no well-behaved client retries) for the one
 * condition whose entire purpose is "back off and come back", while the `vector`
 * strategy — which has no wrapping catch — answered 429 for the identical cause.
 * Same discipline as `cohere-embedder.ts` and `openai-llm-provider.ts`, which
 * already let this class through untouched.
 */
function failed(err: unknown, query: string): unknown {
  return err instanceof BreakerOpenError ? err : new RetrieverError('hybrid retrieval failed', err, { query });
}

/**
 * Reciprocal Rank Fusion: combines two ranked lists into one.
 * score = 1/(k + rank_in_list_A) + 1/(k + rank_in_list_B)
 * Chunks appearing in only one list get only one term.
 */
function rrfCombine(
  vectorResults: ScoredChunk[],
  keywordResults: ScoredChunk[],
): ScoredChunk[] {
  const scores = new Map<string, { chunk: ScoredChunk; rrfScore: number }>();

  for (let i = 0; i < vectorResults.length; i++) {
    const chunk = vectorResults[i]!;
    scores.set(chunk.id, {
      chunk,
      rrfScore: 1 / (RRF_K + i),
    });
  }

  for (let i = 0; i < keywordResults.length; i++) {
    const chunk = keywordResults[i]!;
    const existing = scores.get(chunk.id);
    if (existing !== undefined) {
      existing.rrfScore += 1 / (RRF_K + i);
    } else {
      scores.set(chunk.id, {
        chunk,
        rrfScore: 1 / (RRF_K + i),
      });
    }
  }

  return Array.from(scores.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .map(({ chunk, rrfScore }) => ({ ...chunk, score: rrfScore }));
}
