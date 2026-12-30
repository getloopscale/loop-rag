/**
 * What each connection has read from its source: the version of each item, why one could not be read, and
 * the last run that found it there (#378, #379).
 */
import type { SourceRef } from 'looprag-core/connectors';
import type { ConnectionItemFailure, FailedConnectionItem } from 'looprag-contract/connector';
import type { Pool } from 'pg';

/** An item to read again. */
export type StoredItem = Pick<SourceRef, 'externalId' | 'name' | 'mimeType' | 'version'>;

export type FailedItem = StoredItem & FailedConnectionItem & { readonly seenAt: Date };

export interface ItemCounts {
  readonly item_count: number;
  readonly failed_item_count: number;
  readonly unknown_reader_count: number;
}

export interface ConnectionItems {
  /** Marks an item as found by the run. True when this version was read before, or can never be read. */
  isUnchanged(connectionId: string, item: SourceRef, runStart: Date): Promise<boolean>;
  save(connectionId: string, item: SourceRef, failure: ConnectionItemFailure | null, runStart: Date): Promise<void>;
  forget(connectionId: string, externalId: string): Promise<void>;
  /** Another connection of the same collection has the item, and so the document is also of that one. */
  isInAnother(connectionId: string, externalId: string): Promise<boolean>;
  /** Up to `limit` of the items that failed, in order of id, after `after`. */
  failed(connectionId: string, limit: number, after?: string): Promise<FailedItem[]>;
  /** Up to `limit` of the items that the run did not find, in order of id, after `after`. */
  missing(connectionId: string, runStart: Date, limit: number, after?: string): Promise<(StoredItem & { readonly seenAt: Date })[]>;
  count(connectionId: string): Promise<ItemCounts>;
}

interface ItemRow {
  readonly external_id: string;
  readonly name: string;
  readonly mime_type: string;
  readonly source_version: string | null;
}

const toItem = (row: ItemRow): StoredItem => ({
  externalId: row.external_id,
  name: row.name,
  mimeType: row.mime_type,
  ...(row.source_version === null ? {} : { version: row.source_version }),
});

export function createPostgresConnectionItems(pool: Pool, workspaceId: string): ConnectionItems {
  return {
    async isUnchanged(connectionId, item, runStart) {
      if (item.version === undefined) return false;
      const { rowCount } = await pool.query(
        `UPDATE connection_items SET seen_at = $5
          WHERE workspace_id = $1 AND connection_id = $2 AND external_id = $3 AND source_version = $4
            AND (failure IS NULL OR failure->>'code' IN ('unreadable', 'too_large'))`,
        [workspaceId, connectionId, item.externalId, item.version, runStart],
      );
      return (rowCount ?? 0) > 0;
    },

    async save(connectionId, item, failure, runStart) {
      await pool.query(
        `INSERT INTO connection_items (workspace_id, connection_id, external_id, name, mime_type, source_version, failure, seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (connection_id, external_id) DO UPDATE
            SET name = excluded.name, mime_type = excluded.mime_type, source_version = excluded.source_version,
                failure = excluded.failure, seen_at = excluded.seen_at`,
        [
          workspaceId, connectionId, item.externalId, item.name, item.mimeType, item.version ?? null,
          failure === null ? null : JSON.stringify(failure), runStart,
        ],
      );
    },

    async forget(connectionId, externalId) {
      await pool.query(
        'DELETE FROM connection_items WHERE workspace_id = $1 AND connection_id = $2 AND external_id = $3',
        [workspaceId, connectionId, externalId],
      );
    },

    async isInAnother(connectionId, externalId) {
      const { rows } = await pool.query(
        `SELECT 1 FROM connection_items item JOIN connections other ON other.id = item.connection_id
          WHERE item.workspace_id = $1 AND item.external_id = $3 AND item.connection_id <> $2
            AND other.readable_by = 'workspace'
            AND other.collection_id = (SELECT collection_id FROM connections WHERE id = $2) LIMIT 1`,
        [workspaceId, connectionId, externalId],
      );
      return rows.length > 0;
    },

    async failed(connectionId, limit, after = '') {
      const { rows } = await pool.query<ItemRow & { failure: ConnectionItemFailure; seen_at: Date }>(
        `SELECT external_id, name, mime_type, source_version, failure, seen_at FROM connection_items
          WHERE workspace_id = $1 AND connection_id = $2 AND failure IS NOT NULL AND external_id > $4
          ORDER BY external_id LIMIT $3`,
        [workspaceId, connectionId, limit, after],
      );
      return rows.map((row) => ({ ...toItem(row), external_id: row.external_id, failure: row.failure, seenAt: row.seen_at }));
    },

    async missing(connectionId, runStart, limit, after = '') {
      const { rows } = await pool.query<ItemRow & { seen_at: Date }>(
        `SELECT external_id, name, mime_type, source_version, seen_at FROM connection_items
          WHERE workspace_id = $1 AND connection_id = $2 AND seen_at < $3 AND external_id > $5
          ORDER BY external_id LIMIT $4`,
        [workspaceId, connectionId, runStart, limit, after],
      );
      return rows.map((row) => ({ ...toItem(row), seenAt: row.seen_at }));
    },

    async count(connectionId) {
      const { rows } = await pool.query<ItemCounts>(
        `SELECT count(*)::int AS item_count, count(failure)::int AS failed_item_count,
                (SELECT count(unknown)::int FROM document_readers WHERE workspace_id = $1 AND connection_id = $2) AS unknown_reader_count
           FROM connection_items WHERE workspace_id = $1 AND connection_id = $2`,
        [workspaceId, connectionId],
      );
      return rows[0] ?? { item_count: 0, failed_item_count: 0, unknown_reader_count: 0 };
    },
  };
}

/** For the API without a database, and for tests. */
export function createInMemoryConnectionItems(): ConnectionItems {
  type Entry = StoredItem & { readonly failure: ConnectionItemFailure | null; readonly seenAt: Date };
  const connections = new Map<string, Map<string, Entry>>();
  const of = (connectionId: string): Map<string, Entry> => {
    const items = connections.get(connectionId) ?? new Map<string, Entry>();
    connections.set(connectionId, items);
    return items;
  };
  const page = (connectionId: string, limit: number, after: string, keep: (entry: Entry) => boolean): Entry[] =>
    [...of(connectionId).values()]
      .filter((entry) => entry.externalId > after && keep(entry))
      .sort((a, b) => (a.externalId < b.externalId ? -1 : 1))
      .slice(0, limit);

  return {
    isUnchanged(connectionId, item, runStart) {
      const known = of(connectionId).get(item.externalId);
      const permanent = known?.failure == null || ['unreadable', 'too_large'].includes(known.failure.code);
      if (known === undefined || item.version === undefined || known.version !== item.version || !permanent) {
        return Promise.resolve(false);
      }
      of(connectionId).set(item.externalId, { ...known, seenAt: runStart });
      return Promise.resolve(true);
    },
    save(connectionId, { externalId, name, mimeType, version }, failure, runStart) {
      of(connectionId).set(externalId, {
        externalId, name, mimeType, ...(version === undefined ? {} : { version }), failure, seenAt: runStart,
      });
      return Promise.resolve();
    },
    forget(connectionId, externalId) {
      of(connectionId).delete(externalId);
      return Promise.resolve();
    },
    isInAnother: () => Promise.resolve(false),
    failed(connectionId, limit, after = '') {
      return Promise.resolve(
        page(connectionId, limit, after, (entry) => entry.failure !== null).map((entry) => ({
          ...entry, external_id: entry.externalId, failure: entry.failure!,
        })),
      );
    },
    missing(connectionId, runStart, limit, after = '') {
      return Promise.resolve(page(connectionId, limit, after, (entry) => entry.seenAt < runStart));
    },
    count(connectionId) {
      const entries = [...of(connectionId).values()];
      return Promise.resolve({
        item_count: entries.length,
        failed_item_count: entries.filter((entry) => entry.failure !== null).length,
        unknown_reader_count: 0,
      });
    },
  };
}
