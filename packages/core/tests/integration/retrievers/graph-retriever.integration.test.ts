/**
 * ROADMAP.md M20 T1.1 — the graph retriever traverses entity co-occurrence edges to
 * return the connected chunk, workspace-isolated, within the hop budget. Real Postgres.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { RetrieveParamsSchema } from '../../../src/contract/retrieval/retrieve-params.js';
import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createGraphRetriever } from '../../../src/domain/retrievers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const WS_A = 'ws-a';
const WS_B = 'ws-b';

/** Seed a workspace with a chunk + the graph entities/edges the extractor would produce. */
async function seedGraph(pool: Pool, ws: string): Promise<{ chunkId: string; collectionId: string }> {
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [ws, ws]);
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const docId = `doc-${ws}`;
  await pool.query(
    `INSERT INTO documents (id, collection_id, workspace_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1,$2,$3,'ready','done','d.txt','raw','inline://x',0,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
    [docId, collectionId, ws],
  );
  const chunk = makeChunkRow(docId, collectionId, 0, 'acme corp acquired beta inc; acme corp operates from berlin');
  const chunkId = chunk.id as string;
  await pool.query(
    `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [chunkId, docId, ws, collectionId, 0, chunk.text, JSON.stringify(chunk.metadata), chunk.token_count],
  );

  const store = createGraphStore(pool);
  const scope = { workspaceId: ws, collectionId };
  const ids = await store.upsertEntities(scope, [
    { name: 'Acme Corp', normalizedName: 'acme corp' },
    { name: 'Beta Inc', normalizedName: 'beta inc' },
    { name: 'Berlin', normalizedName: 'berlin' },
  ]);
  await store.upsertEdges(scope, [
    { srcEntityId: ids.get('acme corp')!, dstEntityId: ids.get('beta inc')!, sourceChunkId: chunkId },
    { srcEntityId: ids.get('acme corp')!, dstEntityId: ids.get('berlin')!, sourceChunkId: chunkId },
  ]);
  return { chunkId, collectionId };
}

describeIntegration('graph retriever traversal (M20 T1.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('anchors_a_query_entity_and_returns_the_connected_chunk', async () => {
    const pool = await getPool();
    const { chunkId } = await seedGraph(pool, WS_A);
    const retriever = createGraphRetriever({ pool });

    // "beta inc" anchors → 1 hop → acme corp, berlin → the chunk carrying those edges.
    const out = await retriever.retrieve(
      RetrieveParamsSchema.parse({ query: 'which city did beta inc relate to', top_k: 5, workspaceId: WS_A }),
    );
    expect(out.map((c) => c.id)).toContain(chunkId);
    expect(out[0]!.score).toBeGreaterThan(0);
  });

  it('is_workspace_isolated', async () => {
    const pool = await getPool();
    await seedGraph(pool, WS_A);
    await seedGraph(pool, WS_B);
    const retriever = createGraphRetriever({ pool });

    const outB = await retriever.retrieve(
      RetrieveParamsSchema.parse({ query: 'beta inc', top_k: 5, workspaceId: WS_B }),
    );
    // Every returned chunk belongs to WS_B's document, never WS_A's.
    for (const c of outB) expect(c.document_id).toBe(`doc-${WS_B}`);
    expect(outB.length).toBeGreaterThan(0);
  });

  it('unanchorable_query_returns_empty', async () => {
    const pool = await getPool();
    await seedGraph(pool, WS_A);
    const retriever = createGraphRetriever({ pool });
    const out = await retriever.retrieve(
      RetrieveParamsSchema.parse({ query: 'nonexistent zzz qqq token', top_k: 5, workspaceId: WS_A }),
    );
    expect(out).toEqual([]);
  });
});
