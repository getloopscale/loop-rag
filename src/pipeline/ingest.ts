/**
 * Ingest pipeline — composes loader → chunker → embedder → vectorstore.write.
 *
 * Per plan r1-5-pipeline-orchestrator v1.1 T3.2 + ADRs D1 + EC-1 + EC-2:
 *  - EC-1: dim guard before pgvector INSERT — mirror R1.4 EC-3 pattern.
 *    Throws PipelineError(`embedder dimensions do not match schema`) with
 *    `{ expected, actual, docId }` context when injected embedder returns
 *    vectors with dim != EMBEDDINGS_DIM (1536).
 *  - EC-2: BEGIN/COMMIT transaction wrap around chunks + embeddings
 *    INSERT — mirror R1.4.x.2 T2.1 pgvector docs LITERAL pattern. Without
 *    this, mid-batch INSERT failure leaves orphan chunks while
 *    documents.status='failed' — violates all-or-nothing ingest invariant.
 *  - Documents row is inserted OUTSIDE the transaction so the row is
 *    observable even when ingestion rolls back (status=failed remains
 *    visible to consumers).
 */

import type { Pool, PoolClient } from 'pg';

import type { ChunkedFragment } from '../chunkers/types.js';
import { makeId } from '../core/_shared/id.js';
import type { LoadedChunk } from '../loaders/types.js';
import { EMBEDDINGS_DIM } from '../retrievers/vector-retriever.js';

import { PipelineError } from './types.js';
import type { IngestInput, IngestResult, PipelineDeps } from './types.js';

async function collectChunks(
  iterable: AsyncIterable<ChunkedFragment>,
): Promise<ChunkedFragment[]> {
  const out: ChunkedFragment[] = [];
  for await (const fragment of iterable) {
    out.push(fragment);
  }
  return out;
}

async function insertChunksAndEmbeddings(
  client: PoolClient,
  docId: string,
  collectionId: string,
  fragments: ChunkedFragment[],
  vectors: number[][],
  provider: string,
  model: string,
): Promise<void> {
  for (let i = 0; i < fragments.length; i++) {
    const fragment = fragments[i]!;
    const vector = vectors[i]!;
    const chunkId = makeId('chk');
    const embeddingId = makeId('emb');
    await client.query(
      `INSERT INTO chunks (id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        chunkId,
        docId,
        collectionId,
        i,
        fragment.text,
        JSON.stringify(fragment.meta ?? {}),
        fragment.tokenCount,
        fragment.meta.pageNumber ?? null,
        fragment.meta.headingPath?.join(' > ') ?? null,
      ],
    );
    // R1.5.x F-arch-1 fix (ADR D1): provider + model come from the injected
    // Embedder identity (NOT hardcoded literals). Honors R0.2 unique index
    // (chunk_id, provider, model) and Inquebrável Rule 3 (data-layer honesty).
    await client.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ($1, $2, $3, $4, $5, $6::vector)`,
      [
        embeddingId,
        chunkId,
        provider,
        model,
        vector.length,
        `[${vector.join(',')}]`,
      ],
    );
  }
}

export async function ingestImpl(
  deps: PipelineDeps,
  input: IngestInput,
  pool: Pool = deps.pool,
): Promise<IngestResult> {
  // R1.5.x F-arch-2 fix (ADR D2): no `DEFAULT_COLLECTION_ID` sentinel.
  // collection_id is required at the type system (IngestInput); this
  // runtime guard defends against `as any` bypass at JSON/IPC boundaries.
  if (typeof input.collection_id !== 'string' || !input.collection_id) {
    throw new PipelineError(
      'ingest requires a non-empty input.collection_id',
      null,
      { collection_id: input.collection_id },
    );
  }
  const docId = makeId('doc');
  const collectionId = input.collection_id;
  const sourceUri = input.sourceUri ?? 'pipeline:inline';

  // Step 1 — Insert documents row OUTSIDE transaction (status=processing).
  // Visible even if subsequent steps roll back.
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors)
     VALUES ($1, $2, 'processing', 'ingest', $3, 'raw', $4, 0, NULL, 0, $5, ARRAY[]::text[])`,
    [
      docId,
      collectionId,
      sourceUri,
      sourceUri,
      JSON.stringify(input.metadata ?? {}),
    ],
  );

  try {
    // R1.5.x F-arch-11 fix (ADR D3): drop `as never` casts. PipelineDeps
    // widens `loader: Loader<unknown>` + `chunker: Chunker<unknown>`, so
    // input.source flows as unknown. Runtime input-shape validation is
    // the CONCRETE loader's responsibility (R1.1 ADR D1) — the pipeline
    // is intentionally opaque to TIn at the type level.
    const loaded: AsyncIterable<LoadedChunk> = deps.loader.load(input.source);

    // Same applies to Chunker — concrete chunker validates fragment shape.
    const chunked: AsyncIterable<ChunkedFragment> = deps.chunker.chunk(loaded);

    // Step 4 — Materialize + embed in batch
    const fragments = await collectChunks(chunked);
    if (fragments.length === 0) {
      throw new PipelineError('ingest produced zero chunks', null, {
        docId,
        sourceUri,
      });
    }
    const vectors = await deps.embedder.embedBatch(
      fragments.map((f) => f.text),
    );

    // EC-1 absorbed: defensive dim guard before pgvector INSERT.
    if (vectors.length > 0 && vectors[0]!.length !== EMBEDDINGS_DIM) {
      throw new PipelineError(
        'embedder dimensions do not match schema',
        null,
        {
          expected: EMBEDDINGS_DIM,
          actual: vectors[0]!.length,
          docId,
        },
      );
    }

    // EC-2 absorbed: BEGIN/COMMIT transaction wrap on chunks + embeddings.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      try {
        await insertChunksAndEmbeddings(
          client,
          docId,
          collectionId,
          fragments,
          vectors,
          deps.embedder.provider,
          deps.embedder.model,
        );
        await client.query('COMMIT');
      } catch (innerErr) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw innerErr;
      }
    } finally {
      client.release();
    }

    // Step 6 — Update document status=completed
    await pool.query(
      `UPDATE documents SET status='completed', chunk_count=$2 WHERE id=$1`,
      [docId, fragments.length],
    );

    return {
      doc_id: docId,
      chunk_count: fragments.length,
      embedding_dim: vectors[0]?.length ?? EMBEDDINGS_DIM,
    };
  } catch (e) {
    // Best-effort: mark doc failed (doesn't undo step 1's row insert)
    await pool
      .query(`UPDATE documents SET status='failed' WHERE id=$1`, [docId])
      .catch(() => undefined);
    if (e instanceof PipelineError) throw e;
    // R1.5.x F-dom-1 fix (ADR D4): unwrap downstream domain errors so
    // callers can discriminate concretely (mirror query.ts + answer.ts).
    if (
      e instanceof Error &&
      (e.name === 'LoaderError' ||
        e.name === 'ChunkerError' ||
        e.name === 'EmbedderError')
    ) {
      throw e;
    }
    throw new PipelineError('ingest pipeline failed', e, { docId, sourceUri });
  }
}
