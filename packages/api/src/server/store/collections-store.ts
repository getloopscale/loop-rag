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

export interface CollectionsRepository {
  create(input: CreateCollectionInput): Collection;
  get(id: string): Collection | undefined;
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
  };
}
