/**
 * Local cross-encoder reranker via @huggingface/transformers.
 *
 * Uses `cross-encoder/ms-marco-MiniLM-L-6-v2` by default (22M params,
 * optimized for passage reranking). Model auto-downloads on first call
 * and is cached locally by the transformers runtime.
 *
 * R2.2 ADR D1: local inference, $0 cost, no external API dependency.
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

import { RerankerError } from './types.js';
import type { Reranker, RerankOptions } from './types.js';

const DEFAULT_MODEL = 'cross-encoder/ms-marco-MiniLM-L-6-v2';

export interface LocalRerankerOptions {
  /** HuggingFace model ID. Defaults to cross-encoder/ms-marco-MiniLM-L-6-v2. */
  model?: string;
}

export function createLocalReranker(opts: LocalRerankerOptions = {}): Reranker {
  const modelId = opts.model ?? DEFAULT_MODEL;

  // Lazy-loaded pipeline — initialized on first rerank() call.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pipelineInstance: any = null;

  async function ensurePipeline(): Promise<(texts: [string, string][]) => Promise<{ score: number }[]>> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    if (pipelineInstance !== null) return pipelineInstance;

    try {
      // Dynamic import — @huggingface/transformers is in optionalDependencies
      const { pipeline } = await import('@huggingface/transformers');
      // text-classification pipeline with a cross-encoder model scores
      // (query, passage) pairs for relevance.
      pipelineInstance = await pipeline('text-classification', modelId, {
        dtype: 'fp32',
      });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return pipelineInstance;
    } catch (err) {
      throw new RerankerError(
        `Failed to load local reranker model "${modelId}". ` +
          'Ensure @huggingface/transformers is installed.',
        err,
        { model: modelId },
      );
    }
  }

  return {
    provider: 'local',
    model: modelId,

    async rerank(
      query: string,
      chunks: ScoredChunk[],
      opts?: RerankOptions,
    ): Promise<ScoredChunk[]> {
      if (chunks.length === 0) return [];

      const classifier = await ensurePipeline();

      try {
        // Score each (query, chunk.text) pair
        const pairs: [string, string][] = chunks.map((c) => [query, c.text]);
        const scores = await classifier(pairs);

        // Attach rerank_score and sort descending
        const scored = chunks.map((chunk, i) => ({
          ...chunk,
          rerank_score: (scores[i] as { score: number }).score,
        }));
        scored.sort((a, b) => (b.rerank_score ?? 0) - (a.rerank_score ?? 0));

        const topN = opts?.top_n ?? scored.length;
        return scored.slice(0, topN);
      } catch (err) {
        throw new RerankerError(
          `Local reranker inference failed for model "${modelId}"`,
          err,
          { model: modelId, chunksCount: chunks.length },
        );
      }
    },

    dispose(): void {
      pipelineInstance = null;
    },
  };
}
