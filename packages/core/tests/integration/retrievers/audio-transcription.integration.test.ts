/**
 * ROADMAP-v2 M1 (T3.1) — real-Postgres end-to-end proof for audio transcription.
 * Drives the actual pipeline (audio loader → chunker → stub embedder → store →
 * retrieve) with a STUB transcription provider (deterministic; no real Whisper API)
 * against a real pgvector container, and asserts:
 *
 *  1. An audio file ingested via the audio loader lands `chunks.content_type='audio'`
 *     (raw SELECT); a co-ingested text document stays `'text'`.
 *  2. Modality-filtered retrieval (`filter={content_type:{$eq:'audio'}}`) returns
 *     only the transcript chunks and excludes the text document.
 *  3. Answer-quality (`pipeline.answer`) works over the audio-sourced chunks — a
 *     completed answer cites an audio chunk (no failure on audio-origin content).
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createTiktokenTokenizer, createRecursiveCharacterChunker } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { createAudioLoader } from '@usetheo/rag/loaders';

import { makeId } from '../../../src/contract/_shared/id.js';
import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';
import type { Pool } from 'pg';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

const TRANSCRIPT = 'The quarterly earnings call reported record revenue for the Poseidon division.';
const TEXT_FACT = 'A written memo about shipping logistics and warehouse throughput.';

function testEmbedder(): Embedder {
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

function textLoader(): Loader<string> {
  return {
    async *load(input: string): AsyncGenerator<LoadedChunk> {
      yield { text: input, meta: { sourceUri: 'inline://text', chunkIndex: 0 } };
    },
  };
}

async function seedDocumentRow(pool: Pool, collectionId: string): Promise<string> {
  const doc_id = makeId('doc');
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors)
     VALUES ($1, $2, 'processing', 'ingest', 'inline://test', 'raw', 'inline://test', 0, NULL, 0, '{}', ARRAY[]::text[])`,
    [doc_id, collectionId],
  );
  return doc_id;
}

describeIntegration('audio transcription e2e (ROADMAP-v2 M1 T3.1)', () => {
  let collectionId: string;

  setupCleanDb({ beforeEach, afterAll });

  beforeAll(async () => {
    const pool = await getPool();
    await ensureHnswIndex(pool);
  });

  beforeEach(async () => {
    const pool = await getPool();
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

  async function pipelineWith(loader: Loader<unknown>): Promise<ReturnType<typeof createAnswerPipeline>> {
    const pool = await getPool();
    const embedder = testEmbedder();
    const tokenizer = createTiktokenTokenizer();
    const deps: PipelineDeps = {
      pool,
      loader,
      chunker: createRecursiveCharacterChunker({ tokenizer, chunkSize: 64, chunkOverlap: 0 }),
      embedder,
      retriever: createVectorRetriever({ pool, embedder }),
      llmProvider: createStubLlmProvider(),
    };
    return createAnswerPipeline(deps);
  }

  async function ingestAudio(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    // Audio loader with a STUB transcribe seam — deterministic, no real Whisper.
    const audio = createAudioLoader({ transcribe: () => Promise.resolve({ text: TRANSCRIPT }) });
    const pipeline = await pipelineWith(audio as unknown as Loader<unknown>);
    await pipeline.ingest({ source: Buffer.from('fake-mp3-bytes'), doc_id: docId, collection_id: collectionId });
    return docId;
  }

  async function ingestText(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    await pipeline.ingest({ source: TEXT_FACT, doc_id: docId, collection_id: collectionId });
    return docId;
  }

  it('audio ingest → chunks.content_type=audio; text stays text (raw SELECT)', async () => {
    const pool = await getPool();
    const audioDoc = await ingestAudio();
    const textDoc = await ingestText();

    const a = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [audioDoc],
    );
    expect(a.rows.length).toBeGreaterThan(0);
    for (const r of a.rows) expect(r.content_type).toBe('audio');

    const t = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [textDoc],
    );
    expect(t.rows.length).toBeGreaterThan(0);
    for (const r of t.rows) expect(r.content_type).toBe('text');
  });

  it('modality filter content_type=audio returns only transcript chunks', async () => {
    await ingestAudio();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Poseidon division revenue', {
      collection: collectionId,
      top_k: 10,
      filter: { content_type: { $eq: 'audio' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.content_type).toBe('audio');
  });

  it('answer-quality works over audio-sourced chunks (completed answer cites an audio chunk)', async () => {
    await ingestAudio();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const result = await pipeline.answer('Poseidon division revenue', { collection: collectionId });
    expect(result.status).toBe('completed');
    expect((result.retrieved_chunks ?? []).length).toBeGreaterThan(0);
    expect((result.retrieved_chunks ?? [])[0]?.content_type).toBe('audio');
  });
});
