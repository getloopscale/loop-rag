/**
 * M12 connector-foundation — ConnectionsRepository (interface + in-memory).
 *
 * Workspace-scoped store for connector connections. Credentials are stored
 * ENCRYPTED (the store never sees plaintext tokens — the handler encrypts via
 * the vault before persisting). Mirrors the documents-store shape so the
 * Postgres sibling drops in via DIP.
 */
import { createId } from '@paralleldrive/cuid2';

import type { ConnectionStatus } from '../connectors/oauth-token-service.js';

const ID_PREFIX = 'conn_';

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
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateConnectionInput {
  readonly collection_id: string;
  readonly provider_id: string;
  readonly encrypted_credentials: string;
  readonly credentials_iv: string;
  readonly credentials_tag: string;
}

/** Statuses from which a sync may be started (excludes syncing/revoked/expired). */
const CLAIMABLE_STATUSES: ReadonlySet<ConnectionStatus> = new Set(['active', 'error']);

/** Every method takes the caller's `workspaceId` first (isolation invariant). */
export interface ConnectionsRepository {
  create(workspaceId: string, input: CreateConnectionInput): Promise<Connection>;
  get(workspaceId: string, id: string): Promise<Connection | undefined>;
  /**
   * M12 (review M12-PIPE-06 + HIGH-1): ATOMICALLY claim a connection for a sync
   * run — sets status → 'syncing' if and only if the current status is claimable
   * (`active`/`error`), returning true on success. A concurrent job (status
   * already `syncing`) and a fail-closed connection (`revoked`/`expired`) both
   * return false, so the caller skips. This is the compare-and-set that makes
   * single-flight real (no TOCTOU) and stops a revoked connection from
   * re-attempting on every trigger.
   */
  claimForSync(workspaceId: string, id: string): Promise<boolean>;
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
      if (c === undefined || !CLAIMABLE_STATUSES.has(c.status)) return Promise.resolve(false);
      store.set(id, { ...c, status: 'syncing', updated_at: new Date().toISOString() });
      return Promise.resolve(true);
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
      if (c === undefined || c.status === 'syncing') return Promise.resolve(false);
      return Promise.resolve(store.delete(id));
    },
  };
}
