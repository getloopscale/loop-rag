/**
 * ROADMAP-v5.md M0 (plan T0.2 + T1.1) — the community store is workspace-isolated,
 * idempotent under repeated replace, and race-safe (last-writer-wins) under parallel
 * replaces of the same scope. Real Postgres (gated on LOOPKNOWLEDGE_PG_URI).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createCommunityStore, createGraphStore, type CommunityInput } from '../../../src/domain/graph-store/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS_A = 'ws-a';
const WS_B = 'ws-b';
const COLL = 'col-comm';

async function seedWorkspaces(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'INSERT INTO workspaces (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING',
    [WS_A, 'Workspace A', WS_B, 'Workspace B'],
  );
}

/** Seed two entities in a scope, returning their ids so communities can reference them. */
async function seedEntities(workspaceId: string): Promise<[string, string]> {
  const pool = await getPool();
  const ids = await createGraphStore(pool).upsertEntities({ workspaceId, collectionId: COLL }, [
    { name: 'A', normalizedName: 'a' },
    { name: 'B', normalizedName: 'b' },
  ]);
  return [ids.get('a')!, ids.get('b')!];
}

function community(key: string, members: string[]): CommunityInput {
  return { communityKey: key, level: 0, parentKey: null, memberEntityIds: members, sourceChunkIds: ['ch'], size: members.length };
}

describeIntegration('graph community store — isolation + idempotency + concurrency', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('communities_are_isolated_by_workspace', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const [a1, b1] = await seedEntities(WS_A);
    const [a2, b2] = await seedEntities(WS_B);
    const store = createCommunityStore(pool);

    await store.replaceCommunities({ workspaceId: WS_A, collectionId: COLL }, [community('0:0', [a1, b1])]);
    await store.replaceCommunities({ workspaceId: WS_B, collectionId: COLL }, [community('0:0', [a2, b2])]);

    expect((await store.countByWorkspace(WS_A)).communities).toBe(1);
    expect((await store.countByWorkspace(WS_B)).communities).toBe(1);
    // A read scoped to WS_A never sees WS_B's rows.
    const rows = await pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM graph_communities ORDER BY workspace_id',
    );
    expect(rows.rows.map((r) => r.workspace_id)).toEqual([WS_A, WS_B]);
  });

  it('replace_is_idempotent_and_replaces_membership', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const [a, b] = await seedEntities(WS_A);
    const store = createCommunityStore(pool);
    const scope = { workspaceId: WS_A, collectionId: COLL };

    // First replace: one community with both members.
    await store.replaceCommunities(scope, [community('0:0', [a, b])]);
    // Second replace: a different community set (splits into two singletons).
    await store.replaceCommunities(scope, [community('0:0', [a]), community('0:1', [b])]);

    expect((await store.countByWorkspace(WS_A)).communities).toBe(2); // replaced, not accumulated
    const members = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_community_members WHERE workspace_id = $1',
      [WS_A],
    );
    expect(Number(members.rows[0]?.c)).toBe(2); // old membership gone, new membership in
  });

  // #### Concurrency tests — parallel replace under Promise.all → last-writer-wins.
  it('parallel_replace_of_same_scope_is_last_writer_wins_not_mixed', async () => {
    const pool = await getPool();
    await seedWorkspaces();
    const [a, b] = await seedEntities(WS_A);
    const store = createCommunityStore(pool);
    const scope = { workspaceId: WS_A, collectionId: COLL };

    // Two concurrent replaces with DISJOINT community keys. Without the per-scope
    // advisory lock both INSERTs would coexist (mixed state, 3 rows). With it, the
    // final state is exactly one caller's set.
    const setA = [community('0:0', [a, b])];
    const setB = [community('0:1', [a]), community('0:2', [b])];
    await Promise.all([store.replaceCommunities(scope, setA), store.replaceCommunities(scope, setB)]);

    const count = (await store.countByWorkspace(WS_A)).communities;
    // Exactly one caller's set survived — never the union (3).
    expect([setA.length, setB.length]).toContain(count);
    expect(count).not.toBe(setA.length + setB.length);
  });

  it('acquire_failure_surfaces_typed_error', async () => {
    // Negative case: a pool whose connect() rejects → typed CommunityStoreError.
    const brokenPool = {
      connect: () => Promise.reject(new Error('no connection')),
      query: () => Promise.reject(new Error('unused')),
    };
    const store = createCommunityStore(brokenPool as never);
    await expect(
      store.replaceCommunities({ workspaceId: WS_A, collectionId: COLL }, []),
    ).rejects.toMatchObject({ name: 'CommunityStoreError' });
  });
});
