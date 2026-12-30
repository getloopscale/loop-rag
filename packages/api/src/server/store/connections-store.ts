/**
 * M12 connector-foundation — ConnectionsRepository (interface + in-memory).
 *
 * Workspace-scoped store for connector connections. Credentials are stored
 * ENCRYPTED (the store never sees plaintext tokens — the handler encrypts via
 * the vault before persisting). Mirrors the documents-store shape so the
 * Postgres sibling drops in via DIP.
 */
import { createId } from '@paralleldrive/cuid2';
import type { ConnectionFailure } from 'looprag-contract/connector';

import type { ConnectionStatus } from '../connectors/oauth-token-service.js';

const ID_PREFIX = 'conn_';

export type ReadableBy = 'workspace' | 'source';

export interface Connection {
  readonly id: string;
  readonly workspace_id: string;
  readonly collection_id: string;
  readonly provider_id: string;
  readonly status: ConnectionStatus;
  readonly encrypted_credentials: string;
  readonly credentials_iv: string;
  readonly credentials_tag: string;
  readonly cursor: string | null;
  readonly sync_interval_minutes: number;
  readonly next_sync_at: string;
  readonly last_synced_at: string | null;
  /** The start of the last run that listed the whole source. */
  readonly last_listed_at: string | null;
  readonly failure: ConnectionFailure | null;
  readonly item_count: number;
  readonly failed_item_count: number;
  /** Who finds what it brings: everybody in the workspace, or only who can read it at the source (#380). */
  readonly readable_by: ReadableBy;
  /** When the source last told who reads what. */
  readonly readers_confirmed_at: string | null;
  /** The items that may have readers whom the source did not tell. */
  readonly unknown_reader_count: number;
  /** The run that has the connection, and until when without a sign of life. */
  readonly sync_run_id: string | null;
  readonly sync_lease_until: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateConnectionInput {
  readonly collection_id: string;
  readonly provider_id: string;
  readonly encrypted_credentials: string;
  readonly credentials_iv: string;
  readonly credentials_tag: string;
  /** `workspace` when left out. */
  readonly readable_by?: ReadableBy;
}

/** How a run ended. What is left out stays as it was. */
export interface SyncOutcome {
  readonly status: ConnectionStatus;
  readonly failure: ConnectionFailure | null;
  readonly cursor?: string;
  /** The run went through everything. */
  readonly synced?: boolean;
  /** The start of a run that listed the whole source. */
  readonly listed_at?: Date;
  readonly item_count: number;
  readonly failed_item_count: number;
  readonly unknown_reader_count: number;
}

/** A run that gives no sign of life for this long is taken as dead, and another one can start. */
export const SYNC_LEASE_MS = 5 * 60 * 1000;

/** Whether a run has the connection now. A worker that died in the middle of one leaves the status behind. */
export function isSyncing(connection: Connection, now = Date.now()): boolean {
  return (
    connection.status === 'syncing' &&
    (connection.sync_lease_until === null || Date.parse(connection.sync_lease_until) > now)
  );
}

/** Statuses from which a sync may be started (excludes syncing/revoked/expired). */
const CLAIMABLE_STATUSES: ReadonlySet<ConnectionStatus> = new Set(['active', 'error']);

/** Every method takes the caller's `workspaceId` first (isolation invariant). */
export interface ConnectionsRepository {
  create(workspaceId: string, input: CreateConnectionInput): Promise<Connection>;
  get(workspaceId: string, id: string): Promise<Connection | undefined>;
  /**
   * Takes the connection for a run, and returns the id of the run. Null when another run has it, or when
   * its access was refused for good (`revoked`, `expired`). One statement, so two jobs never both get it.
   */
  claimForSync(workspaceId: string, id: string): Promise<string | null>;
  /** A sign of life. False when the run no longer has the connection, and then it has to stop. */
  renewSync(workspaceId: string, id: string, runId: string): Promise<boolean>;
  /** Lets go of the connection. Does nothing when the run no longer has it. */
  finishSync(workspaceId: string, id: string, runId: string, outcome: SyncOutcome): Promise<void>;
  updateStatus(workspaceId: string, id: string, status: ConnectionStatus): Promise<void>;
  updateCursor(workspaceId: string, id: string, cursor: string): Promise<void>;
  updateCredential(
    workspaceId: string,
    id: string,
    cred: { encrypted_credentials: string; credentials_iv: string; credentials_tag: string },
  ): Promise<void>;
  /** M21: workspace-scoped list of all connections (newest first). */
  list(workspaceId: string): Promise<Connection[]>;
  /** M21: hard-delete a connection; returns true iff a row was removed (workspace-scoped). */
  delete(workspaceId: string, id: string): Promise<boolean>;
}

export function createInMemoryConnectionsRepository(): ConnectionsRepository {
  const store = new Map<string, Connection>();
  const owned = (workspaceId: string, id: string): Connection | undefined => {
    const c = store.get(id);
    return c !== undefined && c.workspace_id === workspaceId ? c : undefined;
  };

  return {
    create(workspaceId, input) {
      const now = new Date().toISOString();
      const conn: Connection = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        collection_id: input.collection_id,
        provider_id: input.provider_id,
        status: 'active',
        encrypted_credentials: input.encrypted_credentials,
        credentials_iv: input.credentials_iv,
        credentials_tag: input.credentials_tag,
        cursor: null,
        sync_interval_minutes: 60,
        next_sync_at: now,
        last_synced_at: null,
        last_listed_at: null,
        failure: null,
        item_count: 0,
        failed_item_count: 0,
        readable_by: input.readable_by ?? 'workspace',
        readers_confirmed_at: null,
        unknown_reader_count: 0,
        sync_run_id: null,
        sync_lease_until: null,
        created_at: now,
        updated_at: now,
      };
      store.set(conn.id, conn);
      return Promise.resolve(conn);
    },
    get(workspaceId, id) {
      return Promise.resolve(owned(workspaceId, id));
    },
    claimForSync(workspaceId, id) {
      const c = owned(workspaceId, id);
      if (c === undefined || isSyncing(c) || !(c.status === 'syncing' || CLAIMABLE_STATUSES.has(c.status))) {
        return Promise.resolve(null);
      }
      const runId = createId();
      const now = Date.now();
      store.set(id, {
        ...c,
        status: 'syncing',
        sync_run_id: runId,
        sync_lease_until: new Date(now + SYNC_LEASE_MS).toISOString(),
        updated_at: new Date(now).toISOString(),
      });
      return Promise.resolve(runId);
    },
    renewSync(workspaceId, id, runId) {
      const c = owned(workspaceId, id);
      if (c?.sync_run_id !== runId) return Promise.resolve(false);
      store.set(id, { ...c, sync_lease_until: new Date(Date.now() + SYNC_LEASE_MS).toISOString() });
      return Promise.resolve(true);
    },
    finishSync(workspaceId, id, runId, { synced, listed_at, ...outcome }) {
      const c = owned(workspaceId, id);
      if (c?.sync_run_id !== runId) return Promise.resolve();
      const now = Date.now();
      store.set(id, {
        ...c,
        ...outcome,
        ...(synced === true ? { last_synced_at: new Date(now).toISOString() } : {}),
        ...(listed_at === undefined ? {} : { last_listed_at: listed_at.toISOString() }),
        next_sync_at: new Date(now + c.sync_interval_minutes * 60_000).toISOString(),
        sync_run_id: null,
        sync_lease_until: null,
        updated_at: new Date(now).toISOString(),
      });
      return Promise.resolve();
    },
    updateStatus(workspaceId, id, status) {
      const c = owned(workspaceId, id);
      if (c !== undefined) store.set(id, { ...c, status, updated_at: new Date().toISOString() });
      return Promise.resolve();
    },
    updateCursor(workspaceId, id, cursor) {
      const c = owned(workspaceId, id);
      if (c !== undefined) store.set(id, { ...c, cursor, updated_at: new Date().toISOString() });
      return Promise.resolve();
    },
    updateCredential(workspaceId, id, cred) {
      const c = owned(workspaceId, id);
      if (c !== undefined) {
        store.set(id, {
          ...c,
          encrypted_credentials: cred.encrypted_credentials,
          credentials_iv: cred.credentials_iv,
          credentials_tag: cred.credentials_tag,
          updated_at: new Date().toISOString(),
        });
      }
      return Promise.resolve();
    },
    list(workspaceId) {
      const items = [...store.values()]
        .filter((c) => c.workspace_id === workspaceId)
        // `.reverse()` BEFORE the sort settles a tie in favour of the most recent. The Map keeps
        // insertion order and `Array.sort` is stable (ES2019+), so items with the same
        // `created_at` keep the order in which they arrived here: reversed, that is, newest-first.
        // Without it, three POSTs within the same millisecond (the precision of `new Date()`) come out
        // in creation order, breaking the #110 contract exactly when the machine is fast.
        .reverse()
        .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
      return Promise.resolve(items);
    },
    delete(workspaceId, id) {
      const c = owned(workspaceId, id);
      // Atomic guard (D4): NEVER delete a connection mid-sync — that would orphan the
      // running job. A syncing row returns false (the handler maps that to 409).
      if (c === undefined || isSyncing(c)) return Promise.resolve(false);
      return Promise.resolve(store.delete(id));
    },
  };
}
