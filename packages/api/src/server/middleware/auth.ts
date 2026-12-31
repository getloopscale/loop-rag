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
import { ACT_FOR_USER_SCOPE, RAG_DATA_SCOPES, scopeSatisfies } from '../auth/scope-hierarchy.js';
import { createJsonLogger, type Logger } from '../shared/logger.js';

const BEARER_RE = /^bearer\s+(.+)$/i;

/** Context-variable key under which the resolved Principal is stored. */
const PRINCIPAL_KEY = 'principal';

/**
 * Paths under /v1/* that are auth-exempt (healthz, version, openapi spec).
 *
 * EXPORTED on purpose (#187 follow-up). The scope-guard completeness test
 * (`tests/contract/router-scope-completeness.test.ts`) kept its OWN copy of this list, and the two
 * diverged: `/v1/healthz/ready` and `/v1/version` were added here and not there, leaving that test
 * RED on the tree, reporting as "ungated" two routes whose exemption is deliberate and is declared
 * in this file and in `rate-limit.ts`.
 *
 * Two sources of truth for "which routes are public", one of them lying, is worse than no
 * check at all: the constant red teaches the team to ignore the gate that protects against CWE-441.
 * Consuming this constant makes a new route covered on both sides by construction.
 */
export const AUTH_EXEMPT_PATHS = new Set([
  // B-116 — the ecosystem-canonical spellings, alongside the `healthz` pair they mirror. Adding
  // them HERE rather than at each consumer is what the comment above argues for: this set is the
  // single source both the auth gate and the rate limiter read, so a new probe is covered on both
  // sides by construction instead of by remembering.
  '/v1/health',
  '/v1/health/ready',
  '/v1/healthz',
  '/v1/healthz/ready',
  '/v1/version',
  '/v1/openapi.json',
]);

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
 * M11 — marker set on every `requireRole` handler so the router-completeness test
 * can assert a role-gated route ACTUALLY carries a role gate (not merely trust it
 * by path prefix). Symmetric to {@link SCOPE_GUARD_MARKER} — closes the role-axis
 * blind spot so un-gating an admin verb fails the build too.
 */
export const ROLE_GUARD_MARKER: unique symbol = Symbol('rag.roleGuard');

/**
 * r4-api-workspace-members — authz middleware. Returns 403 `insufficient_role`
 * when the request's Principal role is below `min`. Mount on management routes
 * (api_keys, members) AFTER the auth middleware. RAG routes do NOT use this —
 * any member may use them.
 */
export function requireRole(min: WorkspaceRole): MiddlewareHandler {
  const guard: MiddlewareHandler = async (c, next): Promise<void | Response> => {
    const { role } = getPrincipal(c);
    if (!roleSatisfies(role, min)) {
      return c.json(
        { error: 'insufficient_role', required: min, actual: role },
        403,
      );
    }
    await next();
  };
  return Object.assign(guard, { [ROLE_GUARD_MARKER]: min });
}

/** Whether the request may see what only the people in charge may. See `requireAdminOrPlatform`. */
export const isAdminOrPlatform = (c: Context): boolean =>
  getPrincipal(c).scopes.includes(ACT_FOR_USER_SCOPE) || roleSatisfies(getPrincipal(c).role, 'admin');

/**
 * For what only the people in charge may see, on routes that the console calls too. The credential of
 * the platform has no role: it speaks for the person of each request, and the platform checks the role
 * of that person before it calls.
 */
export function requireAdminOrPlatform(): MiddlewareHandler {
  const byRole = requireRole('admin');
  const guard: MiddlewareHandler = async (c, next): Promise<void | Response> =>
    getPrincipal(c).scopes.includes(ACT_FOR_USER_SCOPE) ? next() : byRole(c, next);
  return Object.assign(guard, { [ROLE_GUARD_MARKER]: 'admin' });
}

/**
 * The `rag:` scopes a route may require. `platform-admin` is granted to a
 * credential but never *required* by a route (it only implies `rag:admin`), so it
 * is intentionally excluded — typing the param prevents a silent-403 typo.
 */
export type RagScope = 'rag:read' | 'rag:write' | 'rag:delete' | 'rag:admin';

/**
 * M11 edge-perverb-enforcement — marker set on every `requireScopeOnPrincipal`
 * handler so the router-completeness test can detect, deterministically, that a
 * route is scope-gated (no brittle handler-count heuristic). Invisible to
 * runtime behavior — just a function property carrying the required scope.
 */
export const SCOPE_GUARD_MARKER: unique symbol = Symbol('rag.scopeGuard');

/**
 * M11 — per-verb scope gate (the CWE-441 application half). Mounted AFTER
 * `bearerAuth` (so 401 precedes 403) on EVERY data route. Copied from loopmem
 * `auth/middleware.ts:80-97` (`memory:`→`rag:`, Rule 9). Because
 * `rag:platform-admin` implies ONLY `rag:admin` (M10 `scopeSatisfies`), the
 * gateway's provisioning credential is 403 on every data verb — least privilege
 * (NIST AC-6). The scope axis is independent of the role axis (`requireRole`).
 */
export function requireScopeOnPrincipal(required: RagScope): MiddlewareHandler {
  const guard: MiddlewareHandler = async (c, next): Promise<void | Response> => {
    const { scopes } = getPrincipal(c);
    if (!scopeSatisfies(scopes, required)) {
      return c.json(
        {
          code: 'INSUFFICIENT_SCOPE',
          message: `Required scope "${required}" not held by this credential.`,
          required,
          actual: scopes,
        },
        403,
      );
    }
    await next();
  };
  return Object.assign(guard, { [SCOPE_GUARD_MARKER]: required });
}

/**
 * M13 edge-fail-closed — parse `LOOPRAG_REQUIRE_CREDENTIAL`. Only the literal
 * `"true"` (case-insensitive) or `"1"` (trimmed) enable fail-closed multi-tenant
 * mode; everything else (incl. `"false"`, `"0"`, `"yes"`, empty, whitespace,
 * unset) leaves the legacy single-tenant dev-default. Copied from loopmem
 * `auth/middleware.ts:125-129` (Rule 9). STRICT by design — a loose truthy check
 * would enable on `"false"` OR silently fail to enable on `"1"`.
 */
export function parseRequireCredentialEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === '1';
}

/**
 * The log fields for a credential-resolution failure: the error's class, message and —
 * when the driver supplies one — its SQLSTATE. Built from the error alone, so the token
 * the caller presented can never reach the log through this path.
 */
function describeResolutionFailure(err: unknown): Record<string, string> {
  const error = err instanceof Error ? err : new Error(String(err));
  const code = (error as { code?: unknown }).code;
  return {
    error_name: error.name,
    error_message: error.message,
    ...(typeof code === 'string' ? { error_code: code } : {}),
  };
}

/**
 * Build the bearer-auth middleware.
 *
 * @param verifier — optional override for testing or future auth impls.
 *   When omitted, constructs a BearerAuthVerifier from LOOPRAG_API_KEY env.
 *   When LOOPRAG_API_KEY is undefined → middleware passes through (auth disabled).
 * @param opts.requireCredential — M13 fail-closed multi-tenant mode. When true,
 *   a no-credential-configured request returns 401 instead of collapsing to the
 *   privileged default owner Principal (invariant #5). Defaults from
 *   `LOOPRAG_REQUIRE_CREDENTIAL` (read once at construction — hoisted); pass
 *   explicitly for deterministic tests (an explicit `false` overrides the env).
 * @param opts.logger — where a credential-resolution failure is reported before the
 *   middleware answers 503 (issue #241). Defaults to the JSON stdout logger.
 */
export function bearerAuth(
  verifier?: AuthVerifier,
  opts: { readonly requireCredential?: boolean; readonly logger?: Logger } = {},
): MiddlewareHandler {
  const requireCredential =
    opts.requireCredential ?? parseRequireCredentialEnv(process.env['LOOPRAG_REQUIRE_CREDENTIAL']);
  const logger = opts.logger ?? createJsonLogger();
  return async (c, next): Promise<void | Response> => {
    // Auth-exempt paths skip auth even when enabled (healthz/openapi stay public,
    // even under fail-closed mode — a locked-out liveness probe breaks orchestration).
    if (AUTH_EXEMPT_PATHS.has(c.req.path)) {
      await next();
      return;
    }

    // Resolve verifier: explicit > env-derived > disabled.
    const apiKey = readApiKey();
    if (verifier === undefined && apiKey === undefined) {
      // M13: fail-closed multi-tenant mode forbids the no-credential DEFAULT
      // collapse — a misconfigured multi-tenant deployment MUST reject rather than
      // silently grant the `default` owner workspace (invariant #5).
      if (requireCredential) {
        c.header('WWW-Authenticate', 'Bearer');
        return c.json(
          { code: 'CREDENTIAL_REQUIRED', message: 'A credential is required (multi-tenant mode).' },
          401,
        );
      }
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
    } catch (err) {
      // Issue #241: this catch used to be bare, so every Bearer answered 503 while the pod
      // logged nothing — the cause on dev-public was `relation "api_keys" does not exist`,
      // readable only by attaching to the database. Name the cause; never the token.
      logger.error(describeResolutionFailure(err), 'credential_resolution_failed');
      return c.json(
        { error: 'service_unavailable', message: 'Authentication backend unavailable' },
        503,
        { 'Retry-After': '1' },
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
