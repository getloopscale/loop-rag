/**
 * ROADMAP.md M19 T2.2 — graph extraction wired into ingest behind a flag.
 * Real Postgres (gated on THEORAG_PG_URI). Proves: flag-on populates the graph
 * tables with chunk-provenanced edges; flag-off leaves them empty; an extractor
 * failure is best-effort and NEVER aborts ingest.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';

import { makeId } from '../../../src/contract/_shared/id.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';
import { createHeuristicExtractor } from '../../../src/domain/extraction/index.js';
import { createGraphStore, GraphStoreError, type GraphStore } from '../../../src/domain/graph-store/index.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';

const ENTITY_RICH = 'Poseidonia is the capital of Atlantis. Atlantis traded with Poseidonia and Triton.';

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
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [
    'default',
    'Default',
  ]);
  const collectionId = makeId('col');
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    collectionId,
    'graph-col',
  ]);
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
    chunker: createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer(), chunkSize: 64, chunkOverlap: 0 }),
    embedder,
    retriever: createVectorRetriever({ pool, embedder }),
    llmProvider: createStubLlmProvider(),
    ...extra,
  };
}

describeIntegration('ingest × graph extraction (M19 T2.2)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('ingest_with_graph_extraction_populates_graph_tables', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const store = createGraphStore(pool);
    const pipeline = createAnswerPipeline(
      makeDeps(pool, { extractor: createHeuristicExtractor(), graphStore: store, graphExtraction: true }),
    );

    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0);

    const { entities, edges } = await store.countByWorkspace('default');
    expect(entities).toBeGreaterThan(0); // Poseidonia / Atlantis / Triton
    expect(edges).toBeGreaterThanOrEqual(1);

    // Every edge's source_chunk_ids must reference a real chunk of this document.
    const chunkIds = (
      await pool.query<{ id: string }>('SELECT id FROM chunks WHERE document_id = $1', [docId])
    ).rows.map((r) => r.id);
    const edgeRows = await pool.query<{ source_chunk_ids: string[] }>(
      'SELECT source_chunk_ids FROM graph_edges WHERE workspace_id = $1',
      ['default'],
    );
    for (const row of edgeRows.rows) {
      for (const cid of row.source_chunk_ids) expect(chunkIds).toContain(cid);
    }
  });

  it('ingest_without_flag_leaves_graph_tables_empty', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const store = createGraphStore(pool);
    // Flag absent → extraction must not run.
    const pipeline = createAnswerPipeline(makeDeps(pool, { extractor: createHeuristicExtractor(), graphStore: store }));

    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0);
    expect((await store.countByWorkspace('default')).entities).toBe(0);
  });

  it('extraction_failure_does_not_abort_ingest', async () => {
    const pool = await getPool();
    const { docId, collectionId } = await seedDoc(pool);
    const throwingStore: GraphStore = {
      upsertEntities: () => Promise.reject(new GraphStoreError('boom')),
      upsertEdges: () => Promise.resolve(0),
      countByWorkspace: () => Promise.resolve({ entities: 0, edges: 0 }),
      getCachedExtraction: () => Promise.resolve(null),
      putCachedExtraction: () => Promise.resolve(),
    };
    const pipeline = createAnswerPipeline(
      makeDeps(pool, { extractor: createHeuristicExtractor(), graphStore: throwingStore, graphExtraction: true }),
    );

    // Chunks must still be committed — extraction is best-effort, never a data-loss path.
    const res = await pipeline.ingest({ source: ENTITY_RICH, doc_id: docId, collection_id: collectionId });
    expect(res.chunk_count).toBeGreaterThan(0);
    const chunks = await pool.query('SELECT id FROM chunks WHERE document_id = $1', [docId]);
    expect(chunks.rows.length).toBeGreaterThan(0);
  });
});
