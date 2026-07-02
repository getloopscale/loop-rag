/**
 * r4-api-workspace-members P3 — ApiKeysRepository (interface + in-memory impl).
 *
 * Management surface for `/v1/api_keys`. The raw key is generated server-side at
 * mint time and returned ONCE; only its SHA-256 hash is persisted (mirrors the
 * webhook-endpoints `secret` ADR D1 + the `api_keys.key_hash` column the auth
 * layer reads). Every HTTP-addressable method takes `workspaceId` first
 * (mandatory) so cross-workspace access resolves null/false → 404.
 *
 * DIP: the handler injects this; the in-memory variant lets contract tests
 * exercise role-gating + 404 without a Pool. The Postgres sibling lands in
 * `api-keys-store-pg.ts`.
 */
import { randomBytes } from 'node:crypto';

import { createId } from '@paralleldrive/cuid2';

import { hashApiKey } from '../auth/api-key-verifier.js';

const ID_PREFIX = 'akey_';
/** Raw-key prefix — recognizable + greppable in logs as a LoopScaleRag key. */
const RAW_KEY_PREFIX = 'sk_';
/** M12 — minted per-tenant key prefix (Stripe-shape); returned once at mint. */
const RAG_LIVE_PREFIX = 'rag_live_';

/** Persisted api_keys row (never exposes the raw key — only its hash). */
export interface ApiKeyRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string | null;
  readonly name: string;
  readonly key_hash: string;
  /** M12 — the key's `rag:` scope grant; null for legacy keys (verifier backfills). */
  readonly scopes: readonly string[] | null;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

/** Redacted public view — listed to clients; NEVER includes `key_hash`. */
export interface ApiKeyPublic {
  readonly id: string;
  readonly name: string;
  readonly user_id: string | null;
  /** M12 — scopes are not secret; surfaced so the broker can audit minted keys. */
  readonly scopes: readonly string[] | null;
  readonly created_at: string;
  readonly last_used_at: string | null;
  readonly revoked_at: string | null;
}

/** Result of `create` — carries the raw key ONCE; never retrievable again. */
export interface CreateApiKeyResult {
  readonly key: ApiKeyPublic;
  /** The raw bearer token. Shown once at mint; only its hash is stored. */
  readonly raw_key: string;
}

export interface CreateApiKeyInput {
  readonly name: string;
  /** The member this key acts as. Handler defaults to the caller's userId. */
  readonly userId: string | null;
}

/**
 * M12 — admin-mint input. NO `userId`: a minted key is ALWAYS bound to
 * `user_id=null` (the role=member pin — the role-join miss yields `member`, so a
 * minted data key can never satisfy `requireRole('admin')`). Carries explicit
 * `scopes`.
 */
export interface MintApiKeyInput {
  readonly name: string;
  readonly scopes: readonly string[];
}

export interface ApiKeysRepository {
  create(workspaceId: string, input: CreateApiKeyInput): Promise<CreateApiKeyResult>;
  /**
   * M12 — mint a `rag_live_*` key bound to `{workspaceId, scopes}`, pinned to
   * role member (`user_id=null`). The PG impl ensures the workspace row exists
   * (FK) for a not-yet-seeded tenant.
   */
  mint(workspaceId: string, input: MintApiKeyInput): Promise<CreateApiKeyResult>;
  list(workspaceId: string): Promise<readonly ApiKeyPublic[]>;
  /** Revoke (soft) a key by id; true when a workspace-owned key was revoked. */
  revoke(workspaceId: string, id: string): Promise<boolean>;
}

/** Generate a fresh raw bearer token (`sk_` + 32 random base64url bytes). */
export function generateRawKey(): string {
  return `${RAW_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** M12 — generate a minted per-tenant key (`rag_live_` + 32 random base64url bytes). */
export function generateMintedKey(): string {
  return `${RAG_LIVE_PREFIX}${randomBytes(32).toString('base64url')}`;
}

function redact(row: ApiKeyRow): ApiKeyPublic {
  return {
    id: row.id,
    name: row.name,
    user_id: row.user_id,
    scopes: row.scopes,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
  };
}

export function createInMemoryApiKeysRepository(): ApiKeysRepository {
  const rows = new Map<string, ApiKeyRow>();

  /** Return the row only when it belongs to the caller's workspace. */
  const owned = (workspaceId: string, id: string): ApiKeyRow | undefined => {
    const r = rows.get(id);
    return r !== undefined && r.workspace_id === workspaceId ? r : undefined;
  };

  return {
    create(workspaceId, input) {
      const rawKey = generateRawKey();
      const now = new Date().toISOString();
      const row: ApiKeyRow = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        user_id: input.userId,
        name: input.name,
        key_hash: hashApiKey(rawKey),
        scopes: null,
        created_at: now,
        last_used_at: null,
        revoked_at: null,
      };
      rows.set(row.id, row);
      return Promise.resolve({ key: redact(row), raw_key: rawKey });
    },
    mint(workspaceId, input) {
      const rawKey = generateMintedKey();
      const now = new Date().toISOString();
      const row: ApiKeyRow = {
        id: `${ID_PREFIX}${createId()}`,
        workspace_id: workspaceId,
        // M12 role pin (EC-1): minted keys are ALWAYS user_id=null → role member.
        user_id: null,
        name: input.name,
        key_hash: hashApiKey(rawKey),
        scopes: [...input.scopes],
        created_at: now,
        last_used_at: null,
        revoked_at: null,
      };
      rows.set(row.id, row);
      return Promise.resolve({ key: redact(row), raw_key: rawKey });
    },
    list(workspaceId) {
      const all = Array.from(rows.values())
        .filter((r) => r.workspace_id === workspaceId)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(redact);
      return Promise.resolve(all);
    },
    revoke(workspaceId, id) {
      const row = owned(workspaceId, id);
      if (row === undefined || row.revoked_at !== null) return Promise.resolve(false);
      rows.set(id, { ...row, revoked_at: new Date().toISOString() });
      return Promise.resolve(true);
    },
  };
}
