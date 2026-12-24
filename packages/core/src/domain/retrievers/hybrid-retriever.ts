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

import { createKeywordRetriever } from './keyword-retriever.js';
import { RetrieverError } from './types.js';
import type { Retriever } from './types.js';
import { createVectorRetriever } from './vector-retriever.js';

const RRF_K = 60;

export interface HybridRetrieverOptions {
  pool: Pool;
  embedder: Embedder;
}

export function createHybridRetriever(opts: HybridRetrieverOptions): Retriever {
  const vectorRetriever = createVectorRetriever(opts);
  // The fusion reads positions, not scores: a passage with one word of the question would weigh as much
  // as one with all of them. With any word accepted, nDCG@10 in English fell below the vector search (#359).
  const keywordRetriever = createKeywordRetriever({ pool: opts.pool, everyWord: true });

  return {
    async retrieve(params: RetrieveParams): Promise<ScoredChunk[]> {
      if (params.top_k === 0) return [];

      // Run both in parallel; keyword may return [] if no FTS matches
      const vectorParams = { ...params, strategy: 'vector' as const };
      const keywordParams = { ...params, strategy: 'keyword' as const };

      let vectorResults: ScoredChunk[] = [];
      let keywordResults: ScoredChunk[] = [];

      try {
        [vectorResults, keywordResults] = await Promise.all([
          vectorRetriever.retrieve(vectorParams),
          keywordRetriever.retrieve(keywordParams).catch(() => []),
        ]);
      } catch (err) {
        // v9-M3 review F-api-2: a SHED call is not a retrieval failure — the provider
        // was never contacted. Wrapping it made the boundary answer 422
        // `retrieval_failed` (a client error no well-behaved client retries) for the one
        // condition whose entire purpose is "back off and come back", while the `vector`
        // strategy — which has no wrapping catch — answered 429 for the identical cause.
        // Same discipline as `cohere-embedder.ts` and `openai-llm-provider.ts`, which
        // already let this class through untouched.
        if (err instanceof BreakerOpenError) throw err;
        throw new RetrieverError('hybrid retrieval failed', err, {
          query: params.query,
        });
      }

      return rrfCombine(vectorResults, keywordResults, params.top_k);
    },

    dispose(): void {
      vectorRetriever.dispose?.();
    },
  };
}

/**
 * Reciprocal Rank Fusion: combines two ranked lists into one.
 * score = 1/(k + rank_in_list_A) + 1/(k + rank_in_list_B)
 * Chunks appearing in only one list get only one term.
 */
function rrfCombine(
  vectorResults: ScoredChunk[],
  keywordResults: ScoredChunk[],
  topK: number,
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
    .slice(0, topK)
    .map(({ chunk, rrfScore }) => ({ ...chunk, score: rrfScore }));
}
