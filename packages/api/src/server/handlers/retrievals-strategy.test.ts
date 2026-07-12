/**
 * M22 T0.3 — the retrievals request contract accepts `strategy: 'graph'` (no 422 on the
 * strategy field). The full HTTP 200 path is proven by dogfood s015-graph-strategy (T2.1).
 */
import { describe, expect, it } from 'vitest';

import { RetrievalRequestSchema, retrievalsRouteDefs } from './retrievals.js';

describe('RetrievalRequestSchema — graph strategy (M22 T0.3)', () => {
  it('accepts strategy: graph', () => {
    const r = RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: 'graph' });
    expect(r.success).toBe(true);
  });

  it('still accepts the existing strategies and rejects unknown', () => {
    for (const s of ['vector', 'keyword', 'hybrid', 'graph', 'global'] as const) {
      expect(RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: s }).success).toBe(true);
    }
    expect(RetrievalRequestSchema.safeParse({ collection_id: 'col_1', query: 'q', strategy: 'ftp' }).success).toBe(false);
  });

  // T0.3 drift guard: the hand-written OpenAPI enum (retrievalsRouteDefs) must accept 'graph'
  // too — else the documented contract drifts from the runtime RetrievalStrategySchema.
  it('the OpenAPI route schema accepts strategy: graph (no enum drift)', () => {
    const schema = (retrievalsRouteDefs[0] as { request: { body: { content: Record<string, { schema: { safeParse: (v: unknown) => { success: boolean } } }> } } })
      .request.body.content['application/json']!.schema;
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'graph' }).success).toBe(true);
    expect(schema.safeParse({ query: 'q', collection_id: 'col_1', strategy: 'ftp' }).success).toBe(false);
  });
});
