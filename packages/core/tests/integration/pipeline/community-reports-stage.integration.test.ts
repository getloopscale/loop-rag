/**
 * ROADMAP-v5.md M1 (plan T3.1) — the community-reports stage generates + persists a report
 * per community, REUSES the sha-cache on a second run (zero new LLM calls), halts fail-closed
 * at the token cap, and skips a malformed report best-effort. Real Postgres (gated on
 * LOOPKNOWLEDGE_PG_URI); deterministic fake LLM + stub embedder (no real OpenAI).
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { createStubEmbedder } from '../../../src/domain/embedders/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import type { LlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage } from '../../../src/domain/pipeline/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const WS = 'ws-rep-stage';
const COLL = 'col-rep-stage';
const DOC = 'doc-rep-stage';

async function seedDocChain(): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [WS, 'WS']);
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [
    COLL,
    'Coll',
    WS,
  ]);
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, name, source_type, workspace_id)
     VALUES ($1, $2, 'ready', 'Doc', 'text', $3) ON CONFLICT (id) DO NOTHING`,
    [DOC, COLL, WS],
  );
  await pool.query(
    `INSERT INTO chunks (id, document_id, collection_id, index, text, workspace_id)
     VALUES ($1, $2, $3, 0, 'hello', $4) ON CONFLICT (id) DO NOTHING`,
    ['chk-rep', DOC, COLL, WS],
  );
}

/** Seed a two-cluster graph + run detection so communities exist. */
async function seedCommunities(): Promise<void> {
  const pool = await getPool();
  const store = createGraphStore(pool);
  const scope = { workspaceId: WS, collectionId: COLL };
  const ids = await store.upsertEntities(
    scope,
    ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ name: n, normalizedName: n })),
  );
  const id = (n: string) => ids.get(n)!;
  for (const [s, t] of [['a', 'b'], ['b', 'c'], ['a', 'c'], ['d', 'e'], ['e', 'f'], ['d', 'f'], ['c', 'd']]) {
    await store.upsertEdges(scope, [{ srcEntityId: id(s!), dstEntityId: id(t!), sourceChunkId: 'chk-rep' }]);
  }
  await communitiesStage({ communityStore: createCommunityStore(pool), pool, seed: '42' }, { doc_id: DOC, collection_id: COLL });
}

/** A deterministic fake LLM returning a valid report JSON, counting calls. */
function fakeLlm(): LlmProvider & { calls: () => number } {
  const generate = vi.fn(async () => ({
    text: JSON.stringify({
      title: 'Cluster',
      summary: 'A themed cluster.',
      findings: [{ summary: 'f', explanation: 'e' }],
    }),
    finishReason: 'stop' as const,
    usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
  }));
  return { generate, calls: () => generate.mock.calls.length };
}

describeIntegration('community-reports stage — E2E generate + cache-reuse + cost-halt', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('generates_reports_and_persists_summary_and_embedding', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities();
    const llm = fakeLlm();
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: llm, embedder: createStubEmbedder({ dimensions: 1536 }), pool },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.generated).toBeGreaterThanOrEqual(2); // 2 clusters → ≥ 2 reports
    expect(result.tokensUsed).toBeGreaterThan(0);
    // summary + embedding written onto the community rows
    const rows = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_communities WHERE workspace_id = $1 AND summary IS NOT NULL AND embedding IS NOT NULL AND level = 0',
      [WS],
    );
    expect(Number(rows.rows[0]?.c)).toBe(2);
  });

  it('second_run_reuses_cache_with_zero_new_llm_calls', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities();
    const llm = fakeLlm();
    const deps = {
      communityStore: createCommunityStore(pool),
      llmProvider: llm,
      embedder: createStubEmbedder({ dimensions: 1536 }),
      pool,
    };
    const first = await communityReportsStage(deps, { doc_id: DOC, collection_id: COLL });
    const callsAfterFirst = llm.calls();
    expect(first.generated).toBeGreaterThanOrEqual(2);
    expect(callsAfterFirst).toBe(first.generated);

    // M0 re-detects communities (fresh rows), then reports run again — same content sha → cache hit.
    await seedCommunities();
    const second = await communityReportsStage(deps, { doc_id: DOC, collection_id: COLL });
    expect(second.reused).toBeGreaterThanOrEqual(2);
    expect(second.generated).toBe(0);
    expect(llm.calls()).toBe(callsAfterFirst); // ZERO new LLM calls on reuse
  });

  it('halts_fail_closed_when_token_cap_is_zero', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities();
    const llm = fakeLlm();
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: llm, embedder: createStubEmbedder({ dimensions: 1536 }), pool, tokenCap: 0 },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.halted).toBe(true);
    expect(result.generated).toBe(0);
    expect(llm.calls()).toBe(0); // no LLM call at a 0 cap
  });

  it('halts_mid_run_with_partial_reports_intact_at_a_small_cap', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities(); // 2 communities, each report costs 30 tokens (fake)
    const llm = fakeLlm();
    // cap = one report's cost (30 tokens, fake): after the 1st report tokensUsed(30) >= cap(30),
    // so the 2nd is gated → generate exactly one, then halt (stop-before-next-call semantics).
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: llm, embedder: createStubEmbedder({ dimensions: 1536 }), pool, tokenCap: 30 },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.halted).toBe(true);
    expect(result.generated).toBe(1); // exactly one report before the cap gated the next
    // the one generated report is persisted (partial progress intact)
    const rows = await pool.query<{ c: string }>('SELECT count(*)::text AS c FROM graph_community_reports WHERE workspace_id = $1', [WS]);
    expect(Number(rows.rows[0]?.c)).toBe(1);
  });

  it('embed_failure_persists_report_with_null_embedding', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities();
    const llm = fakeLlm();
    const failingEmbedder = {
      provider: 'stub' as const,
      model: 'failing',
      embed: () => Promise.reject(new Error('embed down')),
      embedBatch: () => Promise.reject(new Error('embed down')),
    };
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: llm, embedder: failingEmbedder, pool },
      { doc_id: DOC, collection_id: COLL },
    );
    // reports are still generated (not skipped), but with a null embedding (plan semantic).
    expect(result.generated).toBeGreaterThanOrEqual(2);
    const rows = await pool.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM graph_community_reports WHERE workspace_id = $1 AND embedding IS NULL',
      [WS],
    );
    expect(Number(rows.rows[0]?.c)).toBe(2);
  });

  it('skips_a_community_best_effort_on_malformed_llm_output', async () => {
    const pool = await getPool();
    await seedDocChain();
    await seedCommunities();
    // LLM returns junk → that community is skipped, the stage does not throw.
    const junkLlm: LlmProvider = {
      generate: async () => ({ text: 'not json', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }),
    };
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: junkLlm, embedder: createStubEmbedder({ dimensions: 1536 }), pool },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.generated).toBe(0); // all skipped
    // no report rows written (all malformed)
    const rows = await pool.query<{ c: string }>('SELECT count(*)::text AS c FROM graph_community_reports WHERE workspace_id = $1', [WS]);
    expect(Number(rows.rows[0]?.c)).toBe(0);
  });

  it('noop_when_no_communities', async () => {
    const pool = await getPool();
    await seedDocChain(); // chunk exists but no graph/communities
    const result = await communityReportsStage(
      { communityStore: createCommunityStore(pool), llmProvider: fakeLlm(), embedder: createStubEmbedder({ dimensions: 1536 }), pool },
      { doc_id: DOC, collection_id: COLL },
    );
    expect(result.generated).toBe(0);
    expect(result.reused).toBe(0);
  });
});
