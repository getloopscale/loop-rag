/**
 * ROADMAP-v2 M4 (T4.1) — real-Postgres end-to-end proof for fast vs hi_res tiers.
 * Ingests the SAME fixture Office document twice through the real pipeline against
 * a real pgvector container:
 *   - `fast`   → the textOnly office loader (skip OCR, fold tables to text)
 *   - `hi_res` → the full M3 office loader (tables + images)
 * and asserts the measurable delta:
 *   1. the `fast` doc has ONLY `content_type='text'` chunks (no table/image);
 *   2. the `hi_res` doc has `content_type` in {'table','image'} (the heavy extraction);
 *   3. the `hi_res` doc has MORE chunks than the `fast` doc (the tier tradeoff).
 */

import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createTiktokenTokenizer, createRecursiveCharacterChunker } from '@usetheo/rag/chunkers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline, type PipelineDeps } from '@usetheo/rag/pipeline';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { createOfficeLoader } from '@usetheo/rag/loaders';

import { makeId } from '../../../src/contract/_shared/id.js';
import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';
import { stubEmbed } from '../_helpers/stub-embedder.js';
import type { Pool } from 'pg';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

// A fixture office AST: intro text + a 2×2 table + an embedded image attachment.
const fixtureAst = () => ({
  content: [
    { type: 'paragraph', text: 'introduction prose about the quarter' },
    {
      type: 'table',
      children: [
        { type: 'row', children: [{ type: 'cell', text: 'Division' }, { type: 'cell', text: 'Revenue' }] },
        { type: 'row', children: [{ type: 'cell', text: 'Poseidon' }, { type: 'cell', text: '42' }] },
      ],
    },
  ],
  attachments: [{ type: 'image', mimeType: 'image/png', data: Buffer.from('png').toString('base64'), name: 'chart.png' }],
});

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

async function seedDocumentRow(pool: Pool, collectionId: string): Promise<string> {
  const doc_id = makeId('doc');
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors)
     VALUES ($1, $2, 'processing', 'ingest', 'inline://test', 'raw', 'inline://test', 0, NULL, 0, '{}', ARRAY[]::text[])`,
    [doc_id, collectionId],
  );
  return doc_id;
}

describeIntegration('ingest tiers e2e — fast vs hi_res (ROADMAP-v2 M4 T4.1)', () => {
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

  async function ingest(textOnly: boolean): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const office = createOfficeLoader({
      textOnly,
      parse: () => Promise.resolve(fixtureAst()),
      recognize: () => Promise.resolve('VISUALTRACK chart ocr'),
    });
    const pipeline = await pipelineWith(office as unknown as Loader<unknown>);
    await pipeline.ingest({ source: Buffer.from('fake-docx'), doc_id: docId, collection_id: collectionId });
    return docId;
  }

  it('fast → text-only; hi_res → table+image; hi_res has more chunks (the tier delta)', async () => {
    const pool = await getPool();
    const fastDoc = await ingest(true); // fast tier
    const hiResDoc = await ingest(false); // hi_res tier

    const fast = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [fastDoc],
    );
    expect(fast.rows.length).toBeGreaterThan(0);
    for (const r of fast.rows) expect(r.content_type).toBe('text'); // fast is text-only

    const hi = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [hiResDoc],
    );
    const hiTypes = new Set(hi.rows.map((r) => r.content_type));
    expect(hiTypes.has('table')).toBe(true); // hi_res extracts the table
    expect(hiTypes.has('image')).toBe(true); // hi_res OCRs the embedded image

    // the measurable tradeoff — hi_res yields strictly more chunks than fast.
    expect(hi.rows.length).toBeGreaterThan(fast.rows.length);
  });
});
