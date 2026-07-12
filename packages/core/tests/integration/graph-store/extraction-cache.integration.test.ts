/**
 * ROADMAP-v6 M1 (T0.1) — the graph_extraction_cache round-trip over REAL Postgres.
 * Proves get/put by content sha (the reuse cache key) and a miss returning null.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { makeId } from '../../../src/contract/_shared/id.js';
import { createGraphStore, type CachedExtraction, type GraphScope } from '../../../src/domain/graph-store/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

async function seedScope(): Promise<GraphScope> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  const collectionId = makeId('col');
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [collectionId, 'cache-col']);
  return { workspaceId: 'default', collectionId };
}

describeIntegration('graph_extraction_cache round-trip (ROADMAP-v6 M1 T0.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_extraction_cache_roundtrip', async () => {
    const pool = await getPool();
    const scope = await seedScope();
    const store = createGraphStore(pool);
    const cached: CachedExtraction = {
      entities: [{ name: 'Ada', normalizedName: 'ada', mentionCount: 1, type: 'person' }],
      edges: [{ srcNormalizedName: 'ada', dstNormalizedName: 'engine', weight: 3 }],
      tokens: 42,
    };
    await store.putCachedExtraction(scope, 'sha_abc', cached);
    const got = await store.getCachedExtraction(scope, 'sha_abc');
    expect(got).not.toBeNull();
    expect(got?.entities[0]?.type).toBe('person');
    expect(got?.edges[0]?.weight).toBe(3);
    expect(got?.tokens).toBe(42);
  });

  it('test_extraction_cache_miss_returns_null', async () => {
    const pool = await getPool();
    const scope = await seedScope();
    const store = createGraphStore(pool);
    expect(await store.getCachedExtraction(scope, 'sha_unknown')).toBeNull();
  });

  it('test_upsert_edges_persists_description', async () => {
    // ROADMAP-v6 M2 — a described relationship persists its text on graph_edges.description.
    const pool = await getPool();
    const scope = await seedScope();
    const store = createGraphStore(pool);
    const ids = await store.upsertEntities(scope, [
      { name: 'Ada', normalizedName: 'ada', mentionCount: 1 },
      { name: 'Babbage', normalizedName: 'babbage', mentionCount: 1 },
    ]);
    await store.upsertEdges(scope, [
      {
        srcEntityId: ids.get('ada')!,
        dstEntityId: ids.get('babbage')!,
        weight: 8,
        sourceChunkId: 'chk_1',
        description: 'Ada wrote programs for the engine',
      },
    ]);
    const row = await pool.query<{ description: string }>(
      'SELECT description FROM graph_edges WHERE collection_id = $1 LIMIT 1',
      [scope.collectionId],
    );
    expect(row.rows[0]?.description).toBe('Ada wrote programs for the engine');
  });

  it('test_upsert_edges_description_merge_keeps_first_non_empty', async () => {
    // ROADMAP-v6 M2 — on conflict the existing non-empty description survives
    // (COALESCE(NULLIF(existing,''), new)); a later re-upsert does not overwrite it.
    const pool = await getPool();
    const scope = await seedScope();
    const store = createGraphStore(pool);
    const ids = await store.upsertEntities(scope, [
      { name: 'A', normalizedName: 'a', mentionCount: 1 },
      { name: 'B', normalizedName: 'b', mentionCount: 1 },
    ]);
    const src = ids.get('a')!;
    const dst = ids.get('b')!;
    await store.upsertEdges(scope, [{ srcEntityId: src, dstEntityId: dst, weight: 1, sourceChunkId: 'c1', description: 'the first description' }]);
    await store.upsertEdges(scope, [{ srcEntityId: src, dstEntityId: dst, weight: 1, sourceChunkId: 'c2', description: 'a later, different description' }]);
    const row = await pool.query<{ description: string }>('SELECT description FROM graph_edges WHERE collection_id = $1', [scope.collectionId]);
    expect(row.rows[0]?.description).toBe('the first description');
  });

  it('test_extraction_cache_put_is_idempotent_on_sha', async () => {
    const pool = await getPool();
    const scope = await seedScope();
    const store = createGraphStore(pool);
    const ext: CachedExtraction = { entities: [], edges: [], tokens: 1 };
    await store.putCachedExtraction(scope, 'sha_dup', ext);
    await store.putCachedExtraction(scope, 'sha_dup', ext); // ON CONFLICT DO NOTHING — no throw
    const n = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_extraction_cache WHERE collection_id = $1 AND extraction_sha = $2',
      [scope.collectionId, 'sha_dup'],
    );
    expect(Number(n.rows[0]?.c)).toBe(1);
  });
});
