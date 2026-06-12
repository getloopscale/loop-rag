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

import type { DocumentStatus } from '../lib/ingest-state-machine.js';

const ID_PREFIX = 'doc_';

export interface Document {
  readonly id: string;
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

export interface DocumentsRepository {
  create(input: CreateDocumentInput): Promise<Document>;
  get(id: string): Promise<Document | undefined>;
  list(opts?: ListDocumentsOptions): Promise<Document[]>;
  update(id: string, input: UpdateDocumentInput): Promise<Document | undefined>;
  delete(id: string): Promise<boolean>;
  /**
   * D5 idempotency lookup. Returns the existing document when a row in the
   * SAME collection already has the given sha256_hash. Sentinel `''` is
   * EXCLUDED from matching (mirrors the partial unique idx
   * `documents_collection_sha256_unique WHERE sha256_hash != ''` from T1.2 —
   * legacy R1.5 ingest path inserts with default '' do NOT trigger dedupe).
   */
  checkContentHash(
    collection_id: string,
    sha256_hash: string,
  ): Promise<Document | undefined>;
  /**
   * F-dom-6 fix: caller-supplied idempotency_key dedupe lookup. Mirrors
   * `checkContentHash` shape so the handler can offer uniform 200-cached
   * semantics for BOTH dedupe axes (content-hash + idempotency_key).
   * Without this, an idempotency_key collision used to bubble out as
   * 500 instead of 200 cached.
   */
  checkIdempotencyKey(
    collection_id: string,
    idempotency_key: string,
  ): Promise<Document | undefined>;
  /**
   * F-db-2 fix: atomic DELETE-with-state-transition for EC-3 cancel race.
   * When `transitionToDeleting` is true, the implementation MUST perform
   * the status update + DELETE in a single transaction so concurrent
   * DELETEs cannot race past each other or interleave with worker
   * checkpoint writes. Returns false when the row doesn't exist.
   *
   * The handler decides whether to transition based on `isCancellable`;
   * the repo just executes atomically.
   */
  deleteAtomic(id: string, transitionToDeleting: boolean): Promise<boolean>;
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

  return {
    create(input) {
      const now = new Date().toISOString();
      const doc: Document = {
        id: `${ID_PREFIX}${createId()}`,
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
    get(id) {
      return Promise.resolve(store.get(id));
    },
    list(opts) {
      const all = Array.from(store.values());
      const filtered =
        opts?.collection_id === undefined
          ? all
          : all.filter((d) => d.collection_id === opts.collection_id);
      const sorted = filtered.sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
      );
      return Promise.resolve(sorted);
    },
    update(id, input) {
      const existing = store.get(id);
      if (existing === undefined) return Promise.resolve(undefined);
      const updated = applyUpdate(existing, input);
      store.set(id, updated);
      return Promise.resolve(updated);
    },
    delete(id) {
      return Promise.resolve(store.delete(id));
    },
    checkContentHash(collection_id, sha256_hash) {
      if (sha256_hash === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(store, (d) => d.collection_id === collection_id && d.sha256_hash === sha256_hash),
      );
    },
    checkIdempotencyKey(collection_id, idempotency_key) {
      if (idempotency_key === '') return Promise.resolve(undefined);
      return Promise.resolve(
        findByPredicate(store, (d) => d.collection_id === collection_id && d.idempotency_key === idempotency_key),
      );
    },
    deleteAtomic(id, transitionToDeleting) {
      const existing = store.get(id);
      if (existing === undefined) return Promise.resolve(false);
      if (transitionToDeleting) {
        store.set(id, { ...existing, status: 'deleting', updated_at: new Date().toISOString() });
      }
      return Promise.resolve(store.delete(id));
    },
  };
}
