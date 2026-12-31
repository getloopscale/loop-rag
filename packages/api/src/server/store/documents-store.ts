/**
 * DocumentsRepository contract + in-memory implementation for the
 * r4-api-documents slice. Mirrors `collections-store.ts` shape so the
 * Postgres sibling (`documents-store-pg.ts` at T3.2) can drop in via DIP.
 *
 * The interface is async to admit the Postgres implementation; the
 * in-memory impl wraps synchronous Map operations in resolved Promises
 * (honest about the sync nature per F-arch-7 absorbed in R4.1.2).
 *
 * @see ADR D4 (idempotency keyed on (collection_id, sha256_hash) — used
 *   by checkSameFile for the D5 race-recovery path in T4.2 handler)
 * @see schema collections.id → documents.collection_id FK cascade (R0.2)
 * @see T1.2 (sha256_hash + idempotency_key columns + partial unique idxs)
 */
import { createId } from '@paralleldrive/cuid2';
import type { DocumentFailure, DocumentVerification } from 'looprag-contract/document';
import type { ItemReaders } from 'looprag-core/connectors';

import { assertTransition } from '../ingest/ingest-state-machine.js';
import type { DocumentStatus } from '../ingest/ingest-state-machine.js';

import { replaceCallerMetadata, withoutText } from './document-metadata.js';
import { nextVerification, toVerification, type NewVerification, type VerificationState } from './document-verification.js';
import { encodeListCursor, type ListCursor } from './list-cursor.js';
import {
  continuesEdit,
  type Author,
  type EditRun,
  type VersionReason,
  type PageVersion,
  type PageVersionsReader,
} from './page-versions.js';

const ID_PREFIX = 'doc_';

export interface Document {
  readonly id: string;
  /** r4-api-workspace-isolation — owning workspace (denormalized from collection). */
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly status: DocumentStatus;
  readonly name: string;
  readonly source_type: 'raw' | 'url' | 'wiki';
  readonly source_uri: string | null;
  readonly sha256_hash: string;
  readonly idempotency_key: string | null;
  /**
   * M11 ingest-robustness: the caller's OWN stable document identifier
   * (unique per collection). The identity across re-ingests — a re-send with
   * the same `(collection_id, external_id)` updates in place (see
   * `checkExternalId` / `updateWithVersionBump`). Was dormant before M11
   * (accepted at the API contract but dropped at this boundary).
   */
  readonly external_id: string | null;
  /** Monotonic revision counter; 1 on create, +1 each time the content is replaced. */
  readonly version: number;
  readonly metadata: Readonly<Record<string, unknown>>;
  /** Why it failed. Null in any other status, and for one that failed before the reason was kept. */
  readonly failure?: DocumentFailure | null;
  /** The person who answers for it, as the caller named them. */
  readonly owner_id?: string | null;
  readonly verification?: DocumentVerification;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateDocumentInput {
  readonly collection_id: string;
  readonly name: string;
  readonly source_type: 'raw' | 'url' | 'wiki';
  readonly source_uri?: string | null;
  readonly sha256_hash: string;
  /** The hash of the text, when `sha256_hash` is not it. */
  readonly text_sha256?: string;
  readonly idempotency_key?: string | null;
  /** M11: the caller's stable document id (nullable/optional; drives external_id re-ingest). */
  readonly external_id?: string | null;
  /**
   * Issue #117: UTF-8 byte length of the ingested content. Persisted so the M7
   * scale endpoint (`aggregateScale` → `sum(size_bytes)`) reports a non-zero
   * corpus size. Optional/nullable — callers that do not have the content bytes
   * (e.g. metadata-only paths) leave it NULL. The PG store defaults it to NULL.
   */
  readonly size_bytes?: number | null;
  readonly metadata?: Record<string, unknown>;
  /** Who wrote the text. Recorded in the history of a wiki page. */
  readonly author?: Author;
  /** The uploaded file the text came from, as `Originals.keep` returned it. */
  readonly original_id?: string;
  /** Only who can read it at the source finds it (#380). `external_id` is the one of the source. */
  readonly restricted?: ItemReaders & { readonly connection_id: string; readonly external_id: string };
}

/** What tells a file that is sent again without an `external_id`: its text and its name. */
export type SameFile = Pick<CreateDocumentInput, 'collection_id' | 'sha256_hash' | 'name'>;

/** Another request stored the same file first. */
export class SameFileError extends Error {
  override readonly name = 'SameFileError';
  constructor(readonly documentId: string) {
    super(`document ${documentId} is the same file`);
  }
}

/** Another document with the same text is being indexed. */
export class SameTextInProgressError extends Error {
  override readonly name = 'SameTextInProgressError';
  constructor(readonly documentId: string) {
    super(`the text of document ${documentId} is being indexed for another document`);
  }
}

/** Whether nothing but its text and its name identifies the file. */
export const isKnownByText = (input: CreateDocumentInput): boolean =>
  input.source_type !== 'wiki' && input.sha256_hash !== '' && (input.external_id ?? null) === null;

export interface UpdateDocumentInput {
  readonly name?: string;
  readonly status?: DocumentStatus;
  /** Given with the status `failed`. Any other status clears it. */
  readonly failure?: DocumentFailure;
  readonly source_uri?: string | null;
  /** Replaces the whole object, server state included. For the ingest paths. */
  readonly metadata?: Record<string, unknown>;
  /** Replaces only the caller fields of `metadata`; the server state of the locked row stays. */
  readonly caller_metadata?: Record<string, unknown>;
  /** Records the ingest job that owns the row, leaving the rest of `metadata` as it is. */
  readonly job_id?: string;
  /**
   * Fails with `SameTextInProgressError` while another document with the same text is being indexed and
   * none is ready. The worker claims with it, so a text is embedded once (#546). The store in memory has
   * one process and ignores it.
   */
  readonly unless_same_text_in_progress?: boolean;
  /** Set when the write replaces the content: `version` goes up by one. */
  readonly bump_version?: boolean;
  /** Of the new text. Without it a file with the old text would be taken for this one (#546). */
  readonly sha256_hash?: string;
  /** Of the text, when the write changes it. */
  readonly size_bytes?: number;
  /** Who wrote the text of a new version. Recorded in the history of a wiki page. */
  readonly author?: Author;
  /** The file the text of a new version came from. A new text without it lets go of the file. */
  readonly original_id?: string;
  readonly owner_id?: string | null;
  /** Null takes the verification away. A write of another text does too, unless it has a `reason`. */
  readonly verification?: NewVerification | null;
  /** Why the server writes this version by itself. */
  readonly reason?: VersionReason;
  /** Keeps the version before and the new one apart from the saves around them, as a restore needs. */
  readonly separate_version?: boolean;
}

/** Runs a query in the transaction that stores the document. The queue takes it as its `db`. */
export interface TransactionSql {
  executeSql(text: string, values: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Sends the job of a document that is being created, and returns the id of the job. */
export type EnqueueNewDocument = (documentId: string, db?: TransactionSql) => Promise<string | null>;

export type EnqueueAfterUpdate = (db?: TransactionSql) => Promise<unknown>;

/** The collection does not exist in the workspace of the caller. */
export class CollectionNotFoundError extends Error {
  constructor(readonly collectionId: string) {
    super(`collection ${collectionId} does not exist in this workspace`);
    this.name = 'CollectionNotFoundError';
  }
}

/** The metadata object to store when `input` is applied to a row that holds `stored`. */
export function nextMetadata(
  stored: Readonly<Record<string, unknown>>,
  input: UpdateDocumentInput,
): Record<string, unknown> {
  let next: Record<string, unknown> = { ...stored };
  if (input.metadata !== undefined) next = { ...input.metadata };
  else if (input.caller_metadata !== undefined) next = replaceCallerMetadata(stored, input.caller_metadata);
  if (input.job_id !== undefined) next['job_id'] = input.job_id;
  return next;
}

export interface ListDocumentsOptions {
  readonly collection_id?: string;
}

/** Which documents a list has, and its total counts. */
export interface DocumentFilters extends ListDocumentsOptions {
  /** A page of the wiki, or anything else. */
  readonly kind?: 'page' | 'file' | undefined;
  readonly status?: Document['status'] | undefined;
  /** ISO time. The documents changed at that moment or after it. */
  readonly updated_since?: string | undefined;
  readonly owner_id?: string | undefined;
  readonly verification?: VerificationState | undefined;
}

export interface DocumentPageOptions extends DocumentFilters {
  readonly source_type?: Document['source_type'];
  readonly name?: string;
  readonly limit: number;
  /** Ignored when `after` is given. */
  readonly offset?: number;
  readonly after?: ListCursor;
}

/** Naming an owner or verifying a document says something about it, and does not change it. */
export const changesDocument = (input: UpdateDocumentInput): boolean =>
  Object.keys(input).some((field) => field !== 'owner_id' && field !== 'verification');

/** Whether a write gives the document another text. Its name and its tags are not the text. */
export const changesText = (existing: Pick<Document, 'metadata'>, next: Readonly<Record<string, unknown>>): boolean =>
  existing.metadata['raw_content'] !== next['raw_content'];

/** A verification whose date passed since the document was stored is due for review. */
function atThisMoment(document: Document): Document {
  return { ...document, verification: toVerification(nextVerification(document.verification, undefined, false)) };
}

function isInFilters(document: Document, filters: DocumentFilters): boolean {
  return (
    (filters.collection_id === undefined || document.collection_id === filters.collection_id) &&
    (filters.kind === undefined || (document.source_type === 'wiki') === (filters.kind === 'page')) &&
    (filters.status === undefined || document.status === filters.status) &&
    (filters.owner_id === undefined || document.owner_id === filters.owner_id) &&
    (filters.verification === undefined || atThisMoment(document).verification?.state === filters.verification) &&
    (filters.updated_since === undefined || Date.parse(document.updated_at) >= Date.parse(filters.updated_since))
  );
}

export interface DocumentPage {
  /** Without the text of the documents (#348). */
  readonly items: Document[];
  /** Null when there is nothing after this page. */
  readonly next_cursor: string | null;
}

/** A page out of `rows`, which hold one row more than the page when something follows it. */
export function toDocumentPage(
  rows: readonly { readonly document: Document; readonly created_at: string }[],
  limit: number,
): DocumentPage {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(({ document }) => ({ ...document, metadata: withoutText(document.metadata) })),
    next_cursor:
      rows.length > limit && last !== undefined
        ? encodeListCursor({ created_at: last.created_at, id: last.document.id })
        : null,
  };
}

/** Issue #71 — result of an optimistic compare-and-set update. */
export type UpdateIfUnchangedOutcome =
  | { readonly outcome: 'updated'; readonly document: Document }
  | { readonly outcome: 'conflict' }
  | { readonly outcome: 'not_found' };

/** The observed row state a conditional write depends on (issue #71). An absent field is not compared. */
export interface ExpectedDocumentState {
  readonly status?: DocumentStatus;
  readonly jobId?: string | null;
  readonly version?: number;
}

/** Whether a stored row is still in the state the caller observed. */
export function isExpectedState(
  row: Pick<Document, 'status' | 'version' | 'metadata'>,
  expected: ExpectedDocumentState,
): boolean {
  const jobId = typeof row.metadata['job_id'] === 'string' ? row.metadata['job_id'] : null;
  return (
    (expected.status === undefined || row.status === expected.status) &&
    (expected.jobId === undefined || jobId === expected.jobId) &&
    (expected.version === undefined || row.version === expected.version)
  );
}

/**
 * r4-api-workspace-isolation — every method takes the caller's `workspaceId`
 * first (mandatory). Cross-workspace get/update/delete resolve to
 * undefined/false (→ 404 upstream). `create` stamps `workspace_id` from the
 * param, never from the input body.
 */
export interface DocumentsRepository {
  /** With `enqueue`, the document and its job are stored together, or neither is (#347). */
  create(workspaceId: string, input: CreateDocumentInput, enqueue?: EnqueueNewDocument): Promise<Document>;
  /**
   * Whether a job will finish the ingestion of the document without help: one waits in the queue, or
   * a worker that is alive has it.
   */
  hasLiveJob(workspaceId: string, id: string): Promise<boolean>;
  get(workspaceId: string, id: string): Promise<Document | undefined>;
  /** Every document with its text. For work that needs the text of all of them, never for a list. */
  list(workspaceId: string, opts?: ListDocumentsOptions): Promise<Document[]>;
  /** One page in order of creation, without the text. */
  listPage(workspaceId: string, opts: DocumentPageOptions): Promise<DocumentPage>;
  count(workspaceId: string, filters?: DocumentFilters): Promise<number>;
  update(
    workspaceId: string,
    id: string,
    input: UpdateDocumentInput,
  ): Promise<Document | undefined>;
  /**
   * Issue #71 — optimistic compare-and-set for the re-ingest path. Writes ONLY
   * when the row still matches the observed state (`expected`); a concurrent
   * change is reported as `conflict` instead of clobbering (lost update). The
   * pg impl uses `SELECT … FOR UPDATE` so two racing callers strictly serialize
   * (exactly one `updated`, the rest `conflict`).
   */
  updateIfUnchanged(
    workspaceId: string,
    id: string,
    input: UpdateDocumentInput,
    expected: ExpectedDocumentState,
    /** Sends the jobs that go with the write, in its transaction. */
    enqueue?: EnqueueAfterUpdate,
  ): Promise<UpdateIfUnchangedOutcome>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  /** The document of a file that was sent before with this name (#546). Never a page of the wiki. */
  checkSameFile(workspaceId: string, file: SameFile): Promise<Document | undefined>;
  /**
   * F-dom-6 fix: caller-supplied idempotency_key dedupe lookup. Mirrors
   * `checkSameFile` so the handler can offer uniform 200-cached
   * semantics for BOTH dedupe axes (content-hash + idempotency_key).
   */
  checkIdempotencyKey(
    workspaceId: string,
    collection_id: string,
    idempotency_key: string,
  ): Promise<Document | undefined>;
  /**
   * F-db-2 fix: atomic DELETE-with-state-transition for EC-3 cancel race.
   * When `transitionToDeleting` is true, the implementation MUST perform
   * the status update + DELETE in a single transaction. Returns false when the
   * row doesn't exist in the caller's workspace.
   */
  deleteAtomic(
    workspaceId: string,
    id: string,
    transitionToDeleting: boolean,
  ): Promise<boolean>;
  /**
   * M11 ingest-robustness (ADR D2): external_id re-ingest lookup. Returns the
   * existing document when a row in the SAME workspace+collection already
   * carries the given `external_id` (the caller's stable document identity).
   * Scoped by `(workspaceId, collection_id)` — the update MUST NOT cross
   * tenant/collection boundaries (isolation invariant). Mirrors the
   * `checkSameFile` so the handler offers a uniform re-ingest path.
   */
  checkExternalId(
    workspaceId: string,
    collection_id: string,
    external_id: string,
  ): Promise<Document | undefined>;
  /**
   * M11 ingest-robustness (ADR D2): update a document in place on an
   * external_id re-ingest whose content changed — replace name/source/hash/
   * metadata, reset status to `pending` (re-queue), and increment `version`.
   * Mirrors llama-index `_handle_upserts` (update-if-hash-differs). Returns the
   * updated document, or undefined when the id is not in the caller's workspace.
   */
  updateWithVersionBump(
    workspaceId: string,
    id: string,
    input: CreateDocumentInput,
  ): Promise<Document | undefined>;
  /**
   * Writes fields of the metadata of the document with this `external_id` and leaves the others, without
   * indexing it again (#544). `remove` goes first. A document that already has them is not written.
   */
  describe(
    workspaceId: string,
    collectionId: string,
    externalId: string,
    change: { readonly set: Readonly<Record<string, string>>; readonly remove: readonly string[] },
  ): Promise<void>;
}

/**
 * #74: convert an illegal status transition into a REJECTED promise (parity with
 * the async PG store), or `undefined` when the write is legal / has no status
 * change. Reuses the shared `assertTransition` authority (DRY) but adapts its
 * synchronous throw to the Promise-returning in-memory contract — a
 * Promise-returning method must reject, never throw synchronously.
 */
function rejectIfIllegalTransition(
  from: DocumentStatus,
  to: DocumentStatus | undefined,
  context: string,
): Promise<never> | undefined {
  if (to === undefined) return undefined;
  try {
    assertTransition(from, to, context);
    return undefined;
  } catch (err) {
    // assertTransition only ever throws Error; the narrowing satisfies
    // @typescript-eslint/prefer-promise-reject-errors (err is `unknown` here).
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

/** Apply partial update to an existing document (CC extraction — T0.1/T1.3). */
function applyUpdate(existing: Document, input: UpdateDocumentInput): Document {
  const metadata = nextMetadata(existing.metadata, input);
  return {
    ...existing,
    name: input.name ?? existing.name,
    status: input.status ?? existing.status,
    failure: nextFailure(existing, input),
    source_uri: input.source_uri === undefined ? existing.source_uri : input.source_uri,
    sha256_hash: input.sha256_hash ?? existing.sha256_hash,
    metadata,
    owner_id: input.owner_id === undefined ? (existing.owner_id ?? null) : input.owner_id,
    verification: toVerification(
      nextVerification(existing.verification, input.verification, input.reason === undefined && changesText(existing, metadata)),
    ),
    version: input.bump_version === true ? existing.version + 1 : existing.version,
    updated_at: changesDocument(input) ? new Date().toISOString() : existing.updated_at,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Find first doc in store matching a predicate (CC extraction — T0.1/T1.3). */
function findByPredicate(
  store: Map<string, Document>,
  predicate: (d: Document) => boolean,
): Document | undefined {
  for (const doc of store.values()) {
    if (predicate(doc)) return doc;
  }
  return undefined;
}

type StoredVersion = PageVersion & EditRun;

const versionOf = (doc: Document, author: Author | null, editing_since: Date | null, reason: VersionReason | null): StoredVersion => {
  const okf = doc.metadata['okf'];
  return {
    version: doc.version,
    name: doc.name,
    author,
    reason,
    editing_since,
    created_at: doc.updated_at,
    content: typeof doc.metadata['raw_content'] === 'string' ? doc.metadata['raw_content'] : '',
    okf: okf !== null && typeof okf === 'object' ? (okf as Record<string, unknown>) : null,
  };
};

export function createInMemoryDocumentsRepository(): DocumentsRepository & PageVersionsReader {
  const store = new Map<string, Document>();
  /** By document, the oldest first. */
  const versions = new Map<string, StoredVersion[]>();

  const recordVersion = (doc: Document, author: Author | null, separate: boolean, reason: VersionReason | null = null): void => {
    if (doc.source_type !== 'wiki') return;
    const earlier = versions.get(doc.id) ?? [];
    const previous = earlier[earlier.length - 1];
    const now = new Date(doc.updated_at);
    const continued = !separate && previous !== undefined && continuesEdit(previous, author, now);
    const since = separate || previous === undefined ? null : continued ? previous.editing_since : now;
    versions.set(doc.id, [...(continued ? earlier.slice(0, -1) : earlier), versionOf(doc, author, since, reason)]);
  };

  /** Return the row only when it belongs to the caller's workspace. */
  const owned = (workspaceId: string, id: string): Document | undefined => {
    const d = store.get(id);
    return d !== undefined && d.workspace_id === workspaceId ? atThisMoment(d) : undefined;
  };

  return {
    async create(workspaceId, input, enqueue) {
      const now = new Date().toISOString();
      const id = `${ID_PREFIX}${createId()}`;
      const jobId = (await enqueue?.(id)) ?? null;
      const doc: Document = {
        id,
        workspace_id: workspaceId,
        collection_id: input.collection_id,
        status: 'pending',
        name: input.name,
        source_type: input.source_type,
        source_uri: input.source_uri ?? null,
        sha256_hash: input.sha256_hash,
        idempotency_key: input.idempotency_key ?? null,
        external_id: input.external_id ?? null,
        version: 1,
        metadata: { ...input.metadata, ...(jobId === null ? {} : { job_id: jobId }) },
        owner_id: null,
        verification: toVerification(nextVerification(undefined, undefined, false)),
        created_at: now,
        updated_at: now,
      };
      store.set(doc.id, doc);
      recordVersion(doc, input.author ?? null, false);
      return doc;
    },
    hasLiveJob(workspaceId, id) {
      return Promise.resolve(typeof owned(workspaceId, id)?.metadata['job_id'] === 'string');
    },
    get(workspaceId, id) {
      return Promise.resolve(owned(workspaceId, id));
    },
    list(workspaceId, opts) {
      const all = Array.from(store.values()).filter((d) => d.workspace_id === workspaceId);
      const filtered =
        opts?.collection_id === undefined
          ? all
          : all.filter((d) => d.collection_id === opts.collection_id);
      const sorted = filtered.sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
      );
      return Promise.resolve(sorted);
    },
    listPage(workspaceId, opts) {
      const { after } = opts;
      const matching = Array.from(store.values())
        .filter(
          (d) =>
            d.workspace_id === workspaceId &&
            isInFilters(d, opts) &&
            (opts.source_type === undefined || d.source_type === opts.source_type) &&
            (opts.name === undefined || d.name === opts.name),
        )
        .sort((a, b) => compareText(a.created_at, b.created_at) || compareText(a.id, b.id))
        .filter(
          (d) =>
            after === undefined ||
            (compareText(d.created_at, after.created_at) || compareText(d.id, after.id)) > 0,
        );
      const start = after === undefined ? (opts.offset ?? 0) : 0;
      const rows = matching
        .slice(start, start + opts.limit + 1)
        .map((document) => ({ document: atThisMoment(document), created_at: document.created_at }));
      return Promise.resolve(toDocumentPage(rows, opts.limit));
    },
    count(workspaceId, filters = {}) {
      return Promise.resolve(
        Array.from(store.values()).filter((d) => d.workspace_id === workspaceId && isInFilters(d, filters)).length,
      );
    },
    update(workspaceId, id, input) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(undefined);
      // #74: enforce the same transition validation as the PG store so the
      // in-memory double cannot be greener than production. Surface an illegal
      // transition as a REJECTED promise (parity with the async PG store), not a
      // synchronous throw from a Promise-returning method.
      const rej = rejectIfIllegalTransition(existing.status, input.status, 'InMemoryDocumentsRepository.update');
      if (rej !== undefined) return rej;
      const updated = applyUpdate(existing, input);
      store.set(id, updated);
      if (input.bump_version === true) recordVersion(updated, input.author ?? null, input.separate_version === true, input.reason ?? null);
      return Promise.resolve(updated);
    },
    async updateIfUnchanged(workspaceId, id, input, expected, enqueue) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return { outcome: 'not_found' };
      if (!isExpectedState(existing, expected)) {
        return { outcome: 'conflict' };
      }
      // #74: transition validation (parity with PG) AFTER the CAS predicate — an
      // illegal reset (e.g. deleting→pending) rejects rather than silently writing.
      const rej = rejectIfIllegalTransition(existing.status, input.status, 'InMemoryDocumentsRepository.updateIfUnchanged');
      if (rej !== undefined) return rej;
      const updated = applyUpdate(existing, input);
      store.set(id, updated);
      if (input.bump_version === true) recordVersion(updated, input.author ?? null, input.separate_version === true, input.reason ?? null);
      await enqueue?.();
      return { outcome: 'updated', document: updated };
    },
    delete(workspaceId, id) {
      if (owned(workspaceId, id) === undefined) return Promise.resolve(false);
      return Promise.resolve(store.delete(id));
    },
    checkSameFile(workspaceId, { collection_id, sha256_hash, name }) {
      if (sha256_hash === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(
          store,
          (d) =>
            d.workspace_id === workspaceId &&
            d.collection_id === collection_id &&
            d.source_type !== 'wiki' &&
            d.sha256_hash === sha256_hash &&
            d.name === name,
        ),
      );
    },
    checkIdempotencyKey(workspaceId, collection_id, idempotency_key) {
      if (idempotency_key === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(
          store,
          (d) =>
            d.workspace_id === workspaceId &&
            d.collection_id === collection_id &&
            d.idempotency_key === idempotency_key,
        ),
      );
    },
    deleteAtomic(workspaceId, id, transitionToDeleting) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(false);
      if (transitionToDeleting) {
        store.set(id, { ...existing, status: 'deleting', updated_at: new Date().toISOString() });
      }
      return Promise.resolve(store.delete(id));
    },
    checkExternalId(workspaceId, collection_id, external_id) {
      if (external_id === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(
          store,
          (d) =>
            d.workspace_id === workspaceId &&
            d.collection_id === collection_id &&
            d.external_id === external_id,
        ),
      );
    },
    describe(workspaceId, collectionId, externalId, { set, remove }) {
      const found = findByPredicate(
        store,
        (d) => d.workspace_id === workspaceId && d.collection_id === collectionId && d.external_id === externalId,
      );
      if (found !== undefined) {
        const kept = Object.entries(found.metadata).filter(([key]) => !remove.includes(key));
        store.set(found.id, { ...found, metadata: { ...Object.fromEntries(kept), ...set } });
      }
      return Promise.resolve();
    },
    updateWithVersionBump(workspaceId, id, input) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(undefined);
      const updated: Document = {
        ...existing,
        name: input.name,
        source_type: input.source_type,
        source_uri: input.source_uri ?? null,
        sha256_hash: input.sha256_hash,
        metadata: input.metadata ?? existing.metadata,
        verification: toVerification(
          nextVerification(existing.verification, undefined, changesText(existing, input.metadata ?? existing.metadata)),
        ),
        status: 'pending',
        version: existing.version + 1,
        updated_at: new Date().toISOString(),
      };
      store.set(id, updated);
      recordVersion(updated, input.author ?? null, false);
      return Promise.resolve(updated);
    },
    listVersions(workspaceId, documentId, { before, limit }) {
      if (owned(workspaceId, documentId) === undefined) return Promise.resolve([]);
      const rows = (versions.get(documentId) ?? []).filter((v) => before === undefined || v.version < before);
      return Promise.resolve(
        rows
          .reverse()
          .slice(0, limit)
          .map(({ version, name, author, reason, created_at }) => ({ version, name, author, reason, created_at })),
      );
    },
    getVersion(workspaceId, documentId, version) {
      if (owned(workspaceId, documentId) === undefined) return Promise.resolve(undefined);
      return Promise.resolve(versions.get(documentId)?.find((v) => v.version === version));
    },
  };
}

/** The reason a document has after a write: only a write of the status changes it. */
export function nextFailure(existing: Document, input: UpdateDocumentInput): DocumentFailure | null {
  if (input.status === undefined) return existing.failure ?? null;
  return input.status === 'failed' ? (input.failure ?? null) : null;
}
