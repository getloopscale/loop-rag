/**
 * M23 T1.1 — the answers request contract accepts `strategy` (vector/keyword/hybrid/graph)
 * and the answer cache key discriminates by it. Mirrors the M22 retrievals-strategy.test.ts
 * (schema + OpenAPI drift guard). The full HTTP path is proven by dogfood s016-answers-strategy.
 */
import { answerCacheKey } from '@usetheo/rag/caches';
import { describe, expect, it } from 'vitest';

import { AnswerRequestSchema, answersRouteDefs } from './answers.js';
import { RetrievalRequestSchema } from './retrievals.js';

describe('AnswerRequestSchema — strategy (M23 T1.1)', () => {
  it('accepts strategy: graph', () => {
    const r = AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: 'graph' });
    expect(r.success).toBe(true);
  });

  it('accepts every strategy and rejects unknown', () => {
    for (const s of ['vector', 'keyword', 'hybrid', 'graph', 'global'] as const) {
      expect(AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: s }).success).toBe(true);
    }
    expect(AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: 'ftp' }).success).toBe(false);
  });

  it('defaults strategy to vector when absent', () => {
    const r = AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.strategy).toBe('vector');
  });

  // T1.1 drift guard: the hand-written OpenAPI enum (answersRouteDefs) must accept 'graph'
  // too — else the documented contract drifts from the runtime AnswerRequestSchema.
  it('the OpenAPI route schema accepts strategy: graph (no enum drift)', () => {
    const schema = (answersRouteDefs[0] as { request: { body: { content: Record<string, { schema: { safeParse: (v: unknown) => { success: boolean } } }> } } })
      .request.body.content['application/json']!.schema;
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'graph' }).success).toBe(true);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'ftp' }).success).toBe(false);
  });
});

describe('answerCacheKey — strategy discrimination (M23 T1.1 / D2)', () => {
  const base = { workspaceId: 'ws_1', collectionId: 'col_1', epoch: 1, query: 'q', top_k: 5 };

  it('produces distinct keys for graph vs vector (all else equal)', () => {
    const graph = answerCacheKey({ ...base, strategy: 'graph' });
    const vector = answerCacheKey({ ...base, strategy: 'vector' });
    expect(graph.key).not.toBe(vector.key);
  });

  // ROADMAP-v5 M2: a global answer must never be served for a vector/graph request.
  it('produces a distinct key for global (all else equal)', () => {
    const global = answerCacheKey({ ...base, strategy: 'global' });
    expect(global.key).not.toBe(answerCacheKey({ ...base, strategy: 'vector' }).key);
    expect(global.key).not.toBe(answerCacheKey({ ...base, strategy: 'graph' }).key);
  });
});

// M23 T2.1 (gap #8) — the answer-path strategy enum MUST match the retrieval-path
// enum: both accept the same set and reject the same unknowns (no cross-surface drift).
describe('answer/retrieval strategy parity (M23 T2.1)', () => {
  it('both request schemas accept the same strategy set and reject unknown', () => {
    for (const s of ['vector', 'keyword', 'hybrid', 'graph', 'global'] as const) {
      expect(AnswerRequestSchema.safeParse({ collection_id: 'c', question: 'q', strategy: s }).success).toBe(true);
      expect(RetrievalRequestSchema.safeParse({ collection_id: 'c', query: 'q', strategy: s }).success).toBe(true);
    }
    expect(AnswerRequestSchema.safeParse({ collection_id: 'c', question: 'q', strategy: 'ftp' }).success).toBe(false);
    expect(RetrievalRequestSchema.safeParse({ collection_id: 'c', query: 'q', strategy: 'ftp' }).success).toBe(false);
  });
});
