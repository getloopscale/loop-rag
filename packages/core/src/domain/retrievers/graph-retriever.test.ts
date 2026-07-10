import { describe, expect, it, vi } from 'vitest';

import { RetrieveParamsSchema } from '../../contract/retrieval/retrieve-params.js';

import { createGraphRetriever, queryAnchors } from './graph-retriever.js';

describe('graph retriever (M20 T1.1)', () => {
  it('ngram_builder_produces_normalized_1_and_2_grams', () => {
    const grams = queryAnchors('acquired Beta Inc');
    expect(grams).toContain('beta inc'); // normalized bigram
    expect(grams).toContain('beta'); // unigram
    expect(grams).toContain('inc');
    expect(grams).toContain('acquired beta');
    // All lowercase (normalized).
    expect(grams.every((g) => g === g.toLowerCase())).toBe(true);
  });

  it('hop_budget_is_clamped_to_max_3', async () => {
    const captured: unknown[][] = [];
    const pool = {
      query: (_sql: string, params: unknown[]) => {
        captured.push(params);
        return Promise.resolve({ rows: [] });
      },
    };
    const retriever = createGraphRetriever({ pool: pool as never, hopBudget: 9 });
    await retriever.retrieve(RetrieveParamsSchema.parse({ query: 'Berlin', top_k: 5 }));
    // params[1] is the hop budget → clamped to 3.
    expect(captured[0]![1]).toBe(3);
  });

  it('hop_budget_defaults_to_2', async () => {
    const captured: unknown[][] = [];
    const pool = {
      query: (_sql: string, params: unknown[]) => {
        captured.push(params);
        return Promise.resolve({ rows: [] });
      },
    };
    await createGraphRetriever({ pool: pool as never }).retrieve(
      RetrieveParamsSchema.parse({ query: 'Berlin', top_k: 5 }),
    );
    expect(captured[0]![1]).toBe(2);
  });

  it('empty_query_anchor_yields_empty_result_without_hitting_db', async () => {
    const query = vi.fn();
    const pool = { query };
    // A query of only punctuation/whitespace anchors nothing → no DB call.
    const retriever = createGraphRetriever({ pool: pool as never });
    const out = await retriever.retrieve(RetrieveParamsSchema.parse({ query: '   .  ', top_k: 5 }));
    expect(out).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('db_failure_surfaces_typed_RetrieverError', async () => {
    const pool = { query: () => Promise.reject(new Error('connection terminated')) };
    const retriever = createGraphRetriever({ pool: pool as never });
    await expect(
      retriever.retrieve(RetrieveParamsSchema.parse({ query: 'Berlin', top_k: 5 })),
    ).rejects.toMatchObject({ name: 'RetrieverError' });
  });
});
