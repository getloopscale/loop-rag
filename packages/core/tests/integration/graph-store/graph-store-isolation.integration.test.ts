/**
 * ROADMAP.md M19 T1.2 — the graph store is idempotent, workspace-isolated, and
 * race-safe against parallel writes. Real Postgres (gated on LOOPKNOWLEDGE_PG_URI).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS_A = 'ws-a';
const WS_B = 'ws-b';
const COLL = 'col-graph';

async function seedWorkspaces(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'INSERT INTO workspaces (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING',
    [WS_A, 'Workspace A', WS_B, 'Workspace B'],
  );
}

describeIntegration('graph store — isolation + idempotency', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('upsert_entities_is_idempotent_and_accumulates_mention_count', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const store = createGraphStore(pool);
    const scope = { workspaceId: WS_A, collectionId: COLL };

    await store.upsertEntities(scope, [{ name: 'Acme Corp', normalizedName: 'acme corp' }]);
    const second = await store.upsertEntities(scope, [{ name: 'Acme Corp', normalizedName: 'acme corp' }]);

    const { entities } = await store.countByWorkspace(WS_A);
    expect(entities).toBe(1); // one row, not two
    const row = await pool.query<{ mention_count: number }>(
      'SELECT mention_count FROM graph_entities WHERE workspace_id = $1 AND normalized_name = $2',
      [WS_A, 'acme corp'],
    );
    expect(row.rows[0]?.mention_count).toBe(2); // accumulated
    expect([...second.values()]).toHaveLength(1); // returns the (same) id
  });

  it('entities_are_isolated_by_workspace', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const store = createGraphStore(pool);

    await store.upsertEntities({ workspaceId: WS_A, collectionId: COLL }, [
      { name: 'Shared', normalizedName: 'shared' },
    ]);
    await store.upsertEntities({ workspaceId: WS_B, collectionId: COLL }, [
      { name: 'Shared', normalizedName: 'shared' },
    ]);

    expect((await store.countByWorkspace(WS_A)).entities).toBe(1);
    expect((await store.countByWorkspace(WS_B)).entities).toBe(1);
    // Distinct rows, each owned by its own workspace.
    const rows = await pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM graph_entities WHERE normalized_name = $1 ORDER BY workspace_id',
      ['shared'],
    );
    expect(rows.rows.map((r) => r.workspace_id)).toEqual([WS_A, WS_B]);
  });

  it('upsert_edges_accumulates_weight_and_unions_source_chunk_ids', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const store = createGraphStore(pool);
    const scope = { workspaceId: WS_A, collectionId: COLL };
    const ids = await store.upsertEntities(scope, [
      { name: 'A', normalizedName: 'a' },
      { name: 'B', normalizedName: 'b' },
    ]);
    const [a, b] = [ids.get('a')!, ids.get('b')!];

    await store.upsertEdges(scope, [{ srcEntityId: a, dstEntityId: b, sourceChunkId: 'chunk-1' }]);
    // Same pair, reversed direction (undirected), different chunk → accumulates.
    await store.upsertEdges(scope, [{ srcEntityId: b, dstEntityId: a, sourceChunkId: 'chunk-2' }]);

    const { edges } = await store.countByWorkspace(WS_A);
    expect(edges).toBe(1); // one undirected row
    const row = await pool.query<{ weight: number; source_chunk_ids: string[] }>(
      'SELECT weight, source_chunk_ids FROM graph_edges WHERE workspace_id = $1',
      [WS_A],
    );
    expect(row.rows[0]?.weight).toBe(2);
    expect([...(row.rows[0]?.source_chunk_ids ?? [])].sort()).toEqual(['chunk-1', 'chunk-2']);
  });

  it('upsert_of_unknown_column_surfaces_typed_GraphStoreError', async () => {
    // Negative case: a broken pool (query throws) → typed error, not a raw driver leak.
    const brokenPool = {
      query: () => Promise.reject(new Error('connection terminated')),
    };
    const store = createGraphStore(brokenPool as never);
    await expect(
      store.upsertEntities({ workspaceId: WS_A, collectionId: COLL }, [{ name: 'X', normalizedName: 'x' }]),
    ).rejects.toMatchObject({ name: 'GraphStoreError' });
  });

  // #### Concurrency tests — parallel test: a concurrent-write race under Promise.all.
  it('upsert_same_entity_under_parallel_writes_does_not_duplicate', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const store = createGraphStore(pool);
    const scope = { workspaceId: WS_A, collectionId: COLL };

    // Two concurrent upserts of the same entity, awaited in parallel. The unique
    // index serializes the race at the DB — exactly one row must result.
    await Promise.all([
      store.upsertEntities(scope, [{ name: 'Race', normalizedName: 'race' }]),
      store.upsertEntities(scope, [{ name: 'Race', normalizedName: 'race' }]),
    ]);

    expect((await store.countByWorkspace(WS_A)).entities).toBe(1);
    const row = await pool.query<{ mention_count: number }>(
      'SELECT mention_count FROM graph_entities WHERE workspace_id = $1 AND normalized_name = $2',
      [WS_A, 'race'],
    );
    expect(row.rows[0]?.mention_count).toBe(2); // both writes counted
  });
});
