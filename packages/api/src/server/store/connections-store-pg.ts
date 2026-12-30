/**
 * M12 connector-foundation — Postgres ConnectionsRepository.
 * Workspace-scoped; mirrors documents-store-pg. Credentials are already
 * encrypted by the caller (the store never sees plaintext).
 */
import { createId } from '@paralleldrive/cuid2';
import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { connections, type ConnectionRow } from 'looprag-core/vectorstore';
import type { Pool } from 'pg';

import type { ConnectionStatus } from '../connectors/oauth-token-service.js';

import { bumpCacheEpoch } from './collections-store-pg.js';
import {
  SYNC_LEASE_MS,
  type Connection,
  type ConnectionsRepository,
  type CreateConnectionInput,
} from './connections-store.js';

const ID_PREFIX = 'conn_';

const LEASE = sql`now() + ${SYNC_LEASE_MS} * interval '1 millisecond'`;
/** A run that died. A worker older than the lease wrote none, and is given an hour. */
const LEFT_BEHIND = sql`(${connections.status} = 'syncing'
  AND coalesce(${connections.sync_lease_until}, ${connections.updated_at} + interval '1 hour') < now())`;

export function _mapRow(row: ConnectionRow): Connection {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    collection_id: row.collection_id,
    provider_id: row.provider_id,
    status: row.status as ConnectionStatus,
    encrypted_credentials: row.encrypted_credentials,
    credentials_iv: row.credentials_iv,
    credentials_tag: row.credentials_tag,
    cursor: row.cursor,
    sync_interval_minutes: row.sync_interval_minutes,
    next_sync_at: row.next_sync_at.toISOString(),
    last_synced_at: row.last_synced_at?.toISOString() ?? null,
    last_listed_at: row.last_listed_at?.toISOString() ?? null,
    failure: row.failure,
    item_count: row.item_count,
    failed_item_count: row.failed_item_count,
    readable_by: row.readable_by,
    readers_confirmed_at: row.readers_confirmed_at?.toISOString() ?? null,
    unknown_reader_count: row.unknown_reader_count,
    sync_run_id: row.sync_run_id,
    sync_lease_until: row.sync_lease_until?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function createPostgresConnectionsRepository(pool: Pool): ConnectionsRepository {
  const db = drizzle(pool);
  const scoped = (workspaceId: string, id: string) =>
    and(eq(connections.id, id), eq(connections.workspace_id, workspaceId));

  return {
    async create(workspaceId: string, input: CreateConnectionInput): Promise<Connection> {
      const [row] = await db
        .insert(connections)
        .values({
          id: `${ID_PREFIX}${createId()}`,
          workspace_id: workspaceId,
          collection_id: input.collection_id,
          provider_id: input.provider_id,
          status: 'active',
          encrypted_credentials: input.encrypted_credentials,
          credentials_iv: input.credentials_iv,
          credentials_tag: input.credentials_tag,
          ...(input.readable_by === undefined ? {} : { readable_by: input.readable_by }),
        })
        .returning();
      if (row === undefined) throw new Error('PostgresConnectionsRepository.create: INSERT returned no row');
      return _mapRow(row);
    },

    async get(workspaceId: string, id: string): Promise<Connection | undefined> {
      const rows = await db.select().from(connections).where(scoped(workspaceId, id)).limit(1);
      const row = rows[0];
      return row === undefined ? undefined : _mapRow(row);
    },

    async claimForSync(workspaceId: string, id: string): Promise<string | null> {
      const runId = createId();
      const claimed = await db
        .update(connections)
        .set({ status: 'syncing', sync_run_id: runId, sync_lease_until: LEASE, updated_at: new Date() })
        .where(and(scoped(workspaceId, id), or(inArray(connections.status, ['active', 'error']), LEFT_BEHIND)))
        .returning({ id: connections.id });
      return claimed.length > 0 ? runId : null;
    },

    async renewSync(workspaceId, id, runId) {
      const renewed = await db
        .update(connections)
        .set({ sync_lease_until: LEASE })
        .where(and(scoped(workspaceId, id), eq(connections.sync_run_id, runId)))
        .returning({ id: connections.id });
      return renewed.length > 0;
    },

    async finishSync(workspaceId, id, runId, { synced, listed_at, ...outcome }) {
      await db
        .update(connections)
        .set({
          ...outcome,
          ...(synced === true ? { last_synced_at: new Date() } : {}),
          ...(listed_at === undefined ? {} : { last_listed_at: listed_at }),
          next_sync_at: sql`now() + ${connections.sync_interval_minutes} * interval '1 minute'`,
          sync_run_id: null,
          sync_lease_until: null,
          updated_at: new Date(),
        })
        .where(and(scoped(workspaceId, id), eq(connections.sync_run_id, runId)));
    },

    async updateStatus(workspaceId: string, id: string, status: ConnectionStatus): Promise<void> {
      await db.update(connections).set({ status, updated_at: new Date() }).where(scoped(workspaceId, id));
    },

    async updateCursor(workspaceId: string, id: string, cursor: string): Promise<void> {
      await db.update(connections).set({ cursor, updated_at: new Date() }).where(scoped(workspaceId, id));
    },

    async updateCredential(
      workspaceId: string,
      id: string,
      cred: { encrypted_credentials: string; credentials_iv: string; credentials_tag: string },
    ): Promise<void> {
      await db
        .update(connections)
        .set({
          encrypted_credentials: cred.encrypted_credentials,
          credentials_iv: cred.credentials_iv,
          credentials_tag: cred.credentials_tag,
          updated_at: new Date(),
        })
        .where(scoped(workspaceId, id));
    },

    async list(workspaceId: string): Promise<Connection[]> {
      const rows = await db
        .select()
        .from(connections)
        .where(eq(connections.workspace_id, workspaceId))
        .orderBy(desc(connections.created_at), desc(connections.id));
      return rows.map(_mapRow);
    },

    async delete(workspaceId: string, id: string): Promise<boolean> {
      // Atomic guard (D4): the `status <> 'syncing'` predicate closes the delete-vs-sync
      // TOCTOU — a sync that claimed the row (status='syncing') is NOT deleted, so no job
      // is orphaned. A zero-row return means not-found OR syncing; the handler maps it.
      const deleted = await db
        .delete(connections)
        .where(and(scoped(workspaceId, id), or(ne(connections.status, 'syncing'), LEFT_BEHIND)))
        .returning({ collection_id: connections.collection_id, readable_by: connections.readable_by });
      // The documents that only some people read go with it.
      for (const gone of deleted) if (gone.readable_by === 'source') await bumpCacheEpoch(db, workspaceId, gone.collection_id);
      return deleted.length > 0;
    },
  };
}
