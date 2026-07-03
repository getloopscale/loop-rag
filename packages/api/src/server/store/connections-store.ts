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

/** Every method takes the caller's `workspaceId` first (isolation invariant). */
export interface ConnectionsRepository {
  create(workspaceId: string, input: CreateConnectionInput): Promise<Connection>;
  get(workspaceId: string, id: string): Promise<Connection | undefined>;
  updateStatus(workspaceId: string, id: string, status: ConnectionStatus): Promise<void>;
  updateCursor(workspaceId: string, id: string, cursor: string): Promise<void>;
  updateCredential(
    workspaceId: string,
    id: string,
    cred: { encrypted_credentials: string; credentials_iv: string; credentials_tag: string },
  ): Promise<void>;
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
  };
}
