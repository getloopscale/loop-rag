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

import { makeId } from 'looprag-contract/_shared';
import type { PoolClient } from 'pg';

import type { ChunkedFragment } from '../../chunkers/types.js';

export async function insertChunksAndEmbeddings(
  client: PoolClient,
  docId: string,
  collectionId: string,
  fragments: ChunkedFragment[],
  vectors: number[][],
  provider: string,
  model: string,
  // ROADMAP-v2 M0 — document-level modality fallback. The direct pipeline path
  // carries per-fragment `meta.contentType` (e.g. the OCR loader). The API
  // upload→worker path collapses the file to text at the handler (the worker
  // re-loads via the TXT loader, so fragments carry no modality), then threads
  // the document's modality (derived from the upload MIME) here. Precedence:
  // fragment meta → doc-level → 'text'.
  docContentType?: string,
  // M24 — OKF filterable fields propagated onto chunk metadata (mirrors content_type),
  // so the shipped filter-composer can constrain wiki-page chunks by okf type/tags.
  okfType?: string,
  okfTags?: readonly string[],
  /** The ids the passages of the document had, by text. A passage with the same text keeps its id. */
  previousIds?: ReadonlyMap<string, string[]>,
): Promise<void> {
  // issue #60 — resolve the chunk workspace from the authoritative parent document
  // ONCE (not a per-row subquery). If the doc was concurrently DELETE-d (EC-3), the
  // row is gone; we fall back to a non-null placeholder so the per-row INSERT fails
  // on the `document_id` FK (23503) — the exact signal storeStage's EC-3 handler
  // catches to return `{aborted:true}` — rather than a workspace_id NOT-NULL violation.
  const wsRes = await client.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM documents WHERE id = $1`,
    [docId],
  );
  const workspaceId = wsRes.rows[0]?.workspace_id ?? 'default';

  for (let i = 0; i < fragments.length; i++) {
    const fragment = fragments[i]!;
    const vector = vectors[i]!;
    const candidateChunkId = previousIds?.get(fragment.text)?.shift() ?? makeId('chk');
    const candidateEmbeddingId = makeId('emb');

    // ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text
    // RETURNING id — we need the chunk_id (whether new or existing) for
    // the embedding INSERT below. DO NOTHING would not return a row on
    // conflict. UPDATE SET is effectively a no-op when text didn't change
    // (Postgres planner short-circuits) but always returns the existing id.
    // issue #60 — workspace_id carries the parent document's workspace (resolved
    // once above), so a chunk can never disagree with its document's workspace.
    // ROADMAP-v2 M3 — the chunk `metadata` column only holds MetadataValue
    // primitives (string | number | boolean | string[]); a `table` node's
    // structured grid is a nested object, so serialize it to a JSON string for
    // persistence (callers `JSON.parse` it back). Everything else passes through.
    const { table: tableStructure, ...flatMeta } = fragment.meta;
    const persistedMeta: Record<string, unknown> = { ...flatMeta };
    if (tableStructure !== undefined) persistedMeta['table'] = JSON.stringify(tableStructure);
    if (okfType !== undefined) persistedMeta['okf_type'] = okfType;
    if (okfTags !== undefined && okfTags.length > 0) persistedMeta['okf_tags'] = [...okfTags];

    const chunkResult = await client.query<{ id: string }>(
      // ROADMAP-v2 M0 — content_type is the authoritative modality column. On a
      // re-ingest (#74) the ON CONFLICT path updates it too, so a doc re-ingested
      // as a different modality reflects the new type.
      // #81 — media_track is persisted alongside content_type and is also updated on a
      // re-ingest (ON CONFLICT), so a doc re-ingested as a different modality drops a stale
      // track. NULL for every non-video chunk (the track-aware chunker sets it only for video).
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count, page_number, section_title, content_type, media_track)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text, content_type = EXCLUDED.content_type, media_track = EXCLUDED.media_track
       RETURNING id`,
      [
        candidateChunkId,
        docId,
        workspaceId,
        collectionId,
        i,
        fragment.text,
        JSON.stringify(persistedMeta),
        fragment.tokenCount,
        fragment.meta.pageNumber ?? null,
        fragment.meta.headingPath?.join(' > ') ?? null,
        fragment.meta.contentType ?? docContentType ?? 'text',
        fragment.meta.mediaTrack ?? null,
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
