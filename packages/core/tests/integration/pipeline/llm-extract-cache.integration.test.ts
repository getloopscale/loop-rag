/**
 * ROADMAP-v6 M1 (T3.1) — the extraction cache proves ZERO new LLM calls on an
 * unchanged re-ingest. REAL Postgres; a call-counting LlmProvider stub (deterministic,
 * no real tokens) so the "zero new calls" assertion is exact. Also covers the
 * fail-closed token ceiling over the real cache table.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { makeId } from '../../../src/contract/_shared/id.js';
import { createLlmGraphExtractor, DEFAULT_ENTITY_TYPES, extractionSha } from '../../../src/domain/extraction/index.js';
import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import type { LlmProvider, LlmResponse } from '../../../src/domain/llm-providers/types.js';
import { extractStage } from '../../../src/domain/pipeline/stages/extract-stage.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

const RESPONSE =
  '("entity"<|>ADA<|>PERSON<|>a)##("entity"<|>BABBAGE<|>PERSON<|>b)##' +
  '("relationship"<|>ADA<|>BABBAGE<|>worked with<|>8)##<|COMPLETE|>';

function countingProvider(): { provider: LlmProvider; calls: () => number } {
  let calls = 0;
  const provider: LlmProvider = {
    async generate(): Promise<LlmResponse> {
      calls += 1;
      return { text: RESPONSE, finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 } };
    },
  };
  return { provider, calls: () => calls };
}

async function seedDocWithChunks(pool: Pool, texts: string[]): Promise<{ docId: string; collectionId: string }> {
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  const collectionId = makeId('col');
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [collectionId, 'cache-col']);
  const docId = makeId('doc');
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1, $2, 'processing', 'ingest', 'inline', 'raw', 'inline://x', 0, 0, '{}', ARRAY[]::text[])",
    [docId, collectionId],
  );
  for (let i = 0; i < texts.length; i++) {
    await pool.query(
      'INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text) VALUES ($1, $2, $3, $4, $5, $6)',
      [makeId('chk'), docId, 'default', collectionId, i, texts[i]],
    );
  }
  return { docId, collectionId };
}

function makeCacheDeps(pool: Pool, provider: LlmProvider) {
  const lastUsage = { total: 0 };
  const extractor = createLlmGraphExtractor({
    llmProvider: provider,
    onUsage: (u) => {
      lastUsage.total = u.totalTokens;
    },
    maxGleanings: 0, // single-pass — these tests pin CACHE behavior, not gleaning round counts
  });
  return {
    extractor,
    graphStore: createGraphStore(pool),
    pool,
    cacheKey: (text: string) => extractionSha(text, DEFAULT_ENTITY_TYPES, undefined),
    lastUsage,
  };
}

describeIntegration('ingest × LLM extraction cache (ROADMAP-v6 M1 T3.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_reingest_unchanged_makes_zero_new_llm_calls', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDocWithChunks(pool, ['Ada worked with Babbage.', 'Babbage built engines.']);
    const cp = countingProvider();
    const deps = makeCacheDeps(pool, cp.provider);

    const first = await extractStage(deps, { doc_id: docId, collection_id: collectionId });
    expect(first.generated).toBe(2);
    expect(first.reused).toBe(0);
    expect(cp.calls()).toBe(2);

    // Re-run over the SAME chunks → all served from the cache, ZERO new LLM calls.
    const second = await extractStage(deps, { doc_id: docId, collection_id: collectionId });
    expect(second.generated).toBe(0);
    expect(second.reused).toBe(2);
    expect(cp.calls()).toBe(2); // delta 0 — the cache eliminated the LLM calls
    // The reused (cache-hit) extraction still populates the graph in real PG.
    expect(second.entity_count).toBeGreaterThan(0);
    expect((await createGraphStore(pool).countByWorkspace('default')).entities).toBeGreaterThan(0);
  });

  it('test_changed_chunk_text_is_a_cache_miss_over_real_pg', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDocWithChunks(pool, ['Ada worked with Babbage.']);
    const cp = countingProvider();
    const deps = makeCacheDeps(pool, cp.provider);
    await extractStage(deps, { doc_id: docId, collection_id: collectionId });
    expect(cp.calls()).toBe(1);

    // Change the chunk text → its content sha changes → a cache MISS → a new LLM call
    // (the cache never over-serves a stale extraction for edited content).
    await pool.query('UPDATE chunks SET text = $1 WHERE document_id = $2', ['Babbage built engines with Lovelace.', docId]);
    const res = await extractStage(deps, { doc_id: docId, collection_id: collectionId });
    expect(res.generated).toBe(1);
    expect(res.reused).toBe(0);
    expect(cp.calls()).toBe(2);
  });

  it('test_extraction_halts_fail_closed_on_token_cap', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDocWithChunks(pool, ['Ada.', 'Babbage.', 'Lovelace.']);
    const cp = countingProvider();
    // Cap 10 = one chunk's cost; the second chunk halts fail-closed before any new call.
    const res = await extractStage(
      { ...makeCacheDeps(pool, cp.provider), tokenCap: 10 },
      { doc_id: docId, collection_id: collectionId },
    );
    expect(res.halted).toBe(true);
    expect(res.generated).toBe(1);
    expect(cp.calls()).toBe(1);
  });
});
