/**
 * M12 connector-foundation — Postgres ConnectionsRepository.
 * Workspace-scoped; mirrors documents-store-pg. Credentials are already
 * encrypted by the caller (the store never sees plaintext).
 */
import { createId } from '@paralleldrive/cuid2';
import { connections, type ConnectionRow } from '@usetheo/rag/vectorstore';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { ConnectionStatus } from '../connectors/oauth-token-service.js';

import type {
  Connection,
  ConnectionsRepository,
  CreateConnectionInput,
} from './connections-store.js';

const ID_PREFIX = 'conn_';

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

    async claimForSync(workspaceId: string, id: string): Promise<boolean> {
      // Atomic compare-and-set: only claim when the current status is claimable
      // (active/error). Concurrent 'syncing' + fail-closed 'revoked'/'expired'
      // yield no returned row → false. This is the real single-flight guard.
      const claimed = await db
        .update(connections)
        .set({ status: 'syncing', updated_at: new Date() })
        .where(and(scoped(workspaceId, id), inArray(connections.status, ['active', 'error'])))
        .returning({ id: connections.id });
      return claimed.length > 0;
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
        .where(and(scoped(workspaceId, id), ne(connections.status, 'syncing')))
        .returning({ id: connections.id });
      return deleted.length > 0;
    },
  };
}
