/**
 * Minimal-slice Postgres-backed collections store.
 *
 * Implements `CollectionsRepository` against the `collections` table defined
 * in `looprag-core/vectorstore` (schema R0.2). DIP wiring: injected by
 * `createApp({pool})` in `packages/api/src/server/app.ts` when a `pg.Pool`
 * is present; otherwise the in-memory sibling is used.
 *
 * ## Minimal-slice HTTP shape vs DB schema (ADR D5)
 *
 * The HTTP contract exposes `{id, name, description, metadata, created_at}`. The R0.2
 * schema is richer (is_default, context_aware,
 * metadata_schema, pages_*_limit_*, limit_exceeded_at, updated_at).
 *
 * The collections table has NO `metadata` column — only `metadata_schema`
 * (jsonb, NULLABLE). The minimal-slice `metadata` field aliases to that
 * column pragmatically until a future slice either adds a real `metadata`
 * column to the schema or removes `metadata` from the HTTP contract.
 *
 * Mapping:
 * - INSERT: `metadata_schema = input.metadata ?? null`
 * - SELECT alias: `metadata: row.metadata_schema ?? {}`
 *
 * Extra columns receive safe defaults at INSERT:
 * - `is_default = false` (DB default)
 * - `context_aware = false` (DB default)
 * - `pages_*_limit_* = null`
 * - `limit_exceeded_at = null`
 * - `updated_at = now()` (DB default)
 *
 * ## Synthetic name (ADR D9 + EC-2)
 *
 * The schema requires `name NOT NULL UNIQUE`. The minimal-slice HTTP API
 * accepts `name: null` and unbounded duplicates (cuid2 IDs are unique).
 * To reconcile, on INSERT we synthesize `unnamed-${id.slice(-8)}` when
 * `input.name == null`. On SELECT, `_mapRow` reverses the synthesis with
 * an EXACT match against `'unnamed-' + row.id.slice(-8)` — never a prefix
 * check. This keeps legitimate names like `unnamed-foo` intact and
 * preserves the bidirectional contract.
 */
import { createId } from '@paralleldrive/cuid2';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { collections } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import type {
  Collection,
  CollectionsRepository,
  CreateCollectionInput,
  ListCollectionsOptions,
  UpdateCollectionInput,
} from './collections-store.js';
import { encodeListCursor } from './list-cursor.js';

const ID_PREFIX = 'col_';

type CollectionRow = typeof collections.$inferSelect;

/**
 * H2/H4 absorbed: helpers exported with `_` prefix to signal
 * "internal API — exported for direct test access without mocking
 * Drizzle". Consumers SHOULD use the factory `createPostgresCollectionsRepository`;
 * direct access is reserved for unit tests of pure-function invariants
 * (e.g., the EC-2 synthetic-name exact-match contract).
 */
export function _synthesizeName(id: string): string {
  return `unnamed-${id.slice(-8)}`;
}

export function _mapRow(row: CollectionRow): Collection {
  const syntheticForId = _synthesizeName(row.id);
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    // EC-2: exact-match reversal only — `unnamed-foo` legitimate names preserved
    name: row.name === syntheticForId ? null : row.name,
    description: row.description,
    metadata: (row.metadata_schema as Record<string, unknown> | null) ?? {},
    created_at: row.created_at.toISOString(),
    // M9 — surfaced so the answer/retrieval cache key can include it.
    cache_epoch: row.cache_epoch,
  };
}

/** A cursor cut to the milliseconds of a Date would skip or repeat rows. */
const MICROSECONDS = sql<string>`to_char(${collections.created_at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Not in the trash (#345). `delete` leaves it out, to remove a collection from there too. */
const LIVE = isNull(collections.deleted_at);

/**
 * Makes the cached answers of a collection unreachable. Every store calls it in the transaction that
 * changes a passage or a document, so an answer never outlives the text it came from.
 */
export async function bumpCacheEpoch(db: Pick<NodePgDatabase, 'update'>, workspaceId: string, id: string): Promise<void> {
  await db
    .update(collections)
    .set({ cache_epoch: sql`${collections.cache_epoch} + 1` })
    .where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId)));
}

export function createPostgresCollectionsRepository(pool: Pool): CollectionsRepository {
  const db = drizzle(pool);

  return {
    async create(workspaceId: string, input: CreateCollectionInput): Promise<Collection> {
      const id = `${ID_PREFIX}${createId()}`;
      const nameOrSynthetic = typeof input.name === 'string' ? input.name : _synthesizeName(id);

      const [row] = await db
        .insert(collections)
        .values({
          id,
          // r4-api-workspace-isolation: stamp the owning workspace from the
          // Principal — never from the request body.
          workspace_id: workspaceId,
          name: nameOrSynthetic,
          description: input.description ?? null,
          metadata_schema: input.metadata ?? null,
        })
        .returning();

      if (row === undefined) {
        throw new Error('PostgresCollectionsRepository.create: INSERT returned no row');
      }
      return _mapRow(row);
    },

    async get(workspaceId: string, id: string): Promise<Collection | undefined> {
      const rows = await db
        .select()
        .from(collections)
        .where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId), LIVE))
        .limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async list(workspaceId: string, opts?: ListCollectionsOptions): Promise<Collection[]> {
      // Issue #110: newest-first + LIMIT/OFFSET pushed into SQL so a large workspace
      // does not load every collection into memory on each list, and a freshly-created
      // collection is always on page 1.
      //
      // The `id` tie-break is NOT cosmetic. Two rows with the same `created_at` have no
      // defined order in Postgres, and the order can CHANGE between two identical queries. With
      // LIMIT/OFFSET this makes the same item appear on two pages while another appears
      // on none: the client pages through the list and loses records, with no error at all.
      // `id` is unique, so the total order becomes deterministic.
      const base = db
        .select()
        .from(collections)
        .where(and(eq(collections.workspace_id, workspaceId), LIVE))
        .orderBy(desc(collections.created_at), desc(collections.id));
      const offset = opts?.offset ?? 0;
      const rows =
        opts?.limit === undefined
          ? await (offset > 0 ? base.offset(offset) : base)
          : await base.limit(opts.limit).offset(offset);
      return rows.map(_mapRow);
    },

    async listPage(workspaceId, { limit, offset = 0, after }) {
      const rows = await db
        .select({ row: collections, created_at: MICROSECONDS })
        .from(collections)
        .where(
          and(
            eq(collections.workspace_id, workspaceId),
            LIVE,
            after === undefined
              ? undefined
              : sql`(${collections.created_at}, ${collections.id}) < (${after.created_at}::timestamptz, ${after.id})`,
          ),
        )
        .orderBy(desc(collections.created_at), desc(collections.id))
        .limit(limit + 1)
        .offset(after === undefined ? offset : 0);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: page.map(({ row }) => _mapRow(row)),
        next_cursor:
          last !== undefined && rows.length > limit
            ? encodeListCursor({ created_at: last.created_at, id: last.row.id })
            : null,
      };
    },

    async count(workspaceId: string): Promise<number> {
      const rows = await db
        .select({ n: count() })
        .from(collections)
        .where(and(eq(collections.workspace_id, workspaceId), LIVE));
      return rows[0]?.n ?? 0;
    },

    async update(
      workspaceId: string,
      id: string,
      input: UpdateCollectionInput,
    ): Promise<Collection | undefined> {
      // H1 absorbed (F-arch-4 / F-dom-db-4 / F-wire-2): wrap SELECT+UPDATE
      // in a transaction with row-level lock so concurrent PATCH calls
      // serialize on the same row instead of racing into a lost-update.
      // SELECT FOR UPDATE acquires a row-level lock until COMMIT/ROLLBACK.
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(collections)
          .where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId), LIVE))
          .for('update')
          .limit(1);
        const existingRow = existing[0];
        if (existingRow === undefined) return undefined;

        const nextName =
          input.name === undefined
            ? existingRow.name
            : typeof input.name === 'string'
              ? input.name
              : _synthesizeName(id);
        const nextMetadata =
          input.metadata === undefined ? existingRow.metadata_schema : input.metadata ?? null;

        const [updated] = await tx
          .update(collections)
          .set({
            name: nextName,
            description: input.description === undefined ? existingRow.description : input.description,
            metadata_schema: nextMetadata,
            updated_at: new Date(),
          })
          .where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId), LIVE))
          .returning();

        if (updated === undefined) return undefined;
        return _mapRow(updated);
      });
    },

    async delete(workspaceId: string, id: string): Promise<boolean> {
      const deleted = await db
        .delete(collections)
        .where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId)))
        .returning({ id: collections.id });
      return deleted.length > 0;
    },

    async bumpCacheEpoch(workspaceId: string, id: string): Promise<void> {
      // DB-side atomic increment (race-safe — two concurrent bumps both land,
      // no read-modify-write in app code). EC: scoped to the owning workspace.
      await bumpCacheEpoch(db, workspaceId, id);
    },
  };
}
