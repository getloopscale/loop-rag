import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { query_events } from './schema.js';

describe('query_events schema (M5 — privacy invariant)', () => {
  const cols = Object.keys(getTableColumns(query_events));

  it('has the typed aggregate columns', () => {
    for (const c of [
      'id', 'occurred_at', 'workspace_id', 'collection_id', 'operation',
      'strategy', 'top_k', 'rerank', 'self_check', 'corrective',
      'result_count', 'empty_retrieval', 'latency_ms', 'confidence',
      'prompt_tokens', 'completion_tokens', 'total_tokens',
      // ROADMAP-v7 M0/M5 — router observability columns (low-cardinality labels, no PII).
      'query_router_class', 'query_router_fallback', 'query_router_fallback_reason',
    ]) {
      expect(cols, `missing column ${c}`).toContain(c);
    }
  });

  it('has NO raw-text column (no query/question/text/answer) — privacy by shape', () => {
    for (const forbidden of ['query', 'question', 'text', 'answer', 'prompt', 'content']) {
      expect(cols, `forbidden PII column ${forbidden}`).not.toContain(forbidden);
    }
  });
});
