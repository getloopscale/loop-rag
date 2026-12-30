/**
 * ROADMAP-v9 M2 T1.1 — the answers request contract REJECTS `strategy: 'graph'` and
 * `'global'` (ADR 0009), keeps the vector default, and the answer cache key still
 * discriminates by the three surviving strategies.
 */
import { answerCacheKey } from 'looprag-core/caches';
import { REMOVED_STRATEGY_MESSAGE } from 'looprag-contract/retrieval';
import { describe, expect, it } from 'vitest';

import { AnswerRequestSchema } from './_internal/answer-request.js';
import { answersRouteDefs } from './answers.js';
import { RetrievalRequestSchema } from './retrievals.js';

describe('AnswerRequestSchema — removed strategies', () => {
  it('rejects strategy: graph with a message naming the removal', () => {
    const r = AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: 'graph' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
    expect(r.error?.issues[0]?.path).toEqual(['strategy']);
  });

  it('rejects strategy: global with a message naming the removal', () => {
    const r = AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: 'global' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('accepts the three surviving strategies and rejects unknown', () => {
    for (const s of ['vector', 'keyword', 'hybrid'] as const) {
      expect(AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: s }).success).toBe(true);
    }
    expect(AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q', strategy: 'ftp' }).success).toBe(false);
  });

  it('defaults strategy to vector when absent', () => {
    const r = AnswerRequestSchema.safeParse({ collection_id: 'col_1', question: 'q' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.strategy).toBe('vector');
  });

  it('the OpenAPI route schema also rejects the removed strategies (no enum drift)', () => {
    const schema = (answersRouteDefs[0] as { request: { body: { content: Record<string, { schema: { safeParse: (v: unknown) => { success: boolean } } }> } } })
      .request.body.content['application/json']!.schema;
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'graph' }).success).toBe(false);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'global' }).success).toBe(false);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'hybrid' }).success).toBe(true);
    expect(schema.safeParse({ question: 'q', collection_id: 'col_1', strategy: 'ftp' }).success).toBe(false);
  });
});

describe('answerCacheKey — strategy discrimination survives the narrowing', () => {
  const base = { workspaceId: 'ws_1', collectionId: 'col_1', epoch: 1, query: 'q', top_k: 5 };

  it('produces a distinct key for each surviving strategy', () => {
    const keys = (['vector', 'keyword', 'hybrid'] as const).map((s) => answerCacheKey({ ...base, strategy: s }).key);
    expect(new Set(keys).size).toBe(3);
  });
});

// The answer-path strategy enum MUST match the retrieval-path enum: both accept the
// same set and reject the same values (no cross-surface drift).
describe('answer/retrieval strategy parity', () => {
  it('both request schemas accept the same three and reject the same removals', () => {
    for (const s of ['vector', 'keyword', 'hybrid'] as const) {
      expect(AnswerRequestSchema.safeParse({ collection_id: 'c', question: 'q', strategy: s }).success).toBe(true);
      expect(RetrievalRequestSchema.safeParse({ collection_id: 'c', query: 'q', strategy: s }).success).toBe(true);
    }
    for (const s of ['graph', 'global', 'ftp'] as const) {
      expect(AnswerRequestSchema.safeParse({ collection_id: 'c', question: 'q', strategy: s }).success).toBe(false);
      expect(RetrievalRequestSchema.safeParse({ collection_id: 'c', query: 'q', strategy: s }).success).toBe(false);
    }
  });
});
