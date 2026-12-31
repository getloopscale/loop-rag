/** Gives a document the text of a file, and indexes it again. */
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';

import type { ElementIngestDeps } from '../../ingest/element-ingest.js';
import { extractAtUpload, extractFile, type UploadedText } from '../../ingest/extract-file.js';
import { FileParseError } from '../../ingest/file-to-text.js';
import type { WaitingFiles } from '../../ingest/waiting-files.js';
import type { UploadedFile } from '../../originals/originals.js';
import { WAITING_FILE } from '../../queue/ingest-jobs.js';
import { hashOfUpload } from '../../shared/sha256-hash.js';
import type { Document, DocumentsRepository } from '../../store/documents-store.js';
import { notFound, reextractElements } from '../documents-ingest-shared.js';

import { documentConflict, enqueueFreshIngestJob, observedJobId, reingestMetadata, tryCancelActiveJob } from './helpers.js';

export interface ReplaceWithFileDeps {
  readonly repository: DocumentsRepository;
  readonly queue: PgBoss;
  readonly elementIngest?: ElementIngestDeps | undefined;
  /** Absent, the file is read in the request. */
  readonly waitingFiles?: WaitingFiles | undefined;
}

/**
 * `original` runs once the file is known to be readable, and gives the id of the stored file. It is told
 * whether the worker has to read the file.
 */
export async function replaceWithFile(
  c: Context,
  { repository, queue, elementIngest, waitingFiles }: ReplaceWithFileDeps,
  doc: Document,
  file: UploadedFile,
  mode: string,
  original: (waits: boolean) => Promise<string | undefined | Response>,
): Promise<Response> {
  let extracted: UploadedText;
  try {
    const uploaded = { bytes: Buffer.from(file.bytes), mime: file.mime, name: file.name, mode };
    extracted = waitingFiles === undefined ? { ...(await extractFile(uploaded)), waits: false } : await extractAtUpload(uploaded);
  } catch (err) {
    if (err instanceof FileParseError) return c.json({ error: 'file_parse_error', detail: err.message }, 422);
    throw err;
  }
  const originalId = await original(extracted.waits);
  if (originalId instanceof Response) return originalId;

  // Issue #76: write only while the row is as it was read. A new text that got there first wins, and
  // this request gets a 409. The passages of the mode before are cleared with an empty value.
  const { content, metadata, waits } = extracted;
  const outcome = await repository.updateIfUnchanged(
    doc.workspace_id,
    doc.id,
    {
      status: 'pending',
      bump_version: true,
      sha256_hash: hashOfUpload({ bytes: file.bytes, mode, content, waits }),
      metadata: { ...reingestMetadata(doc.metadata, { raw_content: content, loaded_chunks: '' }), ...metadata, ...(waits ? { [WAITING_FILE]: true } : {}) },
      ...(originalId === undefined ? {} : { original_id: originalId }),
    },
    { status: doc.status, jobId: observedJobId(doc.metadata), version: doc.version },
  );
  if (outcome.outcome === 'not_found') return notFound(c, doc.id);
  if (outcome.outcome === 'conflict') return documentConflict(c, doc.id);

  // A job that could not be cancelled finds the document at another version and stops (#74).
  await tryCancelActiveJob(doc.status, doc.metadata, queue);
  await enqueueFreshIngestJob(c, repository, queue, doc.id);
  await reextractElements(
    { ...(elementIngest === undefined ? {} : { elementIngest }) },
    doc.workspace_id, doc.id, doc.collection_id, content, 'text',
  );
  return c.json(await repository.get(doc.workspace_id, doc.id), 202);
}
