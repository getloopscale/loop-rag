/**
 * `storeStage` — fourth and final stage of the per-stage closures.
 *
 * Wraps `insertChunksAndEmbeddings` in BEGIN/COMMIT against a borrowed
 * client. EC-3 absorbed: a concurrent DELETE of the documents row raises
 * 23503 on the chunks INSERT; storeStage catches it via
 * `isForeignKeyViolation` (lib-side dup helper per Risk 11) and returns
 * `{aborted: true}` sentinel instead of throwing — the orchestrator
 * (T2.1) reads this sentinel and skips the final status='ready'
 * transition (the row is gone anyway). DLQ noise eliminated.
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1 ADR D1 + D5.
 *
 * @see StoreResult envelope at `./types.ts`
 */

import type { Pool, PoolClient } from 'pg';

import { insertChunksAndEmbeddings } from '../_internal/insert-chunks-embeddings.js';
import { isForeignKeyViolation } from '../_internal/pg-errors.js';

import type { EmbeddedDoc, StoreResult } from './types.js';

const DOC_FK_CONSTRAINT = 'chunks_document_id_documents_id_fk';

export interface StoreStageDeps {
  readonly pool: Pool;
}

export interface StoreStageTarget {
  readonly doc_id: string;
  readonly collection_id: string;
  /** ROADMAP-v2 M0 — document-level modality (`text|image|audio|video|table`)
   * applied to chunks whose fragment meta carries no per-chunk contentType.
   * Threaded from the API upload MIME so a real image upload lands `image`. */
  readonly content_type?: string;
  /** M24 — OKF filterable fields propagated to chunk metadata. */
  readonly okf_type?: string;
  readonly okf_tags?: readonly string[];
  /** The version of the document the passages come from. When it is at another one, nothing is stored. */
  readonly version?: number;
}

/** Whether the document is still at `version`. A save then waits until the passages are stored. */
async function holdVersion(client: PoolClient, docId: string, version: number): Promise<boolean> {
  const { rows } = await client.query<{ version: number }>('SELECT version FROM documents WHERE id = $1 FOR SHARE', [
    docId,
  ]);
  return rows[0]?.version === version;
}

/** Returns the ids they had, by text, in order. */
async function removePassages(client: PoolClient, docId: string): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ id: string; text: string }>(
    'SELECT id, text FROM chunks WHERE document_id = $1 ORDER BY index',
    [docId],
  );
  const ids = new Map<string, string[]>();
  for (const row of rows) ids.set(row.text, [...(ids.get(row.text) ?? []), row.id]);
  if (rows.length > 0) await client.query('DELETE FROM chunks WHERE document_id = $1', [docId]);
  return ids;
}

export async function storeStage(
  deps: StoreStageDeps,
  embedded: EmbeddedDoc,
  target: StoreStageTarget,
): Promise<StoreResult> {
  const client = await deps.pool.connect();
  try {
    try {
      await client.query('BEGIN');
      try {
        if (target.version !== undefined && !(await holdVersion(client, target.doc_id, target.version))) {
          await client.query('ROLLBACK');
          return { chunk_count: 0, embedding_dim: 0, aborted: true };
        }
        // The passages of the previous text are in search until this commit (#346).
        const previousIds = await removePassages(client, target.doc_id);
        await insertChunksAndEmbeddings(
          client,
          target.doc_id,
          target.collection_id,
          embedded.fragments,
          embedded.vectors,
          embedded.provider,
          embedded.model,
          target.content_type,
          target.okf_type,
          target.okf_tags,
          previousIds,
        );
        await client.query('COMMIT');
      } catch (innerErr) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw innerErr;
      }
    } catch (err) {
      if (isForeignKeyViolation(err, DOC_FK_CONSTRAINT)) {
        // EC-3 absorbed: concurrent DELETE of documents row.
        // Return aborted sentinel; orchestrator skips status transition.
        return { chunk_count: 0, embedding_dim: 0, aborted: true };
      }
      throw err;
    }
  } finally {
    client.release();
  }

  return {
    chunk_count: embedded.fragments.length,
    embedding_dim: embedded.vectors[0]?.length ?? 0,
  };
}
