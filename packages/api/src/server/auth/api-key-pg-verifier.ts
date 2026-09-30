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
import { tenantScopedPool, withWorkspaceScope } from 'looprag/tenant-isolation';
import { api_keys, workspace_users } from 'looprag/vectorstore';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';

import { ApiKeyAuthVerifier, hashApiKey, type ApiKeyLookup } from './api-key-verifier.js';
import { BOOTSTRAP_SUBJECT, DEFAULT_WORKSPACE_ID, type AuthVerifier, type Principal, type WorkspaceRole } from './auth-verifier.js';
import { BearerAuthVerifier, readApiKey } from './bearer-verifier.js';
import { isBootstrapAllowed } from './bootstrap-store.js';
import { resolveScopes } from './scope-hierarchy.js';

// Re-exported for callers that import the sentinel alongside the verifier.
export { BOOTSTRAP_SUBJECT };

const BOOTSTRAP_TOKEN_ENV = 'LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN';

/** Constant-time equality (length-guarded — EC-4 from bearer-verifier). */
function tokensMatch(received: string, expected: string): boolean {
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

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
  // `workspace_users` is policed by migration 0027 and `api_keys` is not (see that
  // migration for why). Joining the two on the unscoped handle made the membership side
  // invisible to any role RLS binds, so every key resolved to 'member' — an owner's key
  // included (issue #241). The key row tells us the workspace; the role is then read
  // inside that workspace's scope, where the policy admits it.
  const scopedDb = drizzle(tenantScopedPool(pool));
  const memberRole = async (workspaceId: string, userId: string): Promise<WorkspaceRole | null> => {
    // `await` inside the callback is load-bearing: a drizzle query is a lazy thenable, and
    // returning it unawaited would run the statement after the scope has already closed.
    const rows = await withWorkspaceScope(workspaceId, async () =>
      await scopedDb
        .select({ role: workspace_users.role })
        .from(workspace_users)
        .where(and(eq(workspace_users.workspace_id, workspaceId), eq(workspace_users.user_id, userId)))
        .limit(1),
    );
    return (rows[0]?.role as WorkspaceRole | undefined) ?? null;
  };
  const lookup: ApiKeyLookup = async (keyHash) => {
    const rows = await db
      .select({
        id: api_keys.id,
        workspace_id: api_keys.workspace_id,
        user_id: api_keys.user_id,
        scopes: api_keys.scopes,
        revoked_at: api_keys.revoked_at,
      })
      .from(api_keys)
      .where(eq(api_keys.key_hash, keyHash))
      .limit(1);
    const r = rows[0];
    if (r === undefined) return null;
    // r4-api-workspace-members: api_keys.user_id + workspace_id → role. No user (a minted
    // key) or no membership → 'member'.
    const role = r.user_id === null ? null : await memberRole(r.workspace_id, r.user_id);
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      userId: r.user_id,
      // M10 (EC-1): resolveScopes subsumes NULL-backfill AND coerces a
      // malformed non-array JSONB to the default; a non-null array passes
      // through verbatim (no-widen — an M12 limited key keeps its stored set).
      role: role ?? 'member',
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
  // M12 — single-use bootstrap: an env token that authenticates as a synthetic
  // platform-admin ONLY while admin_bootstrap.consumed=false (the mint handler
  // flips it consume-first). Empty/whitespace env → disabled (fail-closed).
  const bootstrapToken = env[BOOTSTRAP_TOKEN_ENV];
  const bootstrapEnabled = bootstrapToken !== undefined && bootstrapToken.trim() !== '';

  return {
    async resolvePrincipal(token: string): Promise<Principal | null> {
      const fromDb = await apiKeyVerifier.resolvePrincipal(token);
      if (fromDb !== null) return fromDb;
      // Legacy compat bridge: LOOPKNOWLEDGE_API_KEY → default workspace.
      const fromLegacy = legacyVerifier ? await legacyVerifier.resolvePrincipal(token) : null;
      if (fromLegacy !== null) return fromLegacy;
      // M12 bootstrap bridge: only when the token matches the env bootstrap token
      // (constant-time) AND the bootstrap has not been consumed. The DB is only
      // queried in that narrow case — no per-request cost for normal tokens.
      if (bootstrapEnabled && token !== '' && tokensMatch(token, bootstrapToken)) {
        if (await isBootstrapAllowed(pool)) {
          return {
            workspaceId: DEFAULT_WORKSPACE_ID,
            userId: BOOTSTRAP_SUBJECT,
            role: 'member',
            scopes: ['rag:platform-admin'],
          };
        }
      }
      return null;
    },
    async verify(token: string): Promise<boolean> {
      return (await this.resolvePrincipal(token)) !== null;
    },
  };
}

export { hashApiKey };
