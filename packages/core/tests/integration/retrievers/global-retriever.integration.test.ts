/**
 * ROADMAP-v5.md M2 (plan T1.1) — the global retriever cosine-ranks community reports, maps each
 * to a representative source document, is workspace-isolated, and fail-closes. Real Postgres
 * (gated on LOOPKNOWLEDGE_PG_URI); deterministic stub embedder.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createStubEmbedder, stubEmbed } from '../../../src/domain/embedders/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createGlobalRetriever } from '../../../src/domain/retrievers/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS = 'ws-global';
const WS_OTHER = 'ws-other';
const COLL = 'col-global';
const DOC = 'doc-global';
const CHK = (n: number) => `chk_${String(n).padStart(24, '0')}`;

async function seedCorpus(workspaceId: string, opts: { summary: string; embedText: string }): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [workspaceId, workspaceId]);
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [COLL, 'C', workspaceId]);
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, name, source_type, workspace_id)
     VALUES ($1, $2, 'ready', 'The Marine Doc', 'text', $3) ON CONFLICT (id) DO NOTHING`,
    [DOC, COLL, workspaceId],
  );
  // two chunks belonging to DOC (the representative source document)
  for (const n of [1, 2]) {
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, workspace_id)
       VALUES ($1, $2, $3, $4, 'chunk text', $5) ON CONFLICT (id) DO NOTHING`,
      [CHK(n), DOC, COLL, n, workspaceId],
    );
  }
  // a community over those chunks, with a summary + embedding (as M1 would write)
  const scope = { workspaceId, collectionId: COLL };
  const ids = await createGraphStore(pool).upsertEntities(scope, [
    { name: 'Coral', normalizedName: 'coral' },
    { name: 'Reef', normalizedName: 'reef' },
  ]);
  const store = createCommunityStore(pool);
  await store.replaceCommunities(scope, [
    {
      communityKey: '0:0',
      level: 0,
      parentKey: null,
      memberEntityIds: [ids.get('coral')!, ids.get('reef')!],
      sourceChunkIds: [CHK(1), CHK(2)],
      size: 2,
    },
  ]);
  const row = await pool.query<{ id: string }>(
    'SELECT id FROM graph_communities WHERE workspace_id = $1 AND community_key = $2',
    [workspaceId, '0:0'],
  );
  await store.updateCommunityReport(scope, row.rows[0]!.id, opts.summary, stubEmbed(opts.embedText));
}

describeIntegration('global retriever — cosine over community reports (E2E)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('retrieves_the_community_report_mapped_to_its_source_document', async () => {
    await seedCorpus(WS, { summary: 'Marine research themes: coral reef decline.', embedText: 'marine themes' });
    const pool = await getPool();
    const retriever = createGlobalRetriever({ pool, embedder: createStubEmbedder({ dimensions: 1536 }) });
    // query embeds (stub) to the SAME vector the community was seeded with → cosine ~1.
    const out = await retriever.retrieve({
      query: 'marine themes',
      top_k: 5,
      strategy: 'global',
      rerank: false,
      recency_bias: false,
      workspaceId: WS,
      collection: COLL,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toBe('Marine research themes: coral reef decline.');
    expect(out[0]!.document_id).toBe(DOC); // mapped to the source document
    expect(out[0]!.document_name).toBe('The Marine Doc');
    expect(out[0]!.id).toMatch(/^chk_[a-z0-9]{24}$/); // schema-valid real chunk id
    expect(out[0]!.score).toBeGreaterThan(0.99); // same stub vector → cosine ≈ 1
  });

  it('is_isolated_by_workspace', async () => {
    await seedCorpus(WS, { summary: 'A themes.', embedText: 'x' });
    await seedCorpus(WS_OTHER, { summary: 'B themes.', embedText: 'x' });
    const pool = await getPool();
    const retriever = createGlobalRetriever({ pool, embedder: createStubEmbedder({ dimensions: 1536 }) });
    const out = await retriever.retrieve({
      query: 'x', top_k: 5, strategy: 'global', rerank: false, recency_bias: false, workspaceId: WS, collection: COLL,
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toBe('A themes.'); // never WS_OTHER's report
  });

  it('returns_empty_when_no_reports_exist', async () => {
    const pool = await getPool();
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [WS, WS]);
    const retriever = createGlobalRetriever({ pool, embedder: createStubEmbedder({ dimensions: 1536 }) });
    const out = await retriever.retrieve({
      query: 'anything', top_k: 5, strategy: 'global', rerank: false, recency_bias: false, workspaceId: WS, collection: COLL,
    });
    expect(out).toEqual([]);
  });
});
