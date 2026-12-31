/**
 * The files that need OCR (#540). The upload stores the file and answers, and the worker reads it.
 *
 * The file waits with the originals: in the bucket when one is set, and in the database when not. In
 * the database it goes once its text is stored, because such a service keeps no files.
 */
import type { Pool } from 'pg';

import { createWaitingStorage, type OriginalStorage } from '../originals/original-storage.js';
import { createOriginals, type Originals } from '../originals/originals.js';
import { WAITING_FILE } from '../queue/ingest-jobs.js';
import type { Document, DocumentsRepository, TransactionSql } from '../store/documents-store.js';

import { extractFile } from './extract-file.js';
import { NoTextError } from './ingest-failure.js';

export interface WaitingFiles {
  readonly originals: Originals;
  /** Lets go of the file, in the transaction that stores its text. The worker removes it later. */
  letGo(workspaceId: string, documentId: string, db: TransactionSql): Promise<void>;
}

export function createWaitingFiles(
  pool: Pick<Pool, 'query' | 'connect'>,
  bucket: OriginalStorage | undefined,
): WaitingFiles {
  return {
    originals: createOriginals(pool, bucket ?? createWaitingStorage(pool)),
    async letGo(workspaceId, documentId, db) {
      if (bucket !== undefined) return;
      await db.executeSql('UPDATE original_files SET document_id = NULL WHERE workspace_id = $1 AND document_id = $2', [
        workspaceId,
        documentId,
      ]);
    },
  };
}

export interface ReadWaitingFileDeps {
  readonly documents: Pick<DocumentsRepository, 'get' | 'updateIfUnchanged'>;
  readonly files: WaitingFiles;
  /** Called with the new text, once it is stored. */
  readonly onText?: (doc: Document, text: string) => Promise<void>;
}

/**
 * Reads the file of a document that waits for it, and stores the text. The text and the end of the wait
 * are one write, so a worker that stops before it leaves the document as it was, and the next one
 * reads the file again. A newer version of the document wins over this one.
 */
export async function readWaitingFile({ documents, files, onText }: ReadWaitingFileDeps, doc: Document): Promise<void> {
  const { id, workspace_id: workspaceId, version, metadata } = doc;
  const original = await files.originals.ofDocument(workspaceId, id);
  if (original === undefined) {
    // A new text lets go of the file, and has a job of its own.
    if ((await documents.get(workspaceId, id))?.version !== version) return;
    throw new Error(`the file of document ${id} is gone`);
  }
  const bytes = Buffer.from(await files.originals.read(workspaceId, original));
  const mode = metadata['ingest_mode'] === 'hi_res' ? 'hi_res' : 'fast';
  const { content, metadata: read } = await extractFile({ bytes, mime: original.mime, name: original.name, mode });
  // The file stays, so that a retry can read it again.
  if (content.trim() === '') throw new NoTextError(`no text in the file of document ${id}`);

  const next: Record<string, unknown> = { ...metadata, raw_content: content, ...read };
  delete next[WAITING_FILE];
  const jobId = typeof metadata['job_id'] === 'string' ? metadata['job_id'] : null;
  const { outcome } = await documents.updateIfUnchanged(
    workspaceId,
    id,
    { metadata: next, size_bytes: Buffer.byteLength(content, 'utf8') },
    { status: 'processing', jobId, version },
    async (db) => {
      if (db !== undefined) await files.letGo(workspaceId, id, db);
    },
  );
  if (outcome === 'updated') await onText?.(doc, content);
}
