/**
 * ROADMAP-v2 M3 (T4.1) — real-Postgres end-to-end proof for hi-res extraction.
 * Drives the actual pipeline (Office loader → content-type-aware chunker → stub
 * embedder → store → retrieve) with a FIXTURE officeparser AST (a 2×2 table + an
 * attachment image) + a STUB recognize (deterministic, no officeparser / no
 * tesseract) against a real pgvector container, and asserts:
 *
 *  1. A hi-res document (text + table + image) lands BOTH `chunks.content_type='table'`
 *     AND `chunks.content_type='image'` rows (raw SELECT); a co-ingested plain-text doc
 *     stays entirely `content_type='text'`.
 *  2. The table chunk carries the markdown grid in its text.
 *  3. Modality-filtered retrieval (`filter={content_type:{$eq:'table'}}`) returns the
 *     table chunk and excludes the text document.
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
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import type { Loader } from '../../../src/domain/loaders/types.js';
import type { Embedder } from '../../../src/domain/embedders/types.js';

const TABLE_MARK = 'Poseidon';
const VISUAL_MARK = 'VISUALTRACK revenue chart';
const TEXT_FACT = 'A written memo about warehouse logistics.';

// A fixture officeparser AST: an intro paragraph, a 2×2 table (with the mark), an image attachment.
const fixtureAst = () => ({
  content: [
    { type: 'paragraph', text: 'intro prose about the quarter' },
    {
      type: 'table',
      children: [
        { type: 'row', children: [{ type: 'cell', text: 'Division' }, { type: 'cell', text: 'Revenue' }] },
        { type: 'row', children: [{ type: 'cell', text: TABLE_MARK }, { type: 'cell', text: '42' }] },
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

describeIntegration('hi-res extraction e2e (ROADMAP-v2 M3 T4.1)', () => {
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

  async function ingestHiRes(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    // Fixture AST (table + image attachment) + stub recognize — deterministic, no officeparser/tesseract.
    const office = createOfficeLoader({
      parse: () => Promise.resolve(fixtureAst()),
      recognize: () => Promise.resolve(VISUAL_MARK),
    });
    const pipeline = await pipelineWith(office as unknown as Loader<unknown>);
    await pipeline.ingest({ source: Buffer.from('fake-docx'), doc_id: docId, collection_id: collectionId });
    return docId;
  }

  async function ingestText(): Promise<string> {
    const pool = await getPool();
    const docId = await seedDocumentRow(pool, collectionId);
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    await pipeline.ingest({ source: TEXT_FACT, doc_id: docId, collection_id: collectionId });
    return docId;
  }

  it('hi-res doc → both table and image chunks stored; text doc stays text', async () => {
    const pool = await getPool();
    const hiResDoc = await ingestHiRes();
    const textDoc = await ingestText();

    const rows = await pool.query<{ content_type: string; text: string; metadata: Record<string, unknown> }>(
      `SELECT content_type, text, metadata FROM chunks WHERE document_id = $1`,
      [hiResDoc],
    );
    const types = new Set(rows.rows.map((r) => r.content_type));
    expect(types.has('table')).toBe(true); // table track contributed
    expect(types.has('image')).toBe(true); // image track contributed
    const tableRow = rows.rows.find((r) => r.content_type === 'table');
    expect(tableRow?.text).toContain('|'); // markdown grid
    expect(tableRow?.text).toContain(TABLE_MARK);
    // DoD — the row/col structure is recoverable from persisted metadata (D2).
    const structured = JSON.parse(String(tableRow?.metadata['table'])) as { rows: string[][] };
    expect(structured.rows).toEqual([['Division', 'Revenue'], [TABLE_MARK, '42']]);

    const t = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      [textDoc],
    );
    expect(t.rows.length).toBeGreaterThan(0);
    for (const r of t.rows) expect(r.content_type).toBe('text');
  });

  it('modality filter content_type=table returns only the table chunk', async () => {
    await ingestHiRes();
    await ingestText();
    const pipeline = await pipelineWith(textLoader() as unknown as Loader<unknown>);
    const hits = await pipeline.query('Poseidon division revenue', {
      collection: collectionId,
      top_k: 10,
      filter: { content_type: { $eq: 'table' } },
    });
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.content_type).toBe('table');
  });
});
