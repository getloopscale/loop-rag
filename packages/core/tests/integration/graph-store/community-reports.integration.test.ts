/**
 * ROADMAP-v5.md M1 (plan T0.2 + T1.1) — the report cache + community-report store methods
 * are workspace-isolated, sha-idempotent, and correctly read members/provenance + write
 * summary/embedding. Real Postgres (gated on LOOPKNOWLEDGE_PG_URI).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import {
  createCommunityStore,
  createGraphStore,
  type CommunityInput,
  type CommunityReportRecord,
} from '../../../src/domain/graph-store/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS_A = 'ws-a';
const WS_B = 'ws-b';
const COLL = 'col-rep';

async function seedWorkspaces(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'INSERT INTO workspaces (id, name) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING',
    [WS_A, 'Workspace A', WS_B, 'Workspace B'],
  );
}

/** Seed two entities + a community owning them, return [communityId, entityIds]. */
async function seedCommunity(workspaceId: string): Promise<{ communityId: string; entityIds: [string, string] }> {
  const pool = await getPool();
  const scope = { workspaceId, collectionId: COLL };
  const ids = await createGraphStore(pool).upsertEntities(scope, [
    { name: 'Acme', normalizedName: 'acme' },
    { name: 'Beta', normalizedName: 'beta' },
  ]);
  const a = ids.get('acme')!;
  const b = ids.get('beta')!;
  const community: CommunityInput = {
    communityKey: '0:0',
    level: 0,
    parentKey: null,
    memberEntityIds: [a, b],
    sourceChunkIds: ['ch1'],
    size: 2,
  };
  await createCommunityStore(pool).replaceCommunities(scope, [community]);
  const row = await pool.query<{ id: string }>(
    'SELECT id FROM graph_communities WHERE workspace_id = $1 AND collection_id = $2 AND community_key = $3',
    [workspaceId, COLL, '0:0'],
  );
  return { communityId: row.rows[0]!.id, entityIds: [a, b] };
}

function report(sha: string, embedding: number[] | null): CommunityReportRecord {
  return {
    reportSha: sha,
    title: 'Acme & Beta',
    summary: 'A partnership cluster.',
    fullContent: '# Acme & Beta\n\nA partnership cluster.',
    findings: [{ summary: 'Partnership', explanation: 'Acme and Beta co-occur.' }],
    embedding,
  };
}

describeIntegration('community reports — store methods + cache isolation', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('list_communities_for_report_returns_members_and_provenance', async () => {
    await seedWorkspaces();
    const { entityIds } = await seedCommunity(WS_A);
    const pool = await getPool();
    const list = await createCommunityStore(pool).listCommunitiesForReport({ workspaceId: WS_A, collectionId: COLL });
    expect(list).toHaveLength(1);
    expect(list[0]!.communityKey).toBe('0:0');
    expect(list[0]!.sourceChunkIds).toEqual(['ch1']);
    expect([...list[0]!.members.map((m) => m.id)].sort()).toEqual([...entityIds].sort());
    expect([...list[0]!.members.map((m) => m.name)].sort()).toEqual(['Acme', 'Beta']);
  });

  it('put_then_get_cached_report_roundtrips_including_embedding', async () => {
    await seedWorkspaces();
    await seedCommunity(WS_A);
    const store = createCommunityStore(await getPool());
    const scope = { workspaceId: WS_A, collectionId: COLL };
    const emb = Array.from({ length: 1536 }, (_, i) => (i % 7) / 10);
    await store.putCachedReport(scope, report('sha-1', emb));

    const got = await store.getCachedReport(scope, 'sha-1');
    expect(got).not.toBeNull();
    expect(got!.title).toBe('Acme & Beta');
    expect(got!.findings).toEqual([{ summary: 'Partnership', explanation: 'Acme and Beta co-occur.' }]);
    expect(got!.embedding).toHaveLength(1536);
    expect(got!.embedding![0]).toBeCloseTo(emb[0]!, 5);
    // miss returns null
    expect(await store.getCachedReport(scope, 'nope')).toBeNull();
  });

  it('put_cached_report_is_idempotent_on_sha', async () => {
    await seedWorkspaces();
    await seedCommunity(WS_A);
    const store = createCommunityStore(await getPool());
    const scope = { workspaceId: WS_A, collectionId: COLL };
    await store.putCachedReport(scope, report('sha-dup', null));
    await store.putCachedReport(scope, report('sha-dup', null)); // ON CONFLICT DO NOTHING
    const pool = await getPool();
    const c = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_community_reports WHERE workspace_id = $1 AND report_sha = $2',
      [WS_A, 'sha-dup'],
    );
    expect(Number(c.rows[0]?.c)).toBe(1);
  });

  it('update_community_report_writes_summary_and_embedding_scoped', async () => {
    await seedWorkspaces();
    const { communityId } = await seedCommunity(WS_A);
    const store = createCommunityStore(await getPool());
    const scope = { workspaceId: WS_A, collectionId: COLL };
    const emb = Array.from({ length: 1536 }, () => 0.5);
    await store.updateCommunityReport(scope, communityId, 'the summary', emb);

    const pool = await getPool();
    const row = await pool.query<{ summary: string; embedding: string | null }>(
      'SELECT summary, embedding::text AS embedding FROM graph_communities WHERE id = $1',
      [communityId],
    );
    expect(row.rows[0]?.summary).toBe('the summary');
    expect(row.rows[0]?.embedding).not.toBeNull();
  });

  it('reports_cache_is_isolated_by_workspace', async () => {
    await seedWorkspaces();
    await seedCommunity(WS_A);
    await seedCommunity(WS_B);
    const store = createCommunityStore(await getPool());
    await store.putCachedReport({ workspaceId: WS_A, collectionId: COLL }, report('shared-sha', null));
    await store.putCachedReport({ workspaceId: WS_B, collectionId: COLL }, report('shared-sha', null));
    // Same sha in two workspaces → two distinct rows; a scoped get sees only its own.
    const a = await store.getCachedReport({ workspaceId: WS_A, collectionId: COLL }, 'shared-sha');
    const b = await store.getCachedReport({ workspaceId: WS_B, collectionId: COLL }, 'shared-sha');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const pool = await getPool();
    const rows = await pool.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM graph_community_reports WHERE report_sha = $1 ORDER BY workspace_id',
      ['shared-sha'],
    );
    expect(rows.rows.map((r) => r.workspace_id)).toEqual([WS_A, WS_B]);
  });

  it('list_failure_surfaces_typed_error', async () => {
    const broken = {
      connect: () => Promise.reject(new Error('x')),
      query: () => Promise.reject(new Error('boom')),
    };
    const store = createCommunityStore(broken as never);
    await expect(
      store.listCommunitiesForReport({ workspaceId: WS_A, collectionId: COLL }),
    ).rejects.toMatchObject({ name: 'CommunityStoreError' });
  });
});
