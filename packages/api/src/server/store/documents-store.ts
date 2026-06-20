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
 *   by checkContentHash for the D5 race-recovery path in T4.2 handler)
 * @see schema collections.id → documents.collection_id FK cascade (R0.2)
 * @see T1.2 (sha256_hash + idempotency_key columns + partial unique idxs)
 */
import { createId } from '@paralleldrive/cuid2';

import type { DocumentStatus } from '../ingest/ingest-state-machine.js';

const ID_PREFIX = 'doc_';

export interface Document {
  readonly id: string;
  /** r4-api-workspace-isolation — owning workspace (denormalized from collection). */
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly status: DocumentStatus;
  readonly name: string;
  readonly source_type: 'raw' | 'url';
  readonly source_uri: string | null;
  readonly sha256_hash: string;
  readonly idempotency_key: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateDocumentInput {
  readonly collection_id: string;
  readonly name: string;
  readonly source_type: 'raw' | 'url';
  readonly source_uri?: string | null;
  readonly sha256_hash: string;
  readonly idempotency_key?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface UpdateDocumentInput {
  readonly name?: string;
  readonly status?: DocumentStatus;
  readonly source_uri?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface ListDocumentsOptions {
  readonly collection_id?: string;
}

/**
 * r4-api-workspace-isolation — every method takes the caller's `workspaceId`
 * first (mandatory). Cross-workspace get/update/delete resolve to
 * undefined/false (→ 404 upstream). `create` stamps `workspace_id` from the
 * param, never from the input body.
 */
export interface DocumentsRepository {
  create(workspaceId: string, input: CreateDocumentInput): Promise<Document>;
  get(workspaceId: string, id: string): Promise<Document | undefined>;
  list(workspaceId: string, opts?: ListDocumentsOptions): Promise<Document[]>;
  update(
    workspaceId: string,
    id: string,
    input: UpdateDocumentInput,
  ): Promise<Document | undefined>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  /**
   * D5 idempotency lookup. Returns the existing document when a row in the
   * SAME workspace+collection already has the given sha256_hash. Sentinel `''`
   * is EXCLUDED from matching (mirrors the partial unique idx
   * `documents_collection_sha256_unique WHERE sha256_hash != ''` from T1.2 —
   * legacy R1.5 ingest path inserts with default '' do NOT trigger dedupe).
   */
  checkContentHash(
    workspaceId: string,
    collection_id: string,
    sha256_hash: string,
  ): Promise<Document | undefined>;
  /**
   * F-dom-6 fix: caller-supplied idempotency_key dedupe lookup. Mirrors
   * `checkContentHash` shape so the handler can offer uniform 200-cached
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
}

/** Apply partial update to an existing document (CC extraction — T0.1/T1.3). */
function applyUpdate(existing: Document, input: UpdateDocumentInput): Document {
  return {
    ...existing,
    name: input.name ?? existing.name,
    status: input.status ?? existing.status,
    source_uri: input.source_uri === undefined ? existing.source_uri : input.source_uri,
    metadata: input.metadata ?? existing.metadata,
    updated_at: new Date().toISOString(),
  };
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

export function createInMemoryDocumentsRepository(): DocumentsRepository {
  const store = new Map<string, Document>();

  /** Return the row only when it belongs to the caller's workspace. */
  const owned = (workspaceId: string, id: string): Document | undefined => {
    const d = store.get(id);
    return d !== undefined && d.workspace_id === workspaceId ? d : undefined;
  };

  return {
    create(workspaceId, input) {
      const now = new Date().toISOString();
      const doc: Document = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        collection_id: input.collection_id,
        status: 'pending',
        name: input.name,
        source_type: input.source_type,
        source_uri: input.source_uri ?? null,
        sha256_hash: input.sha256_hash,
        idempotency_key: input.idempotency_key ?? null,
        metadata: input.metadata ?? {},
        created_at: now,
        updated_at: now,
      };
      store.set(doc.id, doc);
      return Promise.resolve(doc);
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
    update(workspaceId, id, input) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(undefined);
      const updated = applyUpdate(existing, input);
      store.set(id, updated);
      return Promise.resolve(updated);
    },
    delete(workspaceId, id) {
      if (owned(workspaceId, id) === undefined) return Promise.resolve(false);
      return Promise.resolve(store.delete(id));
    },
    checkContentHash(workspaceId, collection_id, sha256_hash) {
      if (sha256_hash === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(
          store,
          (d) =>
            d.workspace_id === workspaceId &&
            d.collection_id === collection_id &&
            d.sha256_hash === sha256_hash,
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
  };
}
