/**
 * M12 connector-foundation (T4.1) — the shared ingest-resolution service.
 *
 * Lifted out of `documents.ts` `createOrReturnCached` so the HTTP ingest
 * handler AND the connector sync both apply the SAME M11 idempotency precedence
 * (same file → idempotency_key replay → external_id version bump → create),
 * including the recovery of a race — without duplicating it (DRY,
 * plan D3). Context-free: it returns a typed `IngestOutcome`; the HTTP handler
 * maps that to a `Response`, the sync maps it to a per-file result.
 */
import type PgBoss from 'pg-boss';

import { isForeignKeyViolation, isUniqueViolation } from '../persistence/pg-errors.js';
import { laneFor, sendIngestJob, type IngestLane } from '../queue/ingest-jobs.js';
import { createJsonLogger } from '../shared/logger.js';
import {
  CollectionNotFoundError,
  isKnownByText,
  SameFileError,
  type CreateDocumentInput,
  type Document,
  type DocumentsRepository,
} from '../store/documents-store.js';

const reingestLog = createJsonLogger();

export const IDEMPOTENCY_IDX_NAME = 'documents_collection_idempotency_unique';
/** M11 (ADR D2): load-bearing — external_id re-ingest race recovery. */
export const EXTERNAL_ID_IDX_NAME = 'documents_collection_external_id_unique';
export const COLLECTION_FK_NAME = 'documents_collection_id_collections_id_fk';
const WORKSPACE_COLLECTION_FK_NAME = 'documents_workspace_collection_fk';

/** M11 (ADR D3): fire-and-forget emitter for the document.version_created webhook. */
export type DocumentVersionCreatedEmitter = (args: {
  readonly workspaceId: string;
  readonly documentId: string;
  readonly collection: string;
  readonly version: number;
}) => Promise<void>;

/** The typed result of an ingest resolution — the handler/sync map it to their surface. */
export type IngestOutcome =
  | { readonly kind: 'cached'; readonly document: Document; readonly idempotentHeader: string }
  | { readonly kind: 'created'; readonly document: Document }
  | { readonly kind: 'version_bumped'; readonly document: Document }
  | { readonly kind: 'deleting_conflict'; readonly documentId: string }
  | { readonly kind: 'collection_not_found'; readonly collectionId: string };

export interface ResolveIngestDeps {
  readonly repository: DocumentsRepository;
  readonly queue?: PgBoss | undefined;
  readonly afterCreate?: ((documentId: string) => Promise<void>) | undefined;
  readonly emitVersionCreated?: DocumentVersionCreatedEmitter | undefined;
}

/**
 * Enqueue the async ingest job and record its id on the row.
 *
 * The id is written only while the row is still the version that was enqueued and no job has
 * taken it since. A newer edit enqueues its own job, and the worker records the id itself when it
 * claims a row, so losing this write is safe; overwriting either of them is not (#342).
 */
export async function enqueueIngestJob(
  workspaceId: string,
  queue: PgBoss,
  repository: DocumentsRepository,
  doc: Pick<Document, 'id' | 'version' | 'metadata'>,
  lane: IngestLane,
): Promise<void> {
  const jobId = await sendIngestJob(queue, workspaceId, doc.id, { lane: laneFor(doc.metadata, lane) });
  if (jobId !== null) {
    const observed = doc.metadata['job_id'];
    await repository.updateIfUnchanged(
      workspaceId,
      doc.id,
      { job_id: jobId },
      { version: doc.version, jobId: typeof observed === 'string' ? observed : null },
    );
  }
}

/**
 * Update-in-place + version bump (M11). Returns a `version_bumped` /
 * `deleting_conflict` outcome, or `undefined` when the row vanished (caller
 * falls through to create).
 */
async function applyVersionBump(
  deps: ResolveIngestDeps,
  workspaceId: string,
  documentId: string,
  existingStatus: string,
  input: CreateDocumentInput,
): Promise<IngestOutcome | undefined> {
  // Guard (M11 CV-02): NEVER resurrect a document being deleted.
  if (existingStatus === 'deleting') {
    return { kind: 'deleting_conflict', documentId };
  }
  const bumped = await deps.repository.updateWithVersionBump(workspaceId, documentId, input);
  if (bumped === undefined) return undefined;
  if (deps.queue !== undefined) {
    await enqueueIngestJob(workspaceId, deps.queue, deps.repository, bumped, 'import');
  }
  if (deps.afterCreate !== undefined) await deps.afterCreate(bumped.id);
  if (deps.emitVersionCreated !== undefined) {
    await deps.emitVersionCreated({
      workspaceId,
      documentId: bumped.id,
      collection: input.collection_id,
      version: bumped.version,
    });
  }
  reingestLog.info(
    {
      document_id: bumped.id,
      collection_id: input.collection_id,
      external_id: input.external_id ?? null,
      version: bumped.version,
      workspace_id: workspaceId,
    },
    'document.reingest.version_bumped',
  );
  return { kind: 'version_bumped', document: bumped };
}

/**
 * Apply the M11 idempotency precedence + create/re-ingest and return a typed
 * outcome. Precedence: same file → idempotency_key replay → external_id
 * version bump → create; with the recovery of a race on all three axes.
 */
export async function resolveIngest(
  deps: ResolveIngestDeps,
  workspaceId: string,
  input: CreateDocumentInput,
): Promise<IngestOutcome> {
  const { repository } = deps;

  // Axis 1: the same file again. With an external_id, or as a wiki page, it is known by that instead (#339, #546).
  if (isKnownByText(input)) {
    const same = await repository.checkSameFile(workspaceId, input);
    if (same !== undefined) return { kind: 'cached', document: same, idempotentHeader: 'cached' };
  }
  // Axis 2: a replayed request (same idempotency_key) returns the prior result.
  if (input.idempotency_key !== null && input.idempotency_key !== undefined) {
    const byKey = await repository.checkIdempotencyKey(workspaceId, input.collection_id, input.idempotency_key);
    if (byKey !== undefined) {
      return { kind: 'cached', document: byKey, idempotentHeader: 'cached-via-idempotency-key' };
    }
  }
  // Axis 3: external_id is the caller's stable document identity → update-in-place + version bump.
  if (input.external_id !== null && input.external_id !== undefined) {
    const byExtId = await repository.checkExternalId(workspaceId, input.collection_id, input.external_id);
    if (byExtId !== undefined) {
      if (byExtId.sha256_hash === input.sha256_hash) return { kind: 'cached', document: byExtId, idempotentHeader: 'cached' };
      const outcome = await applyVersionBump(deps, workspaceId, byExtId.id, byExtId.status, input);
      if (outcome !== undefined) return outcome;
    }
  }

  try {
    const { queue } = deps;
    const created = await repository.create(
      workspaceId,
      input,
      queue === undefined ? undefined : (documentId, db) => 
        sendIngestJob(queue, workspaceId, documentId, {
          db,
          lane: laneFor(input.metadata ?? {}, input.source_type === 'wiki' ? 'edit' : 'import'),
        }),
    );
    if (deps.afterCreate !== undefined) await deps.afterCreate(created.id);
    return { kind: 'created', document: created };
  } catch (err) {
    if (err instanceof SameFileError) {
      const winner = await repository.get(workspaceId, err.documentId);
      if (winner !== undefined) return { kind: 'cached', document: winner, idempotentHeader: 'cached-via-race-recovery' };
    }
    // 23505 race recovery — idempotency_key axis.
    if (
      isUniqueViolation(err, IDEMPOTENCY_IDX_NAME) &&
      input.idempotency_key !== null &&
      input.idempotency_key !== undefined
    ) {
      const winner = await repository.checkIdempotencyKey(workspaceId, input.collection_id, input.idempotency_key);
      if (winner !== undefined) {
        return { kind: 'cached', document: winner, idempotentHeader: 'cached-via-idempotency-key-race-recovery' };
      }
    }
    // 23505 race recovery — external_id axis (winner may differ → version bump).
    if (
      isUniqueViolation(err, EXTERNAL_ID_IDX_NAME) &&
      input.external_id !== null &&
      input.external_id !== undefined
    ) {
      const winner = await repository.checkExternalId(workspaceId, input.collection_id, input.external_id);
      if (winner !== undefined) {
        if (winner.sha256_hash === input.sha256_hash) {
          return { kind: 'cached', document: winner, idempotentHeader: 'cached-via-external-id-race-recovery' };
        }
        const outcome = await applyVersionBump(deps, workspaceId, winner.id, winner.status, input);
        if (outcome !== undefined) return outcome;
        return { kind: 'cached', document: winner, idempotentHeader: 'cached-via-external-id-race-recovery' };
      }
    }
    // FK violation: the collection does not exist.
    if (
      err instanceof CollectionNotFoundError ||
      isForeignKeyViolation(err, COLLECTION_FK_NAME) ||
      isForeignKeyViolation(err, WORKSPACE_COLLECTION_FK_NAME)
    ) {
      return { kind: 'collection_not_found', collectionId: input.collection_id };
    }
    throw err;
  }
}
