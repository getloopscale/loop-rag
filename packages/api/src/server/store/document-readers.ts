/** Who can read, at its source, each document of a connection that is not for the whole workspace (#380). */
import type { ReaderRefusal } from 'looprag-contract/connector';
import type { ItemReaders } from 'looprag-core/connectors';
import type { Pool } from 'pg';

import { sha256 } from '../shared/sha256-hash.js';

export interface DocumentReaders {
  /**
   * Writes who reads each document of the connection now, and that the source said so at `at`. A document
   * that is not in `readers` is read by nobody.
   */
  refresh(connection: { readonly id: string; readonly collection_id: string }, readers: ReadonlyMap<string, ItemReaders>, at: Date): Promise<void>;
}

export interface ItemAccess extends ItemReaders {
  readonly external_id: string;
  readonly name: string | null;
  readonly document_id: string;
}

/**
 * The `external_id` that the document of a restricted item has. It is of its connection alone: another
 * connection may bring the same item for everybody. Nobody else can send one (`isRestrictedDocumentKey`), or a
 * document made before the item came would get its text.
 */
export const restrictedDocumentKey = (connectionId: string, externalId: string): string => `${connectionId}:${externalId}`;
export const isRestrictedDocumentKey = (externalId: string): boolean => /^conn_[a-z0-9]+:/.test(externalId);

const PAGE = 1_000;
/** For an item of which the source said nothing. */
export const NOBODY: ItemReaders = { readers: [], unknown: 'not_shown' };

interface Row {
  readonly document_id: string;
  readonly external_id: string;
  readonly readers: string[];
  readonly unknown: ItemReaders['unknown'] | null;
}

const isSame = (row: Row, now: ItemReaders): boolean =>
  row.unknown === (now.unknown ?? null) &&
  row.readers.length === now.readers.length &&
  row.readers.every((reader, n) => reader === now.readers[n]);

/** Only the role of the worker can write here. */
export function createPostgresDocumentReaders(pool: Pick<Pool, 'query'>, workspaceId: string): DocumentReaders {
  return {
    async refresh({ id, collection_id }, readers, at) {
      let changed = 0;
      for (let after = '', isLast = false; !isLast; ) {
        const { rows } = await pool.query<Row>(
          `SELECT document_id, external_id, readers, unknown FROM document_readers
            WHERE workspace_id = $1 AND connection_id = $2 AND external_id > $3 ORDER BY external_id LIMIT $4`,
          [workspaceId, id, after, PAGE],
        );
        const updates = rows.flatMap((row) => {
          const now = readers.get(row.external_id) ?? NOBODY;
          return isSame(row, now) ? [] : [{ document_id: row.document_id, readers: now.readers, unknown: now.unknown ?? null }];
        });
        if (updates.length > 0) {
          await pool.query(
            `UPDATE document_readers r SET readers = n.readers, unknown = n.unknown
               FROM jsonb_to_recordset($2::jsonb) AS n(document_id text, readers text[], unknown text)
              WHERE r.workspace_id = $1 AND r.document_id = n.document_id`,
            [workspaceId, JSON.stringify(updates)],
          );
        }
        changed += updates.length;
        isLast = rows.length < PAGE;
        after = rows.at(-1)?.external_id ?? after;
      }
      await pool.query('UPDATE connections SET readers_confirmed_at = $3 WHERE workspace_id = $1 AND id = $2', [workspaceId, id, at]);
      // An answer in the cache was made from what the person could read then.
      if (changed > 0) {
        await pool.query('UPDATE collections SET cache_epoch = cache_epoch + 1 WHERE workspace_id = $1 AND id = $2', [workspaceId, collection_id]);
      }
    },
  };
}

/** Whether what a person finds in one of the collections depends on who they are. */
async function hasRestrictedDocuments(pool: Pick<Pool, 'query'>, workspaceId: string, collectionIds: readonly string[]): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM connections WHERE workspace_id = $1 AND readable_by = 'source' AND collection_id = ANY ($2) LIMIT 1`,
    [workspaceId, collectionIds],
  );
  return rows.length > 0;
}

/**
 * What tells the cached results of one reader from those of another. Empty when everybody finds the same in
 * the collections.
 */
export type ReaderTag = (workspaceId: string, collectionIds: readonly string[], readers: readonly string[]) => Promise<string>;

export function createReaderTag(pool: Pick<Pool, 'query'>): ReaderTag {
  return async (workspaceId, collectionIds, readers) =>
    (await hasRestrictedDocuments(pool, workspaceId, collectionIds)) ? `:as:${sha256(readers.join('\n'))}` : '';
}

/** How old what the source said may be, as in the function `documents_out_of_reach` of the database. */
const CONFIRMED_FOR_MS = 23 * 60 * 60 * 1000;

/** Why a person does not read an item. Null when they do. */
export function whyNotRead(
  item: Pick<ItemAccess, 'readers' | 'unknown'>,
  person: readonly string[],
  confirmedAt: string | null,
  now = Date.now(),
): ReaderRefusal | null {
  if (confirmedAt === null || Date.parse(confirmedAt) <= now - CONFIRMED_FOR_MS) return 'not_confirmed';
  if (person.some((name) => item.readers.includes(name))) return null;
  if (item.unknown === 'groups') return 'shared_with_a_group';
  return item.unknown === 'not_shown' ? 'sharing_not_shown' : 'not_shared';
}

/** Up to `limit` items of the connection in order of id, after `after`, with `search` in their name. */
export async function listItemAccess(
  pool: Pick<Pool, 'query'>,
  workspaceId: string,
  connectionId: string,
  { limit, after = '', search = '' }: { readonly limit: number; readonly after?: string | undefined; readonly search?: string | undefined },
): Promise<ItemAccess[]> {
  const { rows } = await pool.query<Row & { name: string | null }>(
    `SELECT r.document_id, r.external_id, r.readers, r.unknown, i.name
       FROM document_readers r
       LEFT JOIN connection_items i ON i.connection_id = r.connection_id AND i.external_id = r.external_id
      WHERE r.workspace_id = $1 AND r.connection_id = $2 AND r.external_id > $3
        AND ($5 = '' OR strpos(lower(i.name), lower($5)) > 0)
      ORDER BY r.external_id LIMIT $4`,
    [workspaceId, connectionId, after, limit, search],
  );
  return rows.map(({ unknown, ...row }) => ({ ...row, ...(unknown === null || unknown === undefined ? {} : { unknown }) }));
}
