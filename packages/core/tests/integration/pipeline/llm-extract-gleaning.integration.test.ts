/**
 * ROADMAP-v6 M2 (T2.1) — gleaning enriches the graph + persists relationship
 * descriptions. REAL Postgres + REAL OpenAI (gated on LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).
 * Proves: a gleaning run (maxGleanings=1) lands >= the entity count of a single-pass
 * (maxGleanings=0) run on the same fixture, and at least one edge carries a description.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { createOpenAILlmProvider } from 'looprag/llm-providers';

import { makeId } from '../../../src/contract/_shared/id.js';
import { createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import { extractStage } from '../../../src/domain/pipeline/stages/extract-stage.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';

const hasDb = Boolean(process.env['LOOPKNOWLEDGE_PG_URI']);
const hasOpenAI = Boolean(process.env['OPENAI_API_KEY']);
const describeLlm = describe.skipIf(!hasDb || !hasOpenAI);

const CORPUS =
  'Ada Lovelace collaborated with Charles Babbage on the Analytical Engine at the University of London. ' +
  'Charles Babbage founded the Analytical Society. Ada Lovelace wrote the first algorithm.';

async function seedChunk(pool: Pool, text: string): Promise<{ docId: string; collectionId: string }> {
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  const collectionId = makeId('col');
  // collections.name is globally unique — derive a unique name per seed so the base
  // and gleaned scopes in the same test do not collide.
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2)', [collectionId, `glean-col-${collectionId}`]);
  const docId = makeId('doc');
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1, $2, 'processing', 'ingest', 'inline', 'raw', 'inline://x', 0, 0, '{}', ARRAY[]::text[])",
    [docId, collectionId],
  );
  await pool.query('INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text) VALUES ($1, $2, $3, $4, 0, $5)', [
    makeId('chk'),
    docId,
    'default',
    collectionId,
    text,
  ]);
  return { docId, collectionId };
}

function llmDeps(pool: Pool, maxGleanings: number) {
  return {
    extractor: createLlmGraphExtractor({
      llmProvider: createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY'] ?? '' }),
      maxGleanings,
    }),
    graphStore: createGraphStore(pool),
    pool,
  };
}

describeLlm('ingest × gleaning quality (ROADMAP-v6 M2 T2.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_gleaning_density_non_decreasing_and_persists_description', async () => {
    const pool = await getPool();

    // Single-pass baseline.
    const base = await seedChunk(pool, CORPUS);
    await extractStage(llmDeps(pool, 0), { doc_id: base.docId, collection_id: base.collectionId });
    const single = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_entities WHERE collection_id = $1', [base.collectionId]);
    const singleEntities = Number(single.rows[0]?.n ?? '0');

    // Gleaning run on a fresh scope.
    const gleaned = await seedChunk(pool, CORPUS);
    await extractStage(llmDeps(pool, 1), { doc_id: gleaned.docId, collection_id: gleaned.collectionId });
    const glean = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM graph_entities WHERE collection_id = $1', [gleaned.collectionId]);
    const gleanEntities = Number(glean.rows[0]?.n ?? '0');

    // Density is non-decreasing (gleaning never loses entities; usually finds more).
    // NOTE: this compares two distinct collection scopes (base vs gleaned) rather than
    // same-fixture determinism — at temperature 0 across separate requests the initial
    // pass is stable enough that the entity-rich fixture reliably satisfies >=; the >=2
    // floor below is the hard guarantee.
    expect(gleanEntities).toBeGreaterThanOrEqual(singleEntities);
    expect(gleanEntities).toBeGreaterThanOrEqual(2);

    // At least one edge carries a persisted LLM relationship description.
    const described = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM graph_edges WHERE collection_id = $1 AND description <> ''",
      [gleaned.collectionId],
    );
    expect(Number(described.rows[0]?.n ?? '0')).toBeGreaterThanOrEqual(1);
  }, 90_000);
});
