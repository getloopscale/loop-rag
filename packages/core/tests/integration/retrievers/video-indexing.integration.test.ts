/**
 * ROADMAP-v2 M2 (T3.1) — real-Postgres end-to-end proof for video indexing.
 * Drives the actual pipeline (video loader → chunker → stub embedder → store →
 * retrieve) with a FAKE frame sampler + STUB transcribe + STUB OCR (deterministic,
 * no ffmpeg / no Whisper) against a real pgvector container, and asserts:
 *
 *  1. A video ingested via the video loader (`audio_video`) lands
 *     `chunks.content_type='video'` (raw SELECT); a co-ingested text doc stays `'text'`.
 *  2. BOTH tracks contributed — the stored text contains the audio-transcript marker
 *     AND the visual-OCR marker.
 *  3. Modality-filtered retrieval (`filter={content_type:{$eq:'video'}}`) returns the
 *     video chunks and excludes the text document.
 *
 *  4. (#81) Per-chunk `mediaTrack` is now PERSISTED per stored chunk: the track-aware
 *     chunker never merges across tracks, so `chunks.media_track` is `audio` on the
 *     transcript chunk and `visual` on the frame-OCR chunk (NULL for non-video docs), and
 *     `filter={media_track:{$eq:'visual'}}` returns only the frame-derived chunks.
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createTiktokenTokenizer, createRecursiveCharacterChunker } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { createVideoLoader } from '@usetheo/rag/loaders';

import { makeId } from '../../../src/contract/_shared/id.js';
import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';
import type { Pool } from 'pg';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

const AUDIO_MARK = 'AUDIOTRACK Poseidon division quarterly earnings';
const VISUAL_MARK = 'VISUALTRACK slide revenue chart';
const TEXT_FACT = 'A written memo about warehouse logistics.';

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

describeIntegration('video indexing e2e (ROADMAP-v2 M2 T3.1)', () => {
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

  async function ingestVideo(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    // Fake sampler (2 frames) + stub transcribe + stub OCR — deterministic, no ffmpeg/Whisper.
    const video = createVideoLoader({
      mode: 'audio_video',
      transcribe: () => Promise.resolve({ text: AUDIO_MARK }),
      sample: () => Promise.resolve([Buffer.from('f0'), Buffer.from('f1')]),
      recognize: () => Promise.resolve(VISUAL_MARK),
    });
    const pipeline = await pipelineWith(video as unknown as Loader<unknown>);
    await pipeline.ingest({ source: Buffer.from('fake-mp4-bytes'), doc_id: docId, collection_id: collectionId });
    return docId;
  }

  async function ingestText(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    await pipeline.ingest({ source: TEXT_FACT, doc_id: docId, collection_id: collectionId });
    return docId;
  }

  it('video ingest → chunks.content_type=video; both tracks contribute; text stays text', async () => {
    const pool = await getPool();
    const videoDoc = await ingestVideo();
    const textDoc = await ingestText();

    const v = await pool.query<{ content_type: string; text: string }>(
      `SELECT content_type, text FROM chunks WHERE document_id = $1`,
      [videoDoc],
    );
    expect(v.rows.length).toBeGreaterThan(0);
    for (const r of v.rows) expect(r.content_type).toBe('video');
    const allText = v.rows.map((r) => r.text).join(' ');
    expect(allText).toContain('Poseidon'); // audio track contributed
    expect(allText).toContain('revenue chart'); // visual track contributed

    const t = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [textDoc],
    );
    expect(t.rows.length).toBeGreaterThan(0);
    for (const r of t.rows) expect(r.content_type).toBe('text');
  });

  it('modality filter content_type=video returns only the video chunks', async () => {
    await ingestVideo();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Poseidon revenue', {
      collection: collectionId,
      top_k: 10,
      filter: { content_type: { $eq: 'video' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.content_type).toBe('video');
  });

  // #81 — the track-aware chunker persists the audio-vs-visual origin per stored chunk.
  it('#81 video ingest persists chunks.media_track per track (audio vs visual, never merged); text is NULL', async () => {
    const pool = await getPool();
    const videoDoc = await ingestVideo();
    const textDoc = await ingestText();

    const v = await pool.query<{ media_track: string | null; content_type: string; text: string }>(
      `SELECT media_track, content_type, text FROM chunks WHERE document_id = $1 ORDER BY index`,
      [videoDoc],
    );
    expect(v.rows.length).toBeGreaterThan(0);
    // Every video chunk carries exactly one track — no null/blended row.
    for (const r of v.rows) expect(['audio', 'visual']).toContain(r.media_track);
    const audioRows = v.rows.filter((r) => r.media_track === 'audio');
    const visualRows = v.rows.filter((r) => r.media_track === 'visual');
    expect(audioRows.length).toBeGreaterThanOrEqual(1);
    expect(visualRows.length).toBeGreaterThanOrEqual(1);
    // The transcript text rides the 'audio' chunk; the frame-OCR text the 'visual' chunk.
    expect(audioRows.map((r) => r.text).join(' ')).toContain('Poseidon');
    expect(visualRows.map((r) => r.text).join(' ')).toContain('revenue chart');
    // Never fused into one row.
    for (const r of audioRows) expect(r.text).not.toContain('revenue chart');
    for (const r of visualRows) expect(r.text).not.toContain('Poseidon');

    // A non-video (text) doc has NULL media_track.
    const t = await pool.query<{ media_track: string | null }>(
      `SELECT media_track FROM chunks WHERE document_id = $1`,
      [textDoc],
    );
    expect(t.rows.length).toBeGreaterThan(0);
    for (const r of t.rows) expect(r.media_track).toBeNull();
  });

  it('#81 media_track filter ($eq visual) returns only the frame-derived chunks (excludes audio + text)', async () => {
    await ingestVideo();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Poseidon revenue chart', {
      collection: collectionId,
      top_k: 10,
      filter: { media_track: { $eq: 'visual' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) {
      expect(h.media_track).toBe('visual');
      expect(h.content_type).toBe('video');
    }
  });
});
