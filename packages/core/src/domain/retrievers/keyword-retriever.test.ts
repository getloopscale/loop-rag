import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { RetrieveParams } from 'looprag-contract/retrieval';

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

describe('createKeywordRetriever', () => {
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
