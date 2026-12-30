/**
 * The trash (#345). A deleted page, or a deleted collection with its documents, keeps its rows with
 * the time of the deletion, and every other read leaves them out. The worker removes them for good
 * after `TRASH_DAYS`.
 *
 * The documents of a collection carry the exact time of its deletion. That tells them from the pages
 * deleted before it, which stay in the trash when the collection comes back. They go and come back together,
 * also those that the person who asks cannot read (#380).
 */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { EVERY_READER, withWorkspaceScope } from 'looprag-core/tenant-isolation';
import type { Pool } from 'pg';

import { _synthesizeName } from './collections-store-pg.js';
import { type Limits, limitsFromEnv, withinLimits } from './workspace-usage.js';

export const TRASH_DAYS = 30;

export interface TrashItem {
  readonly id: string;
  readonly kind: 'page' | 'collection';
  /** Null for a collection that has no name. */
  readonly name: string | null;
  /** Where a page was. Null for a collection. */
  readonly collection_id: string | null;
  readonly deleted_at: string;
  /** When it is removed for good. */
  readonly expires_at: string;
}

export type RestoreOutcome =
  /** `unindexed`: the documents whose passages were not ready when they were deleted. */
  | { readonly outcome: 'restored'; readonly item: TrashItem; readonly unindexed: readonly string[] }
  | { readonly outcome: 'not_found' }
  /** The page was in a collection that is in the trash itself. */
  | { readonly outcome: 'collection_deleted'; readonly collection_id: string }
  /** Another collection took the name. */
  | { readonly outcome: 'name_taken'; readonly name: string };

export interface TrashRepository {
  deletePage(workspaceId: string, id: string): Promise<boolean>;
  deleteCollection(workspaceId: string, id: string): Promise<boolean>;
  /** What was deleted, the last first. A document that went with its collection is not an item. */
  list(workspaceId: string, page: { readonly limit: number; readonly offset: number }): Promise<TrashItem[]>;
  restore(workspaceId: string, id: string): Promise<RestoreOutcome>;
  /** Removes an item for good. False when it is not in the trash. */
  remove(workspaceId: string, id: string): Promise<boolean>;
}

interface ItemRow extends Record<string, unknown> {
  readonly id: string;
  readonly kind: TrashItem['kind'];
  readonly name: string;
  readonly collection_id: string | null;
  readonly deleted_at: Date | string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function toItem(row: ItemRow): TrashItem {
  const deletedAt = new Date(row.deleted_at);
  return {
    id: row.id,
    kind: row.kind,
    name: row.kind === 'collection' && row.name === _synthesizeName(row.id) ? null : row.name,
    collection_id: row.collection_id,
    deleted_at: deletedAt.toISOString(),
    expires_at: new Date(deletedAt.getTime() + TRASH_DAYS * DAY_MS).toISOString(),
  };
}

/** Back from the trash. A document that was not indexed yet waits for a new job, not for the one it had. */
const RESTORED = sql`
  deleted_at = NULL,
  status = CASE WHEN status IN ('ready', 'failed') THEN status ELSE 'pending' END,
  ingest_job_id = CASE WHEN status IN ('ready', 'failed') THEN ingest_job_id END,
  metadata = CASE WHEN status IN ('ready', 'failed') THEN metadata ELSE metadata - 'job_id' END`;

export function createPostgresTrashRepository(pool: Pool, limits: Limits = limitsFromEnv(process.env)): TrashRepository {
  const db = drizzle(pool);

  return {
    async deletePage(workspaceId, id) {
      // Without the idempotency key: a repeated create would otherwise find a page nobody can see.
      const { rowCount } = await db.execute(sql`
        UPDATE documents SET deleted_at = now(), idempotency_key = NULL
         WHERE workspace_id = ${workspaceId} AND id = ${id} AND source_type = 'wiki' AND deleted_at IS NULL`);
      return rowCount === 1;
    },

    async deleteCollection(workspaceId, id) {
      const deleteAll = () => db.transaction(async (tx) => {
        // First, because a document being created holds a lock on it until it is in.
        const { rowCount } = await tx.execute(sql`
          UPDATE collections SET deleted_at = now(), cache_epoch = cache_epoch + 1
           WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NULL`);
        if (rowCount !== 1) return false;
        await tx.execute(sql`
          UPDATE documents SET deleted_at = now()
           WHERE workspace_id = ${workspaceId} AND collection_id = ${id} AND deleted_at IS NULL`);
        return true;
      });
      return withWorkspaceScope(workspaceId, deleteAll, EVERY_READER);
    },

    async list(workspaceId, { limit, offset }) {
      const { rows } = await db.execute<ItemRow>(sql`
        SELECT id, 'collection' AS kind, name, NULL AS collection_id, deleted_at
          FROM collections
         WHERE workspace_id = ${workspaceId} AND deleted_at IS NOT NULL
        UNION ALL
        SELECT d.id, 'page', d.name, d.collection_id, d.deleted_at
          FROM documents d
          JOIN collections c ON c.id = d.collection_id
         WHERE d.workspace_id = ${workspaceId} AND d.deleted_at IS NOT NULL
           AND c.deleted_at IS DISTINCT FROM d.deleted_at
         ORDER BY deleted_at DESC, id
         LIMIT ${limit} OFFSET ${offset}`);
      return rows.map(toItem);
    },

    async restore(workspaceId, id) {
      const restore = async (tx: Pick<typeof db, 'execute'>): Promise<RestoreOutcome> => {
        const collection = await tx.execute<ItemRow & { taken: boolean; deleted_exactly: string }>(sql`
          SELECT c.id, 'collection' AS kind, c.name, NULL AS collection_id, c.deleted_at,
                 c.deleted_at::text AS deleted_exactly,
                 EXISTS (SELECT 1 FROM collections o
                          WHERE o.workspace_id = c.workspace_id AND o.name = c.name AND o.deleted_at IS NULL) AS taken
            FROM collections c
           WHERE c.workspace_id = ${workspaceId} AND c.id = ${id} AND c.deleted_at IS NOT NULL
             FOR UPDATE OF c`);
        const [found] = collection.rows;
        if (found !== undefined) {
          if (found.taken) return { outcome: 'name_taken', name: found.name };
          await tx.execute(sql`
            UPDATE collections SET deleted_at = NULL, cache_epoch = cache_epoch + 1
             WHERE workspace_id = ${workspaceId} AND id = ${id}`);
          // The time as text: a Date has no microseconds, and would match none of them.
          const { rows } = await tx.execute<{ id: string; status: string }>(sql`
            UPDATE documents SET ${RESTORED}
             WHERE workspace_id = ${workspaceId} AND collection_id = ${id}
               AND deleted_at = ${found.deleted_exactly}::timestamptz
            RETURNING id, status`);
          return { outcome: 'restored', item: toItem(found), unindexed: unindexed(rows) };
        }

        // The collection first, in the order every other write takes the two locks.
        const parent = await tx.execute<{ id: string; deleted: boolean }>(sql`
          SELECT c.id, c.deleted_at IS NOT NULL AS deleted
            FROM collections c
           WHERE c.workspace_id = ${workspaceId}
             AND c.id = (SELECT collection_id FROM documents
                          WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NOT NULL)
             FOR SHARE OF c`);
        const [owner] = parent.rows;
        if (owner === undefined) return { outcome: 'not_found' };
        if (owner.deleted) return { outcome: 'collection_deleted', collection_id: owner.id };
        const page = await tx.execute<ItemRow>(sql`
          SELECT id, 'page' AS kind, name, collection_id, deleted_at
            FROM documents
           WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NOT NULL
             FOR UPDATE`);
        const [deleted] = page.rows;
        if (deleted === undefined) return { outcome: 'not_found' };
        const { rows } = await tx.execute<{ id: string; status: string }>(sql`
          UPDATE documents SET ${RESTORED} WHERE workspace_id = ${workspaceId} AND id = ${id} RETURNING id, status`);
        return { outcome: 'restored', item: toItem(deleted), unindexed: unindexed(rows) };
      };
      // What comes back counts again, so it needs a free place.
      const restoreAll = async (): Promise<RestoreOutcome> => {
        const client = await pool.connect();
        try {
          return await drizzle(client).transaction((tx) =>
            withinLimits((text, values) => client.query<Record<string, unknown>>(text, values), workspaceId, limits, () => restore(tx)),
          );
        } finally {
          client.release();
        }
      };
      return withWorkspaceScope(workspaceId, restoreAll, EVERY_READER);
    },

    async remove(workspaceId, id) {
      const pages = await db.execute(sql`
        DELETE FROM documents WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NOT NULL`);
      if (pages.rowCount === 1) return true;
      const deleted = await db.execute(sql`
        DELETE FROM collections WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NOT NULL`);
      return deleted.rowCount === 1;
    },
  };
}

const unindexed = (rows: readonly { id: string; status: string }[]): string[] =>
  rows.filter((row) => row.status === 'pending').map((row) => row.id);
