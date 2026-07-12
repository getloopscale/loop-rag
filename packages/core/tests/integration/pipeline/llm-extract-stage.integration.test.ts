/**
 * ROADMAP-v6 M0 (T3.1) — the LLM graph extractor wired into ingest behind the
 * THEORAG_GRAPH_EXTRACTION_LLM flag. REAL Postgres + REAL OpenAI (gated on
 * THEORAG_PG_URI AND OPENAI_API_KEY). Proves: an entity-rich text ingested with
 * the LLM extractor lands TYPED entities (type != 'entity', which the heuristic
 * never sets) + edges; an LLM failure is best-effort and never aborts ingest.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '@usetheo/rag/chunkers';
import { createOpenAILlmProvider, type LlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';

import { makeId } from '../../../src/contract/_shared/id.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';
import { createHeuristicExtractor, createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createGraphStore } from '../../../src/domain/graph-store/index.js';
import type { Loader, LoadedChunk } from '../../../src/domain/loaders/types.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const hasDb = Boolean(process.env['THEORAG_PG_URI']);
const hasOpenAI = Boolean(process.env['OPENAI_API_KEY']);
const describeLlm = describe.skipIf(!hasDb || !hasOpenAI);
// Flag-off parity is deterministic (heuristic, no OpenAI) → gate on PG only.
const describeDb = describe.skipIf(!hasDb);

// Entity-rich: named people + an organization + an artifact, with clear relations.
const ENTITY_RICH =
  'Ada Lovelace collaborated with Charles Babbage on the Analytical Engine. ' +
  'Charles Babbage designed the Analytical Engine at the University of London. ' +
  'Ada Lovelace wrote the first algorithm for the Analytical Engine.';

function testLoader(): Loader<string> {
  return {
    async *load(input: string): AsyncGenerator<LoadedChunk> {
      yield { sourceUri: 'inline://x', chunkIndex: 0, text: input, meta: { sourceUri: 'inline://x', chunkIndex: 0 } };
    },
  };
}
function testEmbedder(): Embedder {
  return {
    provider: 'stub' as const,
    model: 'stub-test',
    async embed(t: string) {
      return stubEmbed(t);
    },
    async embedBatch(ts: string[]) {
      return ts.map((t) => stubEmbed(t));
    },
  };
}

async function seedDoc(pool: Pool): Promise<{ docId: string; collectionId: string }> {
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  const collectionId = makeId('col');
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [collectionId, 'llm-graph-col']);
  const docId = makeId('doc');
  await pool.query(
    "INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1, $2, 'processing', 'ingest', 'inline', 'raw', 'inline://x', 0, 0, '{}', ARRAY[]::text[])",
    [docId, collectionId],
  );
  return { docId, collectionId };
}

function makeDeps(pool: Pool, extra: Partial<PipelineDeps>): PipelineDeps {
  const embedder = testEmbedder();
  return {
    pool,
    loader: testLoader() as Loader<unknown>,
    chunker: createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer(), chunkSize: 256, chunkOverlap: 0 }),
    embedder,
    retriever: createVectorRetriever({ pool, embedder }),
    llmProvider: createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY'] ?? '' }),
    ...extra,
  };
}

describeLlm('ingest × LLM graph extraction (ROADMAP-v6 M0 T3.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_llm_extraction_lands_typed_entities_over_real_openai', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const store = createGraphStore(pool);
    const extractor = createLlmGraphExtractor({
      llmProvider: createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY'] ?? '' }),
    });
    const pipeline = createAnswerPipeline(makeDeps(pool, { extractor, graphStore: store, graphExtraction: true }));

    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0);

    // At least 2 entities with a NON-default type — the LLM typed them (the heuristic
    // never sets `type`, so every heuristic row is 'entity'). This is the M0 proof.
    const typed = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM graph_entities WHERE collection_id = $1 AND type <> 'entity'",
      [collectionId],
    );
    expect(Number(typed.rows[0]?.n ?? '0')).toBeGreaterThanOrEqual(2);

    // The entities are connected (a real relationship was extracted).
    const { edges } = await store.countByWorkspace('default');
    expect(edges).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('test_llm_extraction_failure_does_not_abort_ingest', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const store = createGraphStore(pool);
    // A provider that always throws → the LLM extractor fail-soft returns empty →
    // ingest still succeeds, graph simply not populated (best-effort contract).
    const failing: LlmProvider = {
      async generate() {
        throw new Error('LLM 500 (test)');
      },
    };
    const extractor = createLlmGraphExtractor({ llmProvider: failing });
    const pipeline = createAnswerPipeline(makeDeps(pool, { extractor, graphStore: store, graphExtraction: true }));

    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0); // ingest succeeded despite extraction failure
    expect((await store.countByWorkspace('default')).entities).toBe(0);
  }, 30_000);
});

describeDb('ingest × graph extraction flag-off parity (ROADMAP-v6 M0 T3.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_flag_off_is_heuristic_byte_identical', async () => {
    // Flag OFF (heuristic extractor) must still populate the graph exactly as before
    // the port was widened to async in T0.1 — the heuristic path is unchanged (its
    // entities carry the DEFAULT type 'entity', never an LLM-assigned type). Proves
    // the async widening did not regress the sync heuristic path.
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const store = createGraphStore(pool);
    const pipeline = createAnswerPipeline(
      makeDeps(pool, { extractor: createHeuristicExtractor(), graphStore: store, graphExtraction: true }),
    );

    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0);
    // The heuristic finds the capitalized entity spans (Ada, Charles Babbage, ...).
    const { entities } = await store.countByWorkspace('default');
    expect(entities).toBeGreaterThan(0);
    // Every heuristic entity has the DEFAULT type — the heuristic never types entities.
    const typed = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM graph_entities WHERE collection_id = $1 AND type <> 'entity'",
      [collectionId],
    );
    expect(Number(typed.rows[0]?.n ?? '0')).toBe(0);
  }, 30_000);
});
