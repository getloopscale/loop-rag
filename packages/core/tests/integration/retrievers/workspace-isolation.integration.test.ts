/**
 * issue #61 — tenant isolation 2nd layer on the retrieval path.
 *
 * Proves that vector + keyword retrieval filter chunks by `workspace_id` at the
 * SQL layer: a chunk seeded under workspace `ws-b` must NOT surface for a caller
 * scoped to `ws-a` — even when the same collection is queried, and even with NO
 * collection filter at all (workspace_id is the discriminator). This is the
 * regression the #60 review flagged: before this fix the retrievers scoped by
 * `collection_id` only, so the handler's collection→workspace gate was the sole
 * layer. With the fix, retrieval is two-layered like the entity stores (#60).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from 'looprag-contract/_shared';
import { RetrieveParamsSchema } from 'looprag-contract/retrieval';
import { createKeywordRetriever, createVectorRetriever } from '../../../src/domain/retrievers/index.js';
import { makeEmbeddingRow } from '../_helpers/factories.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const WS_A = 'ws-a'; // the WRONG tenant
const WS_B = 'ws-b'; // the owner tenant
const COLLECTION = makeId('col');
const DOC = makeId('doc');
const CHUNK = makeId('chk');
const TEXT = 'quantum backstop retrieval secret';

const stubEmbedder = {
  // `provider` and `model` are READONLY members of the `Embedder` interface and map 1-to-1
  // to the `embeddings.provider` / `embeddings.model` columns. This double omitted them: real
  // drift between test and contract, invisible because `tests/**` was outside the typecheck
  // (#139). `'stub'` is the value the production stub embedder itself declares.
  provider: 'stub' as const,
  model: 'stub',
  async embed(text: string): Promise<number[]> {
    return stubEmbed(text);
  },
  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map((t) => stubEmbed(t));
  },
};

/** Seed two workspaces + a chunk (with embedding) owned by WS_B. */
async function seedChunkUnderWsB(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING",
    [WS_A, 'Workspace A', WS_B, 'Workspace B'],
  );
  await pool.query(
    "INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [COLLECTION, 'c-iso61', WS_B],
  );
  await pool.query(
    "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type) VALUES ($1, $2, $3, 'ready', 'doc', 'raw')",
    [DOC, WS_B, COLLECTION],
  );
  // Chunk owned by WS_B (text_search is a GENERATED column → keyword works).
  await pool.query(
    "INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text) VALUES ($1, $2, $3, $4, 0, $5)",
    [CHUNK, DOC, WS_B, COLLECTION, TEXT],
  );
  const emb = makeEmbeddingRow(CHUNK, TEXT);
  await pool.query(
    "INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1, $2, $3, $4, $5, $6::vector)",
    [emb['id'], emb['chunk_id'], emb['provider'], emb['model'], emb['dimensions'], emb['vector']],
  );
}

describeIntegration('issue #61 — retrieval workspace isolation (2nd layer)', () => {
  setupCleanDb({ afterAll, beforeEach });

  it('vector retriever returns NOTHING for the WRONG tenant, the chunk for the OWNER', async () => {
    await seedChunkUnderWsB();
    const r = createVectorRetriever({ pool: await getPool(), embedder: stubEmbedder });

    // Wrong tenant — same collection, but workspace_id must exclude it.
    const wrong = await r.retrieve(
      RetrieveParamsSchema.parse({ query: TEXT, top_k: 10, collection: COLLECTION, workspaceId: WS_A }),
    );
    expect(wrong).toHaveLength(0);

    // Owner tenant — the chunk comes back.
    const owner = await r.retrieve(
      RetrieveParamsSchema.parse({ query: TEXT, top_k: 10, collection: COLLECTION, workspaceId: WS_B }),
    );
    expect(owner).toHaveLength(1);
    expect(owner[0]?.text).toBe(TEXT);
  });

  it('test_new_knobs_do_not_leak_cross_tenant (M10 T4.2)', async () => {
    // The M10 knobs must NEVER widen tenant scope: a WS_A query carrying
    // recency_bias + max_chunks_per_document (+ reading content_type) returns zero
    // WS_B rows; WS_B still gets its own chunk with content_type present.
    await seedChunkUnderWsB();
    const r = createVectorRetriever({ pool: await getPool(), embedder: stubEmbedder });

    const wrong = await r.retrieve(
      RetrieveParamsSchema.parse({
        query: TEXT,
        top_k: 10,
        collection: COLLECTION,
        workspaceId: WS_A,
        recency_bias: true,
        max_chunks_per_document: 5,
      }),
    );
    expect(wrong).toHaveLength(0); // isolation holds with the knobs active

    const owner = await r.retrieve(
      RetrieveParamsSchema.parse({
        query: TEXT,
        top_k: 10,
        collection: COLLECTION,
        workspaceId: WS_B,
        recency_bias: true,
        max_chunks_per_document: 5,
      }),
    );
    expect(owner).toHaveLength(1);
    expect(owner[0]?.text).toBe(TEXT);
    expect(owner[0]?.content_type).toBe('text');
  });

  it('vector retriever isolates by workspace_id even WITHOUT a collection filter', async () => {
    await seedChunkUnderWsB();
    const r = createVectorRetriever({ pool: await getPool(), embedder: stubEmbedder });

    // No collection → workspace_id is the ONLY tenant discriminator.
    const wrong = await r.retrieve(
      RetrieveParamsSchema.parse({ query: TEXT, top_k: 10, workspaceId: WS_A }),
    );
    expect(wrong).toHaveLength(0);
    const owner = await r.retrieve(
      RetrieveParamsSchema.parse({ query: TEXT, top_k: 10, workspaceId: WS_B }),
    );
    expect(owner).toHaveLength(1);
  });

  it('keyword retriever returns NOTHING for the WRONG tenant, the chunk for the OWNER', async () => {
    await seedChunkUnderWsB();
    const r = createKeywordRetriever({ pool: await getPool() });

    const wrong = await r.retrieve(
      RetrieveParamsSchema.parse({ query: 'quantum backstop', top_k: 10, collection: COLLECTION, workspaceId: WS_A }),
    );
    expect(wrong).toHaveLength(0);

    const owner = await r.retrieve(
      RetrieveParamsSchema.parse({ query: 'quantum backstop', top_k: 10, collection: COLLECTION, workspaceId: WS_B }),
    );
    expect(owner).toHaveLength(1);
    expect(owner[0]?.text).toBe(TEXT);
  });
});
