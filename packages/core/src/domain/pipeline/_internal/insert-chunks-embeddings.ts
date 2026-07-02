/**
 * Internal helper extracted from R1.5 `ingest.ts:38-83` with EC-3
 * idempotency via existing UNIQUE indexes:
 *   - `chunks_document_id_index` UNIQUE (document_id, index) — schema.ts:192
 *   - `embeddings_chunk_provider_model` UNIQUE (chunk_id, provider, model) — schema.ts:210
 *
 * Q2 absorbed: `storeStage` re-runs after POST /retry MUST be idempotent
 * — ON CONFLICT (document_id, index) DO UPDATE SET text=EXCLUDED.text
 * RETURNING id gives us the chunk_id whether new or existing, then the
 * embedding INSERT ON CONFLICT (chunk_id, provider, model) DO NOTHING
 * deduplicates the embedding row.
 *
 * Wraps every (chunk + embedding) pair in the same logical iteration so
 * the caller's BEGIN/COMMIT transaction (T1.4 `storeStage`) preserves
 * atomicity for the document as a whole.
 *
 * @see EC-3 — caller catches 23503 if `documents.id` was DELETE'd
 *      mid-stage (concurrent DELETE handler atomic transition)
 */

import type { PoolClient } from 'pg';

import { makeId } from '../../../contract/_shared/id.js';
import type { ChunkedFragment } from '../../chunkers/types.js';

export async function insertChunksAndEmbeddings(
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
    const candidateChunkId = makeId('chk');
    const candidateEmbeddingId = makeId('emb');

    // ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text
    // RETURNING id — we need the chunk_id (whether new or existing) for
    // the embedding INSERT below. DO NOTHING would not return a row on
    // conflict. UPDATE SET is effectively a no-op when text didn't change
    // (Postgres planner short-circuits) but always returns the existing id.
    // issue #60 — workspace_id is derived from the authoritative parent document
    // (the same source the 0012 backfill uses), so a chunk can never disagree with
    // its document's workspace. The FK on document_id guarantees the subquery resolves.
    const chunkResult = await client.query<{ id: string }>(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count, page_number, section_title)
       VALUES ($1, $2, (SELECT workspace_id FROM documents WHERE id = $2), $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text
       RETURNING id`,
      [
        candidateChunkId,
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
    const chunkId = chunkResult.rows[0]!.id;

    // Q2 + ADR D5: ON CONFLICT (chunk_id, provider, model) DO NOTHING.
    // Re-runs produce equivalent (not bit-identical) vectors; first
    // writer wins.
    await client.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ($1, $2, $3, $4, $5, $6::vector)
       ON CONFLICT (chunk_id, provider, model) DO NOTHING`,
      [
        candidateEmbeddingId,
        chunkId,
        provider,
        model,
        vector.length,
        `[${vector.join(',')}]`,
      ],
    );
  }
}
