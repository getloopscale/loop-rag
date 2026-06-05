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

export interface CollectionsRepository {
  create(input: CreateCollectionInput): Collection;
  get(id: string): Collection | undefined;
  list(): Collection[];
  update(id: string, input: UpdateCollectionInput): Collection | undefined;
  delete(id: string): boolean;
}

export function createInMemoryCollectionsRepository(): CollectionsRepository {
  const store = new Map<string, Collection>();

  return {
    create(input) {
      const collection: Collection = {
        id: `${ID_PREFIX}${createId()}`,
        name: typeof input.name === 'string' ? input.name : null,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
      };
      store.set(collection.id, collection);
      return collection;
    },
    get(id) {
      return store.get(id);
    },
    list() {
      // Stable order by created_at ASC for deterministic clients.
      return Array.from(store.values()).sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
      );
    },
    update(id, input) {
      const existing = store.get(id);
      if (existing === undefined) return undefined;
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
      return updated;
    },
    delete(id) {
      return store.delete(id);
    },
  };
}
