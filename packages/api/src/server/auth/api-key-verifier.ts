/**
 * r4-api-workspace-isolation — ApiKeyAuthVerifier (Phase 2).
 *
 * Resolves a raw bearer token to a `Principal { workspaceId }` by hashing the
 * token with SHA-256 and looking it up in the `api_keys` table. Stores ONLY the
 * hash; the raw key is shown once at creation. A revoked key (`revoked_at` set)
 * resolves to `null` (→ 401 upstream).
 *
 * DIP: the actual lookup is injected (`ApiKeyLookup`) so this class is unit
 * testable without Postgres; the PG-backed lookup is wired at the composition
 * root (Phase 5). Hashing uses `node:crypto` only (Rule 9 — no new deps; same
 * primitive the webhook signer already uses).
 *
 * @see knowledge-base/discoveries/blueprints/workspace-isolation-pattern.md
 */
import { createHash } from 'node:crypto';

import type { AuthVerifier, Principal, WorkspaceRole } from './auth-verifier.js';

/** Result of a key-hash lookup against the `api_keys` table (+ member role). */
export interface ApiKeyRecord {
  readonly id: string;
  readonly workspaceId: string;
  /** r4-api-workspace-members — the member this key acts as (null = legacy). */
  readonly userId: string | null;
  /** The member's role in the workspace; defaults to 'member' when no membership. */
  readonly role: WorkspaceRole;
  /**
   * M10 — the key's `rag:` scope grants, resolved by the lookup (NULL column →
   * RAG_DATA_SCOPES; stored array → verbatim). Passed through to the Principal.
   */
  readonly scopes: readonly string[];
  /** True when `revoked_at` is set — the key no longer authenticates. */
  readonly revoked: boolean;
}

/** Injected lookup — finds an api_keys row by its SHA-256 hash, or null. */
export type ApiKeyLookup = (keyHash: string) => Promise<ApiKeyRecord | null>;

/** Optional fire-and-forget `last_used_at` updater (never blocks the request). */
export type ApiKeyTouch = (keyId: string) => void;

/** SHA-256 hex of a raw key — the value stored in `api_keys.key_hash`. */
export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export class ApiKeyAuthVerifier implements AuthVerifier {
  readonly #lookup: ApiKeyLookup;
  readonly #touch: ApiKeyTouch | undefined;

  constructor(lookup: ApiKeyLookup, touch?: ApiKeyTouch) {
    this.#lookup = lookup;
    this.#touch = touch;
  }

  async resolvePrincipal(token: string): Promise<Principal | null> {
    if (token === '') return null;
    const record = await this.#lookup(hashApiKey(token));
    if (record === null || record.revoked) return null;
    // Fire-and-forget last_used_at update — never block or fail the request.
    this.#touch?.(record.id);
    return {
      workspaceId: record.workspaceId,
      userId: record.userId,
      role: record.role,
      scopes: record.scopes,
      keyId: record.id,
    };
  }

  async verify(token: string): Promise<boolean> {
    return (await this.resolvePrincipal(token)) !== null;
  }
}
