/**
 * The files as they were uploaded (#423).
 *
 * A row is written before its object, so no object exists without a row that names it. The document
 * takes the row in the transaction that stores the text of the file. A row without a document is
 * left over, from an upload that did not finish or from a document that is gone: the worker removes
 * the object and then the row.
 */
import { createHash } from 'node:crypto';

import { createId } from '@paralleldrive/cuid2';
import type { Pool } from 'pg';

import { type Limits, limitsFromEnv, withinLimits } from '../store/workspace-usage.js';

import type { OriginalStorage } from './original-storage.js';

/** An upload that is still running has a row without a document too. */
const UNFINISHED_AFTER = '1 hour';
/** The rows stay locked while their objects are removed. */
const SWEEP_BATCH = 20;

export interface UploadedFile {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly name: string;
}

export interface Original {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly size_bytes: number;
  readonly sha256: string;
}

export class OriginalStorageError extends Error {
  constructor(action: string, cause: unknown) {
    super(`the storage of the original files could not ${action}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'OriginalStorageError';
  }
}

export interface Originals {
  /** Stores the file and returns the id a document takes it by. */
  keep(workspaceId: string, file: UploadedFile): Promise<string>;
  /** The file the current text of the document came from. */
  ofDocument(workspaceId: string, documentId: string): Promise<Original | undefined>;
  /** For a document that has the same text and no file. */
  attachIfNone(workspaceId: string, documentId: string, id: string): Promise<void>;
  read(workspaceId: string, original: Original): Promise<Uint8Array>;
  signedUrl(workspaceId: string, original: Original, seconds: number): Promise<string>;
}

const keyOf = (workspaceId: string, id: string): string => `${workspaceId}/${id}`;

export function createOriginals(
  pool: Pick<Pool, 'query' | 'connect'>,
  storage: OriginalStorage,
  limits: Limits = limitsFromEnv(process.env),
): Originals {
  return {
    async keep(workspaceId, { bytes, mime, name }) {
      const id = `orig_${createId()}`;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const client = await pool.connect();
      const sql = (text: string, values: unknown[]): Promise<{ rows: unknown[] }> => client.query(text, values);
      try {
        await client.query('BEGIN');
        await withinLimits(sql, workspaceId, limits, () =>
          sql(
            `INSERT INTO original_files (workspace_id, id, name, mime, size_bytes, sha256) VALUES ($1, $2, $3, $4, $5, $6)`,
            [workspaceId, id, name, mime, bytes.byteLength, sha256],
          ),
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      try {
        await storage.put(keyOf(workspaceId, id), bytes, { mime, sha256 });
      } catch (error) {
        throw new OriginalStorageError('store the file', error);
      }
      return id;
    },

    async ofDocument(workspaceId, documentId) {
      const { rows } = await pool.query<Original>(
        `SELECT o.id, o.name, o.mime, o.size_bytes::float8 AS size_bytes, o.sha256
           FROM original_files o JOIN documents d ON d.workspace_id = o.workspace_id AND d.id = o.document_id
          WHERE o.workspace_id = $1 AND o.document_id = $2 AND d.deleted_at IS NULL`,
        [workspaceId, documentId],
      );
      return rows[0];
    },

    async attachIfNone(workspaceId, documentId, id) {
      await pool.query(
        `UPDATE original_files SET document_id = $2, attached_at = now()
          WHERE workspace_id = $1 AND id = $3 AND document_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM original_files WHERE workspace_id = $1 AND document_id = $2)`,
        [workspaceId, documentId, id],
      );
    },

    async read(workspaceId, { id }) {
      try {
        return await storage.get(keyOf(workspaceId, id));
      } catch (error) {
        throw new OriginalStorageError('read the file', error);
      }
    },

    signedUrl: (workspaceId, { id, name, mime }, seconds) =>
      storage.signedUrl(keyOf(workspaceId, id), { name, mime }, seconds),
  };
}

/** Removes the files no document has. It spans every workspace, so only the worker runs it. */
export async function sweepOriginals(
  pool: Pick<Pool, 'connect'>,
  storage: Pick<OriginalStorage, 'remove'>,
  stopped: () => boolean = () => false,
): Promise<number> {
  let removed = 0;
  for (let batch = SWEEP_BATCH; batch === SWEEP_BATCH && !stopped(); ) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Locked, so that an upload cannot finish on a row whose object is being removed.
      const { rows } = await client.query<{ workspace_id: string; id: string }>(
        `SELECT workspace_id, id FROM original_files
          WHERE document_id IS NULL AND (attached_at IS NOT NULL OR created_at < now() - $1::interval)
          LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [UNFINISHED_AFTER, SWEEP_BATCH],
      );
      for (const row of rows) await storage.remove(keyOf(row.workspace_id, row.id));
      await client.query(
        `DELETE FROM original_files o USING unnest($1::text[], $2::text[]) AS gone (workspace_id, id)
          WHERE o.workspace_id = gone.workspace_id AND o.id = gone.id`,
        [rows.map((row) => row.workspace_id), rows.map((row) => row.id)],
      );
      await client.query('COMMIT');
      batch = rows.length;
      removed += batch;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return removed;
}
