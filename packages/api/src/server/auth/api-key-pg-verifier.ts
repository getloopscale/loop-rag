/**
 * r4-api-workspace-isolation (P5) — composition-root wiring for API-key auth.
 *
 * Builds the production `AuthVerifier` when a Postgres pool is present:
 *  1. an `ApiKeyAuthVerifier` backed by a SHA-256 `key_hash` lookup against the
 *     `api_keys` table (multiple keys → workspaces; revoked keys → 401), AND
 *  2. a legacy compat bridge — if `LOOPKNOWLEDGE_API_KEY` is set and the api_keys
 *     lookup misses, a constant-time match against the legacy key resolves to
 *     the `"default"` workspace (existing single-key deployments keep working).
 *
 * Rule 9: reuses drizzle + node:crypto; no reinvented lookup.
 */
import { api_keys, workspace_users } from 'looprag/vectorstore';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { ApiKeyAuthVerifier, hashApiKey, type ApiKeyLookup } from './api-key-verifier.js';
import type { AuthVerifier, Principal, WorkspaceRole } from './auth-verifier.js';
import { BearerAuthVerifier, readApiKey } from './bearer-verifier.js';
import { resolveScopes } from './scope-hierarchy.js';

/**
 * Resolve the production AuthVerifier for the composition root.
 *
 * - `pool` present → ApiKeyAuthVerifier (DB) composed with the legacy bridge.
 * - `pool` absent  → `undefined`; the middleware falls back to the env-derived
 *   BearerAuthVerifier (legacy key → default workspace) or dev mode.
 */
export function resolveAuthVerifier(
  pool: Pool | undefined,
  env: Record<string, string | undefined> = process.env,
): AuthVerifier | undefined {
  if (pool === undefined) return undefined;

  const db = drizzle(pool);
  const lookup: ApiKeyLookup = async (keyHash) => {
    // r4-api-workspace-members: left-join workspace_users to resolve the member
    // role (api_keys.user_id + workspace_id → role). No membership → 'member'.
    const rows = await db
      .select({
        id: api_keys.id,
        workspace_id: api_keys.workspace_id,
        user_id: api_keys.user_id,
        scopes: api_keys.scopes,
        revoked_at: api_keys.revoked_at,
        role: workspace_users.role,
      })
      .from(api_keys)
      .leftJoin(
        workspace_users,
        and(
          eq(workspace_users.workspace_id, api_keys.workspace_id),
          eq(workspace_users.user_id, api_keys.user_id),
        ),
      )
      .where(eq(api_keys.key_hash, keyHash))
      .limit(1);
    const r = rows[0];
    return r === undefined
      ? null
      : {
          id: r.id,
          workspaceId: r.workspace_id,
          userId: r.user_id,
          // M10 (EC-1): resolveScopes subsumes NULL-backfill AND coerces a
          // malformed non-array JSONB to the default; a non-null array passes
          // through verbatim (no-widen — an M12 limited key keeps its stored set).
          role: (r.role as WorkspaceRole | null) ?? 'member',
          scopes: resolveScopes(r.scopes),
          revoked: r.revoked_at !== null,
        };
  };
  const touch = (id: string): void => {
    // Fire-and-forget; never block or fail the request.
    void db
      .update(api_keys)
      .set({ last_used_at: new Date() })
      .where(eq(api_keys.id, id))
      .catch(() => undefined);
  };

  const apiKeyVerifier = new ApiKeyAuthVerifier(lookup, touch);
  const legacyKey = readApiKey(env);
  const legacyVerifier =
    legacyKey !== undefined ? new BearerAuthVerifier(legacyKey) : undefined;

  return {
    async resolvePrincipal(token: string): Promise<Principal | null> {
      const fromDb = await apiKeyVerifier.resolvePrincipal(token);
      if (fromDb !== null) return fromDb;
      // Legacy compat bridge: LOOPKNOWLEDGE_API_KEY → default workspace.
      return legacyVerifier ? legacyVerifier.resolvePrincipal(token) : null;
    },
    async verify(token: string): Promise<boolean> {
      return (await this.resolvePrincipal(token)) !== null;
    },
  };
}

export { hashApiKey };
