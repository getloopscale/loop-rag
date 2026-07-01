/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.3 — bearerAuth middleware.
 *
 * Mirrors `loopmem` src/server/auth/middleware.ts. Hono
 * MiddlewareHandler that enforces Bearer auth per RFC 6750 § 2.1.
 *
 * Mount order matters: auth-exempt routes (healthz) MUST be registered
 * BEFORE this middleware in Hono's middleware chain.
 */
import type { Context, MiddlewareHandler } from 'hono';

import type { AuthVerifier, Principal, WorkspaceRole } from '../auth/auth-verifier.js';
import { DEFAULT_OWNER_USER_ID, DEFAULT_WORKSPACE_ID, roleSatisfies } from '../auth/auth-verifier.js';
import { BearerAuthVerifier, readApiKey } from '../auth/bearer-verifier.js';
import { RAG_DATA_SCOPES } from '../auth/scope-hierarchy.js';

const BEARER_RE = /^bearer\s+(.+)$/i;

/** Context-variable key under which the resolved Principal is stored. */
const PRINCIPAL_KEY = 'principal';

/** Paths under /v1/* that are auth-exempt (healthz, openapi spec). */
const AUTH_EXEMPT_PATHS = new Set(['/v1/healthz', '/v1/openapi.json']);

/**
 * r4-api-workspace-isolation — read the request's Principal. Defaults to the
 * `"default"` workspace when none was set (dev mode / exempt paths that still
 * touch a repository). Handlers MUST use this to scope every repository call.
 */
export function getPrincipal(c: Context): Principal {
  const p = c.get(PRINCIPAL_KEY) as Principal | undefined;
  return (
    p ?? {
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: DEFAULT_OWNER_USER_ID,
      role: 'owner',
      scopes: [...RAG_DATA_SCOPES],
    }
  );
}

/**
 * Non-defaulting Principal accessor — returns `undefined` when no Principal was
 * set (auth-exempt paths like healthz, or unauthenticated 401s). Unlike
 * {@link getPrincipal}, it does NOT synthesize a default owner. Used by the
 * observability middleware, which must distinguish "no principal" (omit
 * workspace.id from the span/log) from an authenticated request.
 */
export function peekPrincipal(c: Context): Principal | undefined {
  return c.get(PRINCIPAL_KEY) as Principal | undefined;
}

/**
 * r4-api-workspace-members — authz middleware. Returns 403 `insufficient_role`
 * when the request's Principal role is below `min`. Mount on management routes
 * (api_keys, members) AFTER the auth middleware. RAG routes do NOT use this —
 * any member may use them.
 */
export function requireRole(min: WorkspaceRole): MiddlewareHandler {
  return async (c, next): Promise<void | Response> => {
    const { role } = getPrincipal(c);
    if (!roleSatisfies(role, min)) {
      return c.json(
        { error: 'insufficient_role', required: min, actual: role },
        403,
      );
    }
    await next();
  };
}

/**
 * Build the bearer-auth middleware.
 *
 * @param verifier — optional override for testing or future auth impls.
 *   When omitted, constructs a BearerAuthVerifier from LOOPKNOWLEDGE_API_KEY env.
 *   When LOOPKNOWLEDGE_API_KEY is undefined → middleware passes through (auth disabled).
 */
export function bearerAuth(verifier?: AuthVerifier): MiddlewareHandler {
  return async (c, next): Promise<void | Response> => {
    // Auth-exempt paths skip auth even when enabled.
    if (AUTH_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    // Resolve verifier: explicit > env-derived > disabled.
    const apiKey = readApiKey();
    if (verifier === undefined && apiKey === undefined) {
      // Auth disabled — dev/alpha mode. Collapse to the default workspace's
      // seeded owner so downstream scoping + role gates have a Principal.
      c.set(PRINCIPAL_KEY, {
        workspaceId: DEFAULT_WORKSPACE_ID,
        userId: DEFAULT_OWNER_USER_ID,
        role: 'owner',
        scopes: [...RAG_DATA_SCOPES],
      });
      await next();
      return;
    }
    const effectiveVerifier = verifier ?? new BearerAuthVerifier(apiKey!);

    const authHeader = c.req.header('authorization');
    if (authHeader === undefined) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Missing Authorization header' }, 401);
    }

    const match = BEARER_RE.exec(authHeader);
    if (match === null) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Invalid Authorization scheme (expected Bearer)' }, 401);
    }

    const token = match[1]!;
    // r4-api-workspace-isolation: resolve the Principal (workspace), not just a
    // boolean. null → 401; success → inject for downstream repository scoping.
    // r4-api-workspace-members (F-auth-1): an infra failure in the role-join
    // lookup (e.g. Postgres down) MUST fail CLOSED with an explicit 503 — never
    // fall through to a default-owner Principal. The Principal stays unset.
    let principal: Principal | null;
    try {
      principal = await effectiveVerifier.resolvePrincipal(token);
    } catch {
      return c.json(
        { error: 'service_unavailable', message: 'Authentication backend unavailable' },
        503,
      );
    }
    if (principal === null) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json({ error: 'unauthorized', message: 'Invalid API key' }, 401);
    }

    c.set(PRINCIPAL_KEY, principal);
    await next();
  };
}
