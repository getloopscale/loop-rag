/**
 * Minimal-slice in-memory collections store.
 *
 * Per ADR D1 (R4.1 plan): the API layer owns the HTTP contract; real
 * persistence lands behind a `CollectionsRepository` interface in the
 * R4.1.x-postgres slice. Until then, an in-process `Map` keeps the
 * gate `POST /v1/collections returns 201 + id:col_*` end-to-end
 * provable without dragging Drizzle, Postgres, or migrations into
 * the minimal slice.
 */
import { createId } from '@paralleldrive/cuid2';
import { encodeListCursor, type ListCursor } from './list-cursor.js';

const ID_PREFIX = 'col_';

export interface Collection {
  readonly id: string;
  /** r4-api-workspace-isolation — owning workspace (tenant boundary). */
  readonly workspace_id: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly created_at: string;
  /** M9 caching layer — monotonic cache invalidation epoch (default 0). Part
   * of the answer/retrieval cache key; bumped on every corpus mutation. */
  readonly cache_epoch: number;
}

export interface CreateCollectionInput {
  readonly name?: string | null;
  readonly description?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface UpdateCollectionInput {
  readonly name?: string | null;
  readonly description?: string | null;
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
/**
 * Repository contract — r4-api-workspace-isolation: every method takes the
 * caller's `workspaceId` as its first parameter (mandatory). A missing argument
 * is a TS compile error, turning "forgot the tenant filter" into a build failure
 * instead of a silent cross-tenant leak. `get`/`update`/`delete` resolve to
 * undefined/false when the id belongs to a different workspace (→ 404 upstream).
 */
/** Pagination options for `list` (issue #110). Absent → all rows (newest-first). */
export interface ListCollectionsOptions {
  readonly limit?: number;
  /** Ignored when `after` is given. */
  readonly offset?: number;
  /** Only the collections after this one. */
  readonly after?: ListCursor;
}

export interface CollectionPage {
  readonly items: Collection[];
  /** Null when there is nothing after this page. */
  readonly next_cursor: string | null;
}

export interface CollectionsRepository {
  create(workspaceId: string, input: CreateCollectionInput): Promise<Collection>;
  get(workspaceId: string, id: string): Promise<Collection | undefined>;
  /**
   * List the workspace's collections, newest-first (created_at DESC — issue #110,
   * so a freshly-created collection is always visible on page 1). When `opts`
   * carries a `limit`/`offset`, the pagination is applied at the storage layer
   * (SQL LIMIT/OFFSET) rather than by loading every row into memory.
   */
  list(workspaceId: string, opts?: ListCollectionsOptions): Promise<Collection[]>;
  /** One page of `list`, with the cursor of the next one. It does not skip or repeat when others change. */
  listPage(workspaceId: string, opts: ListCollectionsOptions & { readonly limit: number }): Promise<CollectionPage>;
  /** Total collection count for the workspace (for X-Total-Count alongside a paged `list`). */
  count(workspaceId: string): Promise<number>;
  update(
    workspaceId: string,
    id: string,
    input: UpdateCollectionInput,
  ): Promise<Collection | undefined>;
  delete(workspaceId: string, id: string): Promise<boolean>;
  /** M9 — atomically increment the collection's `cache_epoch` (invalidates all
   * prior cached answers/retrievals for it). Fail-soft at call sites: a bump
   * failure must never break the mutation that triggered it. No-op when the id
   * is not owned by the workspace. */
  bumpCacheEpoch(workspaceId: string, id: string): Promise<void>;
}

export function createInMemoryCollectionsRepository(): CollectionsRepository {
  const store = new Map<string, Collection>();

  /** Return the row only when it belongs to the caller's workspace. */
  const owned = (workspaceId: string, id: string): Collection | undefined => {
    const c = store.get(id);
    return c !== undefined && c.workspace_id === workspaceId ? c : undefined;
  };

  // F-arch-7 absorbed: in-memory impl methods don't `await` because Map ops
  // are sync. We return resolved Promises explicitly to satisfy the async
  // interface contract without faking awaits — honest about the sync nature.
  return {
    create(workspaceId, input) {
      const collection: Collection = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        name: typeof input.name === 'string' ? input.name : null,
        description: input.description ?? null,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
        cache_epoch: 0,
      };
      store.set(collection.id, collection);
      return Promise.resolve(collection);
    },
    get(workspaceId, id) {
      return Promise.resolve(owned(workspaceId, id));
    },
    list(workspaceId, opts) {
      // Issue #110: newest-first (created_at DESC) so a freshly-created collection
      // is always on page 1; scoped to ws. Optional limit/offset mirror the SQL page.
      const sorted = Array.from(store.values())
        .filter((c) => c.workspace_id === workspaceId)
        // `.reverse()` BEFORE the sort settles a tie in favour of the most recent. The Map keeps
        // insertion order and `Array.sort` is stable (ES2019+), so items with the same
        // `created_at` keep the order in which they arrived here: reversed, that is, newest-first.
        // Without it, three POSTs within the same millisecond (the precision of `new Date()`) come out
        // in creation order, breaking the #110 contract exactly when the machine is fast.
        .reverse()
        .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
      const offset = opts?.offset ?? 0;
      const page = opts?.limit === undefined ? sorted.slice(offset) : sorted.slice(offset, offset + opts.limit);
      return Promise.resolve(page);
    },
    async listPage(workspaceId, { limit, offset = 0, after }) {
      const all = await this.list(workspaceId);
      const start = after === undefined ? offset : all.findIndex((item) => item.id === after.id) + 1;
      const items = all.slice(start, start + limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor: last !== undefined && start + limit < all.length ? encodeListCursor(last) : null,
      };
    },
    count(workspaceId) {
      let n = 0;
      for (const c of store.values()) if (c.workspace_id === workspaceId) n += 1;
      return Promise.resolve(n);
    },
    update(workspaceId, id, input) {
      const existing = owned(workspaceId, id);
      if (existing === undefined) return Promise.resolve(undefined);
      // Partial update: undefined fields preserve existing values; explicit
      // null on name clears it. Metadata fully REPLACES (not merged) when
      // provided: keeps minimal-slice semantics simple.
      const updated: Collection = {
        ...existing,
        name: input.name === undefined ? existing.name : input.name,
        description: input.description === undefined ? existing.description : input.description,
        metadata: input.metadata === undefined ? existing.metadata : input.metadata,
      };
      store.set(id, updated);
      return Promise.resolve(updated);
    },
    delete(workspaceId, id) {
      if (owned(workspaceId, id) === undefined) return Promise.resolve(false);
      return Promise.resolve(store.delete(id));
    },
    bumpCacheEpoch(workspaceId, id) {
      const existing = owned(workspaceId, id);
      if (existing !== undefined) {
        store.set(id, { ...existing, cache_epoch: existing.cache_epoch + 1 });
      }
      return Promise.resolve();
    },
  };
}
