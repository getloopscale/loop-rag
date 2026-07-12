/**
 * ROADMAP-v5.md M0 (plan T3.1) — the communities stage detects + persists communities
 * end-to-end over a real (workspace, collection) graph, is best-effort on store failure,
 * and no-ops when there are no edges. Real Postgres (gated on LOOPKNOWLEDGE_PG_URI).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { communitiesStage } from '../../../src/domain/pipeline/index.js';
import {
  createCommunityStore,
  createGraphStore,
  type CommunityStore,
} from '../../../src/domain/graph-store/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS = 'ws-stage';
const COLL = 'col-stage';
const DOC = 'doc-stage';

/** Seed the workspace → collection → document → one chunk chain the stage resolves scope from. */
async function seedDocChain(): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [WS, 'WS Stage']);
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [
    COLL,
    'Coll Stage',
    WS,
  ]);
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, name, source_type, workspace_id)
     VALUES ($1, $2, 'ready', 'Doc Stage', 'text', $3) ON CONFLICT (id) DO NOTHING`,
    [DOC, COLL, WS],
  );
  await pool.query(
    `INSERT INTO chunks (id, document_id, collection_id, index, text, workspace_id)
     VALUES ($1, $2, $3, 0, 'hello', $4) ON CONFLICT (id) DO NOTHING`,
    ['chk-stage', DOC, COLL, WS],
  );
}

/** Seed a two-cluster graph (a-b-c triangle, d-e-f triangle, one bridge c-d). */
async function seedTwoClusterGraph(): Promise<void> {
  const pool = await getPool();
  const store = createGraphStore(pool);
  const scope = { workspaceId: WS, collectionId: COLL };
  const ids = await store.upsertEntities(
    scope,
    ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ name: n, normalizedName: n })),
  );
  const id = (n: string) => ids.get(n)!;
  const edges = [
    ['a', 'b'],
    ['b', 'c'],
    ['a', 'c'],
    ['d', 'e'],
    ['e', 'f'],
    ['d', 'f'],
    ['c', 'd'],
  ];
  for (const [s, t] of edges) {
    await store.upsertEdges(scope, [{ srcEntityId: id(s!), dstEntityId: id(t!), sourceChunkId: 'chk-stage' }]);
  }
}

describeIntegration('communities stage — E2E detection + persistence', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('detects_and_persists_communities_and_reports_count', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedTwoClusterGraph();

    const result = await communitiesStage(
      { communityStore: createCommunityStore(pool), pool, seed: '42' },
      { doc_id: DOC, collection_id: COLL },
    );

    // Metric observed non-zero (wiring pillar c): the two clusters → ≥ 2 communities.
    expect(result.community_count).toBeGreaterThanOrEqual(2);
    const rows = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_communities WHERE workspace_id = $1 AND level = 0',
      [WS],
    );
    expect(Number(rows.rows[0]?.c)).toBe(2); // {a,b,c} and {d,e,f}
  });

  it('is_best_effort_style_noop_when_no_edges', async () => {
    const pool = await getPool();
    await seedDocChain(); // chunk exists (scope resolves) but no graph edges
    const result = await communitiesStage(
      { communityStore: createCommunityStore(pool), pool, seed: '42' },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.community_count).toBe(0);
    const rows = await pool.query<{ c: string }>('SELECT count(*)::text AS c FROM graph_communities WHERE workspace_id = $1', [
      WS,
    ]);
    expect(Number(rows.rows[0]?.c)).toBe(0);
  });

  it('propagates_store_failure_so_the_worker_can_swallow_it', async () => {
    // The worker wraps the stage in try/catch (best-effort). Here we assert the stage
    // surfaces a failing store as a typed error the worker's catch handles — it does not
    // silently succeed on a broken store.
    const pool = await getPool();
    await seedDocChain();
    await seedTwoClusterGraph();
    const failingStore: CommunityStore = {
      replaceCommunities: () => Promise.reject(new Error('store down')),
      countByWorkspace: () => Promise.resolve({ communities: 0 }),
    };
    await expect(
      communitiesStage({ communityStore: failingStore, pool, seed: '42' }, { doc_id: DOC, collection_id: COLL }),
    ).rejects.toThrow('store down');
  });

  it('noop_when_document_has_no_chunks', async () => {
    const pool = await getPool();
    // no seed → scope cannot resolve
    const result = await communitiesStage(
      { communityStore: createCommunityStore(pool), pool, seed: '42' },
      { doc_id: 'missing-doc', collection_id: COLL },
    );
    expect(result.community_count).toBe(0);
  });
});
