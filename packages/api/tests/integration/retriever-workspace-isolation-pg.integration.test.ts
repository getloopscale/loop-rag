/**
 * Issue #61 — BEHAVIORAL proof that the retriever `workspace_id` 2nd layer isolates
 * cross-tenant chunks even when the handler collection-gate is bypassed (the exact
 * threat the issue names: "if a future refactor moved/removed that gate, retrieval
 * would leak cross-tenant chunks with no store-layer backstop").
 *
 * The existing unit tests assert the SQL *shape* (`c.workspace_id = $ws` present);
 * this asserts the *behavior* against real Postgres: a chunk owned by `ws-b` is
 * seeded under collection C; a retrieve issued as `ws-a` FOR THAT SAME collection
 * (handler gate bypassed) returns NOTHING, while the owner `ws-b` sees it. Without
 * the workspace predicate the cross-tenant call would return the chunk — so this
 * test fails closed if the #61 predicate is ever removed.
 */
import { createId } from '@paralleldrive/cuid2';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder } from 'looprag-core/embedders';
import { createKeywordRetriever, createVectorRetriever } from 'looprag-core/retrievers';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const WS_A = 'ws-a-iso61'; // the WRONG tenant (must never surface ws-b's chunk)
const WS_B = 'ws-b-iso61'; // the owner tenant
const COL = `col_${createId()}`;
const DOC = `doc_${createId()}`;
const CHUNK = `chk_${createId()}`; // must match ChunkIdSchema `chk_[a-z0-9]{24}`
const TEXT = 'the isolation-sentinel chunk about workspace tenancy';

async function seed(): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1), ($2, $2) ON CONFLICT (id) DO NOTHING', [WS_A, WS_B]);
  // Collection + document + chunk all owned by WS_B.
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [COL, 'iso', WS_B]);
  await pool.query(
    "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type) VALUES ($1, $2, $3, 'ready', 'd', 'raw')",
    [DOC, WS_B, COL],
  );
  await pool.query(
    'INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ($1, $2, $3, $4, 0, $5)',
    [CHUNK, DOC, COL, WS_B, TEXT],
  );
  const vec = await createStubEmbedder({ dimensions: 1536 }).embed(TEXT);
  await pool.query(
    "INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1, $2, 'stub', 'stub', 1536, $3::vector)",
    [`emb_${createId()}`, CHUNK, `[${vec.join(',')}]`],
  );
}

describeIntegration('issue #61 — retriever workspace_id isolates cross-tenant (handler bypassed)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('vector retriever: ws-a cannot surface ws-b chunk for the same collection; owner ws-b can', async () => {
    await seed();
    const retriever = createVectorRetriever({ pool: await getPool(), embedder: createStubEmbedder({ dimensions: 1536 }) });

    // ws-a asks for ws-b's collection (gate bypassed) — the workspace predicate isolates.
    const cross = await retriever.retrieve({ query: TEXT, top_k: 10, collection: COL, workspaceId: WS_A, strategy: 'vector', rerank: false, recency_bias: false });
    expect(cross).toHaveLength(0);

    // owner ws-b sees its own chunk (positive control — identical vector → high score).
    const owner = await retriever.retrieve({ query: TEXT, top_k: 10, collection: COL, workspaceId: WS_B, strategy: 'vector', rerank: false, recency_bias: false });
    expect(owner.map((c) => c.id)).toContain(CHUNK);
  });

  it('keyword retriever: ws-a cannot surface ws-b chunk for the same collection; owner ws-b can', async () => {
    await seed();
    const retriever = createKeywordRetriever({ pool: await getPool() });

    const cross = await retriever.retrieve({ query: 'sentinel tenancy', top_k: 10, collection: COL, workspaceId: WS_A, strategy: 'keyword', rerank: false, recency_bias: false });
    expect(cross).toHaveLength(0);

    const owner = await retriever.retrieve({ query: 'sentinel tenancy', top_k: 10, collection: COL, workspaceId: WS_B, strategy: 'keyword', rerank: false, recency_bias: false });
    expect(owner.map((c) => c.id)).toContain(CHUNK);
  });
});
