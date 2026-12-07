/**
 * createLocalReranker scores each (query, chunk) pair with the cross-encoder's single logit
 * and orders the chunks by it (#283). The transformers runtime is replaced by a fake model
 * whose logit depends on the pair it receives, so the test needs no model download.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

const calls = vi.hoisted(() => ({ queries: [] as string[], pairs: [] as string[] }));

vi.mock('@huggingface/transformers', () => {
  const logitFor = (query: string, text: string): number =>
    query.includes('France') && text.includes('capital') ? 7.75 : text.includes('Paris') ? -5.59 : -11.1;
  const tensor = (rows: number[][]) => ({
    tolist: () => rows,
    sigmoid: () => tensor(rows.map((row) => row.map((x) => 1 / (1 + Math.exp(-x))))),
  });
  return {
    AutoTokenizer: {
      from_pretrained: async () =>
        (queries: string[], opts: { text_pair: string[] }) => {
          calls.queries.push(...queries);
          calls.pairs.push(...opts.text_pair);
          return { queries, pairs: opts.text_pair };
        },
    },
    AutoModelForSequenceClassification: {
      from_pretrained: async () =>
        async (inputs: { queries: string[]; pairs: string[] }) => ({
          logits: tensor(inputs.pairs.map((text, i) => [logitFor(inputs.queries[i] ?? '', text)])),
        }),
    },
  };
});

const { createLocalReranker } = await import('./local-reranker.js');

function chunk(id: string, text: string): ScoredChunk {
  return { id, text, score: 0.5 } as unknown as ScoredChunk;
}

const CHUNKS = [
  chunk('bananas', 'Bananas are a good source of potassium.'),
  chunk('capital', 'Paris is the capital and largest city of France.'),
  chunk('tower', 'The Eiffel Tower is in Paris.'),
];

afterEach(() => {
  calls.queries.length = 0;
  calls.pairs.length = 0;
});

describe('createLocalReranker (#283)', () => {
  it('orders chunks by the cross-encoder relevance of each pair', async () => {
    const out = await createLocalReranker().rerank('What is the capital of France?', CHUNKS);

    expect(out.map((c) => c.id)).toEqual(['capital', 'tower', 'bananas']);
  });

  it('reports the sigmoid of the pair logit as rerank_score', async () => {
    const out = await createLocalReranker().rerank('What is the capital of France?', CHUNKS);

    expect(out[0]?.rerank_score).toBeCloseTo(0.99957, 4);
    expect(out[2]?.rerank_score).toBeLessThan(0.001);
    expect(new Set(out.map((c) => c.rerank_score)).size).toBe(3);
  });

  it('pairs the query with every chunk text', async () => {
    await createLocalReranker().rerank('What is the capital of France?', CHUNKS);

    expect(calls.queries).toEqual(Array(3).fill('What is the capital of France?'));
    expect(calls.pairs).toEqual(CHUNKS.map((c) => c.text));
  });

  it('keeps top_n of the reordered chunks', async () => {
    const out = await createLocalReranker().rerank('What is the capital of France?', CHUNKS, { top_n: 1 });

    expect(out.map((c) => c.id)).toEqual(['capital']);
  });
});
