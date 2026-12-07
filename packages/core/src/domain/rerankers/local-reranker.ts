/**
 * Local cross-encoder reranker via @huggingface/transformers.
 *
 * Uses `cross-encoder/ms-marco-MiniLM-L-6-v2` by default (22M params,
 * optimized for passage reranking). Model auto-downloads on first call
 * and is cached locally by the transformers runtime.
 *
 * The model is called directly, not through the `text-classification` pipeline: the
 * pipeline applies softmax over the model's single logit, which is always 1, so every
 * chunk scored the same (#283). Here the query is tokenized against each chunk as a
 * `text_pair`, and `rerank_score` is the sigmoid of the pair's logit.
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

/** Relevance in [0, 1] of each text to the query, in the order of `texts`. */
type PairScorer = (query: string, texts: string[]) => Promise<number[]>;

interface LogitsTensor {
  sigmoid(): { tolist(): unknown };
}

async function loadPairScorer(modelId: string): Promise<PairScorer> {
  // Dynamic import — @huggingface/transformers is in optionalDependencies
  const { AutoTokenizer, AutoModelForSequenceClassification } = await import('@huggingface/transformers');
  const tokenizer = await AutoTokenizer.from_pretrained(modelId);
  const model = await AutoModelForSequenceClassification.from_pretrained(modelId, { dtype: 'fp32' });

  return async (query, texts) => {
    const inputs = tokenizer(
      texts.map(() => query),
      { text_pair: texts, padding: true, truncation: true },
    );
    const { logits } = (await model(inputs)) as { logits: LogitsTensor };
    const rows = logits.sigmoid().tolist() as number[][];
    return rows.map((row) => {
      if (row.length !== 1 || typeof row[0] !== 'number') {
        throw new RerankerError(
          `Model "${modelId}" is not a single-logit cross-encoder (got ${String(row.length)} outputs per pair)`,
          undefined,
          { model: modelId },
        );
      }
      return row[0];
    });
  };
}

export function createLocalReranker(opts: LocalRerankerOptions = {}): Reranker {
  const modelId = opts.model ?? DEFAULT_MODEL;

  // Lazy-loaded scorer — initialized on first rerank() call.
  let scorer: PairScorer | null = null;

  async function ensureScorer(): Promise<PairScorer> {
    if (scorer !== null) return scorer;
    try {
      scorer = await loadPairScorer(modelId);
      return scorer;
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

      const score = await ensureScorer();

      try {
        const scores = await score(query, chunks.map((c) => c.text));

        const scored = chunks.map((chunk, i) => ({
          ...chunk,
          rerank_score: scores[i],
        }));
        scored.sort((a, b) => (b.rerank_score ?? 0) - (a.rerank_score ?? 0));

        const topN = opts?.top_n ?? scored.length;
        return scored.slice(0, topN);
      } catch (err) {
        if (err instanceof RerankerError) throw err;
        throw new RerankerError(
          `Local reranker inference failed for model "${modelId}"`,
          err,
          { model: modelId, chunksCount: chunks.length },
        );
      }
    },

    dispose(): void {
      scorer = null;
    },
  };
}
