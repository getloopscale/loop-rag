/**
 * ROADMAP-v2 M0 (T3.1) — end-to-end real-Postgres proof for the multimodal
 * content-type foundation. Drives the ACTUAL pipeline (OCR loader → chunker →
 * stub embedder → store → retrieve) against a real pgvector container and asserts:
 *
 *  1. An image ingested via the OCR loader lands with `chunks.content_type = 'image'`
 *     (raw SELECT); a co-ingested text document stays `'text'`.
 *  2. Modality-filtered retrieval (`filter={content_type:{$eq:'image'}}`) returns
 *     only the image chunks and excludes the text document.
 *  3. `{content_type:{$in:['image','text']}}` returns both modalities.
 *  4. The COLUMN is the authority (ADR D3): a row whose metadata says `image`
 *     but whose column is `text` resolves to `text`.
 *
 * Determinism: the OCR `recognize` seam is stubbed (no real tesseract); the
 * embedder is the SHA-256 stub. No real external I/O beyond Postgres.
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createTiktokenTokenizer, createRecursiveCharacterChunker } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever, createKeywordRetriever } from '@usetheo/rag/retrievers';
import { RetrieveParamsSchema } from '../../../src/contract/retrieval/retrieve-params.js';

import { makeId } from '../../../src/contract/_shared/id.js';
import { createOcrLoader } from '../../../src/domain/loaders/ocr-loader.js';
import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';
import type { Pool } from 'pg';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

const IMAGE_FACT = 'The scanned invoice shows Atlantis capital Poseidonia total 42.';
const TEXT_FACT = 'A plain text note about Byzantine trade routes and silk.';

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

/** A text loader that yields one plain-text chunk (content_type unset ⇒ text). */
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

describeIntegration('content-type foundation e2e (ROADMAP-v2 M0 T3.1)', () => {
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

  /** Build a pipeline bound to the live pool (retriever shares the pool+embedder). */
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

  async function ingestImage(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const ocr = createOcrLoader({ recognize: () => Promise.resolve(IMAGE_FACT) });
    const pipeline = await pipelineWith(ocr as unknown as Loader<unknown>);
    await pipeline.ingest({
      source: Buffer.from('fake-png-bytes'),
      doc_id: docId,
      collection_id: collectionId,
    });
    return docId;
  }

  async function ingestText(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    await pipeline.ingest({
      source: TEXT_FACT,
      doc_id: docId,
      collection_id: collectionId,
    });
    return docId;
  }

  it('image ingest → chunks.content_type=image; text ingest → text (raw SELECT)', async () => {
    const pool = await getPool();
    const imageDoc = await ingestImage();
    const textDoc = await ingestText();

    const img = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [imageDoc],
    );
    expect(img.rows.length).toBeGreaterThan(0);
    for (const row of img.rows) expect(row.content_type).toBe('image');

    const txt = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [textDoc],
    );
    expect(txt.rows.length).toBeGreaterThan(0);
    for (const row of txt.rows) expect(row.content_type).toBe('text');
  });

  it('modality filter content_type=image returns only image chunks', async () => {
    await ingestImage();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Atlantis Poseidonia', {
      collection: collectionId,
      top_k: 10,
      filter: { content_type: { $eq: 'image' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.content_type).toBe('image');
  });

  it('content_type $in [image,text] returns both modalities', async () => {
    await ingestImage();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Atlantis Byzantine', {
      collection: collectionId,
      top_k: 20,
      filter: { content_type: { $in: ['image', 'text'] } },
    });
    const types = new Set(hits.map((h) => h.content_type));
    expect(types.has('image')).toBe(true);
    expect(types.has('text')).toBe(true);
  });

  it('$not {content_type:image} excludes image chunks (review-fix: no over-retrieval)', async () => {
    await ingestImage();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Atlantis Byzantine', {
      collection: collectionId,
      top_k: 20,
      filter: { $not: { content_type: 'image' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.content_type).not.toBe('image'); // images excluded
  });

  it('keyword retriever reads content_type from the column (both retrievers, T2.1)', async () => {
    const pool = await getPool();
    await ingestImage();
    const kw = createKeywordRetriever({ pool });
    const out = await kw.retrieve(
      RetrieveParamsSchema.parse({
        query: 'Atlantis Poseidonia',
        top_k: 10,
        collection: collectionId,
        filter: { content_type: { $eq: 'image' } },
      }),
    );
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) expect(c.content_type).toBe('image');
  });

  it('the column is authority: metadata says image but column says text ⇒ text (ADR D3)', async () => {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const chunkId = makeId('chk');
    // Directly seed a chunk whose METADATA claims image but whose COLUMN is text.
    await pool.query(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, content_type)
       VALUES ($1, $2, 'default', $3, 0, $4, $5::jsonb, 'text')`,
      [chunkId, docId, collectionId, IMAGE_FACT, JSON.stringify({ content_type: 'image' })],
    );
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ($1, $2, 'stub', 'stub-test', $3, $4::vector)`,
      [makeId('emb'), chunkId, stubEmbed(IMAGE_FACT).length, `[${stubEmbed(IMAGE_FACT).join(',')}]`],
    );
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Atlantis Poseidonia', {
      collection: collectionId,
      top_k: 5,
    });
    const seeded = hits.find((h) => h.id === chunkId);
    expect(seeded).toBeDefined();
    // column ('text') wins over the metadata ('image')
    expect(seeded!.content_type).toBe('text');
  });
});
