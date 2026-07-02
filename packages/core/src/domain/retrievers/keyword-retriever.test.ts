import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { RetrieveParams } from '../../contract/retrieval/retrieve-params.js';

import { createKeywordRetriever } from './keyword-retriever.js';

/** Minimal pg.Pool stub that captures the SQL it is asked to run. */
function makeCapturingPool(captured: { sql?: string }): Pool {
  return {
    query: vi.fn((sql: string) => {
      captured.sql = sql;
      return Promise.resolve({ rows: [] });
    }),
  } as unknown as Pool;
}

function params(overrides: Partial<RetrieveParams> = {}): RetrieveParams {
  return {
    query: 'q',
    top_k: 5,
    rerank: false,
    recency_bias: false,
    strategy: 'keyword',
    ...overrides,
  };
}

describe('createKeywordRetriever — FTS input safety (regression #16)', () => {
  it('uses websearch_to_tsquery so multi-word / special-char queries never raise', async () => {
    // to_tsquery('english', 'vector database & (') raises a Postgres syntax
    // error on ANY multi-word or operator-bearing user input; the old
    // COALESCE(to_tsquery, plainto_tsquery) fallback could never catch it
    // because COALESCE only handles NULL, not exceptions. The safe fix is
    // websearch_to_tsquery, which is designed for raw user input.
    const cap: { sql?: string } = {};
    const retriever = createKeywordRetriever({ pool: makeCapturingPool(cap) });

    await retriever.retrieve(params({ query: 'vector database & ( indexing' }));

    expect(cap.sql).toContain('websearch_to_tsquery');
    // the raising construct must be gone
    expect(cap.sql).not.toContain('COALESCE');
    // no bare to_tsquery( on raw user input (websearch_to_tsquery / plainto_tsquery are fine)
    expect(cap.sql).not.toMatch(/[\s(]to_tsquery\(/);
  });

  it('uses the same tsquery expression for matching (WHERE) and scoring (ts_rank)', async () => {
    const cap: { sql?: string } = {};
    const retriever = createKeywordRetriever({ pool: makeCapturingPool(cap) });

    await retriever.retrieve(params({ query: 'hello' }));

    const occurrences = (cap.sql?.match(/websearch_to_tsquery/g) ?? []).length;
    // once in the WHERE @@ match, once inside ts_rank(...)
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  // issue #61 — tenant isolation 2nd layer (workspace_id predicate on chunks).
  it('adds the c.workspace_id predicate when workspaceId is provided', async () => {
    const cap: { sql?: string } = {};
    const retriever = createKeywordRetriever({ pool: makeCapturingPool(cap) });
    await retriever.retrieve(params({ query: 'x', workspaceId: 'ws-1' }));
    expect(cap.sql).toContain('c.workspace_id =');
  });

  it('omits the workspace_id predicate when workspaceId is absent', async () => {
    const cap: { sql?: string } = {};
    const retriever = createKeywordRetriever({ pool: makeCapturingPool(cap) });
    await retriever.retrieve(params({ query: 'x' }));
    expect(cap.sql).not.toContain('c.workspace_id');
  });
});
