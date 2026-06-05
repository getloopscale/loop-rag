/**
 * Slice-mínimo Postgres-backed collections store.
 *
 * Implements `CollectionsRepository` against the `collections` table defined
 * in `@usetheo/rag/vectorstore` (schema R0.2). DIP wiring: injected by
 * `createApp({pool})` in `packages/api/src/server/app.ts` when a `pg.Pool`
 * is present; otherwise the in-memory sibling is used.
 *
 * ## Slice-mínimo HTTP shape vs DB schema (ADR D5)
 *
 * The HTTP contract exposes `{id, name, metadata, created_at}`. The R0.2
 * schema is richer (description, is_default, context_aware,
 * metadata_schema, pages_*_limit_*, limit_exceeded_at, updated_at).
 *
 * The collections table has NO `metadata` column — only `metadata_schema`
 * (jsonb, NULLABLE). The slice-mínimo `metadata` field aliases to that
 * column pragmatically until a future slice either adds a real `metadata`
 * column to the schema or removes `metadata` from the HTTP contract.
 *
 * Mapping:
 * - INSERT: `metadata_schema = input.metadata ?? null`
 * - SELECT alias: `metadata: row.metadata_schema ?? {}`
 *
 * Extra columns receive safe defaults at INSERT:
 * - `description = null`
 * - `is_default = false` (DB default)
 * - `context_aware = false` (DB default)
 * - `pages_*_limit_* = null`
 * - `limit_exceeded_at = null`
 * - `updated_at = now()` (DB default)
 *
 * ## Synthetic name (ADR D9 + EC-2)
 *
 * The schema requires `name NOT NULL UNIQUE`. The slice-mínimo HTTP API
 * accepts `name: null` and unbounded duplicates (cuid2 IDs are unique).
 * To reconcile, on INSERT we synthesize `unnamed-${id.slice(-8)}` when
 * `input.name == null`. On SELECT, `_mapRow` reverses the synthesis with
 * an EXACT match against `'unnamed-' + row.id.slice(-8)` — never a prefix
 * check. This keeps legitimate names like `unnamed-foo` intact and
 * preserves the bidirectional contract.
 */
import { createId } from '@paralleldrive/cuid2';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { collections } from '@usetheo/rag/vectorstore';

import type {
  Collection,
  CollectionsRepository,
  CreateCollectionInput,
  UpdateCollectionInput,
} from './collections-store.js';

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
    // EC-2: exact-match reversal only — `unnamed-foo` legitimate names preserved
    name: row.name === syntheticForId ? null : row.name,
    metadata: (row.metadata_schema as Record<string, unknown> | null) ?? {},
    created_at: row.created_at.toISOString(),
  };
}

export function createPostgresCollectionsRepository(pool: Pool): CollectionsRepository {
  const db = drizzle(pool);

  return {
    async create(input: CreateCollectionInput): Promise<Collection> {
      const id = `${ID_PREFIX}${createId()}`;
      const nameOrSynthetic = typeof input.name === 'string' ? input.name : _synthesizeName(id);
      const metadataValue = (input.metadata ?? null) as unknown;

      const [row] = await db
        .insert(collections)
        .values({
          id,
          name: nameOrSynthetic,
          metadata_schema: metadataValue as CollectionRow['metadata_schema'],
        })
        .returning();

      if (row === undefined) {
        throw new Error('PostgresCollectionsRepository.create: INSERT returned no row');
      }
      return _mapRow(row);
    },

    async get(id: string): Promise<Collection | undefined> {
      const rows = await db.select().from(collections).where(eq(collections.id, id)).limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async list(): Promise<Collection[]> {
      const rows = await db.select().from(collections).orderBy(asc(collections.created_at));
      return rows.map(_mapRow);
    },

    async update(id: string, input: UpdateCollectionInput): Promise<Collection | undefined> {
      // H1 absorbed (F-arch-4 / F-dom-db-4 / F-wire-2): wrap SELECT+UPDATE
      // in a transaction with row-level lock so concurrent PATCH calls
      // serialize on the same row instead of racing into a lost-update.
      // SELECT FOR UPDATE acquires a row-level lock until COMMIT/ROLLBACK.
      return db.transaction(async (tx) => {
        const existing = await tx
          .select()
          .from(collections)
          .where(eq(collections.id, id))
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
          input.metadata === undefined
            ? existingRow.metadata_schema
            : ((input.metadata ?? null) as CollectionRow['metadata_schema']);

        const [updated] = await tx
          .update(collections)
          .set({
            name: nextName,
            metadata_schema: nextMetadata,
            updated_at: new Date(),
          })
          .where(eq(collections.id, id))
          .returning();

        if (updated === undefined) return undefined;
        return _mapRow(updated);
      });
    },

    async delete(id: string): Promise<boolean> {
      const deleted = await db
        .delete(collections)
        .where(eq(collections.id, id))
        .returning({ id: collections.id });
      return deleted.length > 0;
    },
  };
}
