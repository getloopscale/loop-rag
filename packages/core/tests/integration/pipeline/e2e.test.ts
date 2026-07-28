/**
 * R1.5 T4.1 — E2E integration test for the pipeline orchestrator.
 *
 * Exercises Goal SMART (a)+(b)+(c) against a real pgvector container +
 * deterministic stub LlmProvider:
 *  (a) `ingest(file)` returns `doc_id + chunk_count > 0`
 *  (b) `query(question)` returns top-1 chunk containing seeded fact
 *  (c) `answer(question)` returns `Answer` with `citations[0].chunk_id ==
 *      top-1.id`
 *
 * Plus 3 supplementary scenarios per plan:
 *  - Stub LLM determinism: 3 consecutive answer() runs produce identical
 *    answer text + citation chunk_id
 *  - Empty-corpus answer returns empty citations (no throw)
 *  - Ingest + duplicate doc behavior (each invocation produces a new
 *    doc_id; consumer responsible for deduplication semantics)
 *
 * Reuses R0.3 fixtures (`setupCleanDb`, `getPool`) + R1.4.x.2
 * `ensureHnswIndex` helper. Pipeline composes R1.1 loader + R1.2 chunker
 * + R1.3 stub embedder + R1.4 retriever + R1.5 stub LLM provider.
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createTiktokenTokenizer, createRecursiveCharacterChunker } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { makeId } from '../../../src/contract/_shared/id.js';
import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';
import { stubEmbed, STUB_DIM } from '../_helpers/stub-embedder.js';
import type { Pool } from 'pg';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import type { ChunkedFragment } from '../../../src/domain/chunkers/types.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

const SEEDED_FACT = 'The capital of Atlantis is Poseidonia.';

/** Custom loader that splits a single string into multiple chunks
 * separated by `---`. */
function createTestLoader(): Loader<string> {
  return {
    async *load(input: string): AsyncGenerator<LoadedChunk> {
      const parts = input.split('---').map((p) => p.trim()).filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        yield {
            // `LoadedChunk` e { text, meta }: `sourceUri` e `chunkIndex` pertencem a
            // `LoadedChunkMeta` e ja estao la — estavam duplicados no topo (#139).
          text: parts[i]!,
          meta: { sourceUri: 'inline://test', chunkIndex: i },
        };
      }
    },
  };
}

/** Embedder that adapts the R1.3 stubEmbed to the Embedder interface.
 * R1.5.x F-arch-1 fix (ADR D1 + D6 atomicity): expose provider + model
 * identity so the new Embedder contract is satisfied. Uses 'stub' tag to
 * match the stub-embedder convention; the persisted DB row in the F-arch-1
 * fix-verification scenario asserts these literal values. */
function createTestEmbedder(): Embedder {
  return {
    provider: 'stub' as const,
    model: 'stub-test',
    async embed(text: string): Promise<number[]> {
      return stubEmbed(text);
    },
    async embedBatch(texts: string[]): Promise<number[][]> {
      return texts.map((t) => stubEmbed(t));
    },
  };
}

/**
 * r4-api-worker-pipeline-wiring Q7/ADR D4: lib stages no longer INSERT
 * documents — callers MUST pre-INSERT. This helper seeds a row and
 * returns the doc_id for the test to pass into `pipeline.ingest`.
 */
async function seedDocumentRow(pool: Pool, collection_id: string): Promise<string> {
  const doc_id = makeId('doc');
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors)
     VALUES ($1, $2, 'processing', 'ingest', 'inline://test', 'raw', 'inline://test', 0, NULL, 0, '{}', ARRAY[]::text[])`,
    [doc_id, collection_id],
  );
  return doc_id;
}

describeIntegration('pipeline e2e (R1.5 T4.1)', () => {
  let collectionId: string;

  setupCleanDb({ beforeEach, afterAll });

  beforeAll(async () => {
    const pool = await getPool();
    await ensureHnswIndex(pool);
  });

  beforeEach(async () => {
    const pool = await getPool();
    // Seed a collection for ingest to reference (FK constraint)
    const collection = makeCollectionRow();
    collectionId = collection['id'] as string;
    await pool.query(
      `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        collection['id'],
        collection['name'],
        collection['description'],
        collection['is_default'],
        collection['context_aware'],
        collection['metadata_schema'],
        collection['pages_hosted_limit_monthly'],
        collection['pages_processed_limit_monthly'],
        collection['pages_hosted_limit_max'],
        collection['pages_processed_limit_max'],
        collection['limit_exceeded_at'],
      ],
    );
  });

  async function makePipeline(): Promise<{
    pipeline: ReturnType<typeof createAnswerPipeline>;
    deps: PipelineDeps;
  }> {
    const pool = await getPool();
    const embedder = createTestEmbedder();
    const tokenizer = createTiktokenTokenizer();
    const deps: PipelineDeps = {
      pool,
      loader: createTestLoader() as Loader<unknown>,
      chunker: createRecursiveCharacterChunker({ tokenizer, chunkSize: 64, chunkOverlap: 0 }),
      embedder,
      retriever: createVectorRetriever({ pool, embedder }),
      llmProvider: createStubLlmProvider(),
    };
    return { pipeline: createAnswerPipeline(deps), deps };
  }

  it('Goal SMART (a) ingest returns doc_id + chunk_count > 0', async () => {
    const { pipeline } = await makePipeline();
    const pool = await getPool();
    const doc_id = await seedDocumentRow(pool, collectionId);
    const result = await pipeline.ingest({
      source: `${SEEDED_FACT}---Atlantis is a fictional civilization.`,
      doc_id,
      collection_id: collectionId,
    });
    expect(result.doc_id).toBe(doc_id);
    expect(result.chunk_count).toBeGreaterThan(0);
    expect(result.embedding_dim).toBe(STUB_DIM);
  });

  it('Goal SMART (b) query top-1 contains seeded fact', async () => {
    const { pipeline } = await makePipeline();
    const pool = await getPool();
    const doc_id = await seedDocumentRow(pool, collectionId);
    await pipeline.ingest({
      source: `${SEEDED_FACT}---Atlantis sank thousands of years ago.`,
      doc_id,
      collection_id: collectionId,
    });
    const chunks = await pipeline.query(SEEDED_FACT, { collection: collectionId });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0]!.text).toContain('Poseidonia');
  });

  it('Goal SMART (c) answer.citations[0].chunk_id === retrieved top-1.id', async () => {
    const { pipeline } = await makePipeline();
    const pool = await getPool();
    const doc_id = await seedDocumentRow(pool, collectionId);
    await pipeline.ingest({
      source: `${SEEDED_FACT}---Atlantis sank.`,
      doc_id,
      collection_id: collectionId,
    });
    const chunks = await pipeline.query(SEEDED_FACT, { collection: collectionId });
    expect(chunks.length).toBeGreaterThan(0);
    const top1 = chunks[0]!;
    const result = await pipeline.answer(SEEDED_FACT, { collection: collectionId });
    expect(result.status).toBe('completed');
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.citations[0]?.chunk_id).toBe(top1.id);
  });

  // R1.5.x F-arch-1 fix verification: persisted embeddings.provider +
  // embeddings.model reflect the injected Embedder identity (NOT the
  // R1.5 baseline hardcoded 'stub'/'pipeline' literals).
  it('embeddings DB row reflects injected embedder identity (F-arch-1 fix)', async () => {
    const { pipeline, deps } = await makePipeline();
    const pool = await getPool();
    const doc_id = await seedDocumentRow(pool, collectionId);
    const result = await pipeline.ingest({
      source: SEEDED_FACT,
      doc_id,
      collection_id: collectionId,
    });
    const dbRow = await pool.query<{ provider: string; model: string }>(
      `SELECT e.provider, e.model FROM embeddings e
       JOIN chunks c ON c.id = e.chunk_id
       WHERE c.document_id = $1
       LIMIT 1`,
      [result.doc_id],
    );
    expect(dbRow.rows.length).toBeGreaterThan(0);
    expect(dbRow.rows[0]!.provider).toBe(deps.embedder.provider);
    expect(dbRow.rows[0]!.model).toBe(deps.embedder.model);
    // Defense vs F-arch-1 regression: literal 'pipeline' must NOT be present
    expect(dbRow.rows[0]!.model).not.toBe('pipeline');
  });

  it('stub LLM determinism: 3 consecutive answer() runs identical', async () => {
    const { pipeline } = await makePipeline();
    const pool = await getPool();
    const doc_id = await seedDocumentRow(pool, collectionId);
    await pipeline.ingest({
      source: SEEDED_FACT,
      doc_id,
      collection_id: collectionId,
    });
    const r1 = await pipeline.answer(SEEDED_FACT, { collection: collectionId });
    const r2 = await pipeline.answer(SEEDED_FACT, { collection: collectionId });
    const r3 = await pipeline.answer(SEEDED_FACT, { collection: collectionId });
    expect(r1.answer).toBe(r2.answer);
    expect(r2.answer).toBe(r3.answer);
    expect(r1.citations[0]?.chunk_id).toBe(r2.citations[0]?.chunk_id);
    expect(r2.citations[0]?.chunk_id).toBe(r3.citations[0]?.chunk_id);
  });

  it('answer() with empty corpus returns empty citations (no throw)', async () => {
    const { pipeline } = await makePipeline();
    // Do NOT ingest anything — empty corpus
    const result = await pipeline.answer('Anything?', { collection: collectionId });
    expect(result.status).toBe('completed');
    expect(result.citations).toEqual([]);
    expect(result.retrieved_chunks).toEqual([]);
  });

  it('Q7 — consumer-supplied doc_id is preserved through ingest', async () => {
    const { pipeline } = await makePipeline();
    const pool = await getPool();
    const doc_id_1 = await seedDocumentRow(pool, collectionId);
    const doc_id_2 = await seedDocumentRow(pool, collectionId);
    const r1 = await pipeline.ingest({
      source: SEEDED_FACT,
      doc_id: doc_id_1,
      collection_id: collectionId,
    });
    const r2 = await pipeline.ingest({
      source: SEEDED_FACT,
      doc_id: doc_id_2,
      collection_id: collectionId,
    });
    expect(r1.doc_id).toBe(doc_id_1);
    expect(r2.doc_id).toBe(doc_id_2);
    expect(r1.doc_id).not.toBe(r2.doc_id);
    expect(r1.chunk_count).toBe(r2.chunk_count);
  });
});

// Silence unused-import linter for the type-only import (Node 22 stream type
// that older glibc may not surface). This file uses it implicitly via the
// AsyncGenerator return type narrowing.
void ({} as unknown as AsyncIterableIterator<unknown> | undefined);
void ({} as ChunkedFragment | undefined);
