/**
 * ROADMAP-v9 M2 T1.1 — the retrievals request contract REJECTS `strategy: 'graph'`
 * and `'global'` (ADR 0009). Inverts the M22 T0.3 assertions: those two values used
 * to be accepted and then silently answered by vector.
 */
import { REMOVED_STRATEGY_MESSAGE } from '@usetheo/rag/contract/retrieval';
import { describe, expect, it } from 'vitest';

import { RetrievalRequestSchema, retrievalsRouteDefs } from './retrievals.js';

describe('RetrievalRequestSchema — removed strategies', () => {
  it('rejects strategy: graph with a message naming the removal', () => {
    const r = RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: 'graph' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
    expect(r.error?.issues[0]?.path).toEqual(['strategy']);
  });

  it('rejects strategy: global with a message naming the removal', () => {
    const r = RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: 'global' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('still accepts the three surviving strategies and rejects unknown', () => {
    for (const s of ['vector', 'keyword', 'hybrid'] as const) {
      expect(RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: s }).success).toBe(true);
    }
    expect(RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: 'ftp' }).success).toBe(false);
  });

  // Drift guard: the hand-written OpenAPI enum (retrievalsRouteDefs) is an INDEPENDENT
  // declaration — it cannot import RetrievalStrategySchema — so it must be asserted to
  // reject the removed values too, else the documented contract drifts from the runtime one.
  it('the OpenAPI route schema also rejects the removed strategies (no enum drift)', () => {
    const schema = (retrievalsRouteDefs[0] as { request: { body: { content: Record<string, { schema: { safeParse: (v: unknown) => { success: boolean } } }> } } })
      .request.body.content['application/json']!.schema;
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'graph' }).success).toBe(false);
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'global' }).success).toBe(false);
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'hybrid' }).success).toBe(true);
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'ftp' }).success).toBe(false);
  });
});
