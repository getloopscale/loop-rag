/**
 * Slice-mínimo in-memory collections store.
 *
 * Per ADR D1 (R4.1 plan): the API layer owns the HTTP contract; real
 * persistence lands behind a `CollectionsRepository` interface in the
 * R4.1.x-postgres slice. Until then, an in-process `Map` keeps the
 * gate `POST /v1/collections returns 201 + id:col_*` end-to-end
 * provable without dragging Drizzle, Postgres, or migrations into
 * the slice mínimo.
 */
import { createId } from '@paralleldrive/cuid2';

const ID_PREFIX = 'col_';

export interface Collection {
  readonly id: string;
  readonly name: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly created_at: string;
}

export interface CreateCollectionInput {
  readonly name?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface UpdateCollectionInput {
  readonly name?: string | null;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Repository contract — async to support Postgres (drizzle/pg are Promise-based).
 * The in-memory impl wraps its synchronous Map operations in resolved Promises;
 * the Postgres sibling (`collections-store-pg.ts`) genuinely awaits I/O.
 *
 * The interface became async in R4.1.2 to admit the Postgres implementation;
 * the contract HTTP shape is unchanged because handler `await`s every call.
 */
export interface CollectionsRepository {
  create(input: CreateCollectionInput): Promise<Collection>;
  get(id: string): Promise<Collection | undefined>;
  list(): Promise<Collection[]>;
  update(id: string, input: UpdateCollectionInput): Promise<Collection | undefined>;
  delete(id: string): Promise<boolean>;
}

export function createInMemoryCollectionsRepository(): CollectionsRepository {
  const store = new Map<string, Collection>();

  // F-arch-7 absorbed: in-memory impl methods don't `await` because Map ops
  // are sync. We return resolved Promises explicitly to satisfy the async
  // interface contract without faking awaits — honest about the sync nature.
  return {
    create(input) {
      const collection: Collection = {
        id: `${ID_PREFIX}${createId()}`,
        name: typeof input.name === 'string' ? input.name : null,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      };
      store.set(collection.id, collection);
      return Promise.resolve(collection);
    },
    get(id) {
      return Promise.resolve(store.get(id));
    },
    list() {
      // Stable order by created_at ASC for deterministic clients.
      const sorted = Array.from(store.values()).sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
      );
      return Promise.resolve(sorted);
    },
    update(id, input) {
      const existing = store.get(id);
      if (existing === undefined) return Promise.resolve(undefined);
      // Partial update: undefined fields preserve existing values; explicit
      // null on name clears it. Metadata fully REPLACES (not merged) when
      // provided — keeps slice-mínimo semantics simple; deep-merge can land
      // when the lib's full schema does in R4.1.2.
      const updated: Collection = {
        ...existing,
        name: input.name === undefined ? existing.name : input.name,
        metadata: input.metadata === undefined ? existing.metadata : input.metadata,
      };
      store.set(id, updated);
      return Promise.resolve(updated);
    },
    delete(id) {
      return Promise.resolve(store.delete(id));
    },
  };
}
