/**
 * M11 T3.1 — router-completeness: EVERY concrete `/v1/*` data route MUST carry a
 * `requireScopeOnPrincipal` guard (detected via `SCOPE_GUARD_MARKER`) OR be in the
 * role-gated / exempt allowlist. A newly-added ungated route fails the build.
 *
 * Robustness (edge-case EC-1/EC-2/EC-4): the app is built with injected
 * retriever+embedder stubs so the CONDITIONALLY-registered read routes
 * (retrievals/answers/answers-stream, app.ts:494-509) actually mount; wildcard /
 * `ALL` entries (global `/v1/*` middleware) are skipped; the scanner is proven by
 * positive + negative control probes.
 */
import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pipeline } from 'looprag-core/pipeline';
import type { Retriever } from 'looprag-core/retrievers';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { AUTH_EXEMPT_PATHS, requireRole, requireScopeOnPrincipal, ROLE_GUARD_MARKER, SCOPE_GUARD_MARKER } from '../../src/server/middleware/auth.js';

const DATA_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
// SINGLE SOURCE: the PRODUCTION exemption list (`auth.ts`), not a copy.
//
// This test kept its own Set, and the two diverged: `/v1/healthz/ready` and `/v1/version` were
// exempted in `auth.ts` and in `rate-limit.ts` and not here, so the test started reporting them as
// "ungated": permanent RED on the tree over two routes whose exemption is deliberate. A gate that
// shouts for no reason gets switched off, and this one protects against CWE-441.
//
// Consuming the constant, a route exempted in production is covered on both sides by construction;
// and a route exempted by MISTAKE in production shows up here as an exemption: visible in review, instead
// of silent. It is the same move as `sw-bff-paths.ts` (loop-console#203), where the duplication between two
// lists was the cause of the recurrence.
const EXEMPT = AUTH_EXEMPT_PATHS;
// M17: /v1/analytics moved from role-gated to scope-gated (rag:read) — aligned with
// loopmem's memory:read-gated metrics. It is now checked as a normal data route.
const ROLE_GATED_PREFIXES = ['/v1/members', '/v1/api_keys'];

function isRoleGatedPath(path: string): boolean {
  return ROLE_GATED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

function anyHandlerHasMarker(handlers: readonly unknown[], marker: symbol): boolean {
  return handlers.some(
    (h) => typeof h === 'function' && (h as unknown as Record<symbol, unknown>)[marker] !== undefined,
  );
}

/**
 * Return the "METHOD /path" of every concrete /v1 route that is NOT properly
 * gated: a data route must carry a SCOPE guard; a role-gated-prefix route must
 * carry a ROLE guard (asserted, not prefix-trusted — closes the role-axis blind
 * spot). Exempt paths (healthz/openapi) are skipped.
 */
function ungatedRoutes(routes: readonly { method: string; path: string; handler: unknown }[]): string[] {
  const handlersByKey = new Map<string, unknown[]>();
  for (const r of routes) {
    if (!DATA_METHODS.has(r.method)) continue; // skip ALL (global middleware)
    if (!r.path.startsWith('/v1/')) continue;
    if (r.path.includes('*')) continue; // skip wildcard mounts
    const key = `${r.method} ${r.path}`;
    (handlersByKey.get(key) ?? handlersByKey.set(key, []).get(key)!).push(r.handler);
  }
  const ungated: string[] = [];
  for (const [key, handlers] of handlersByKey) {
    const path = key.slice(key.indexOf(' ') + 1);
    if (EXEMPT.has(path)) continue;
    const gated = isRoleGatedPath(path)
      ? anyHandlerHasMarker(handlers, ROLE_GUARD_MARKER) // admin surface MUST carry a role gate
      : anyHandlerHasMarker(handlers, SCOPE_GUARD_MARKER); // data route MUST carry a scope gate
    if (!gated) ungated.push(key);
  }
  return ungated.sort();
}

function makeStubRetriever(): Retriever {
  return { retrieve: vi.fn(() => Promise.resolve([])) };
}

/** Build the app with ALL conditional routes mounted (retriever + pipeline present). */
function fullApp() {
  // A cast stub is enough — the completeness test never invokes the handlers; it
  // only needs `retriever`/`pipeline` non-undefined so answers/answers-stream mount.
  const pipeline = { run: vi.fn() } as unknown as Pipeline;
  return createApp({
    retriever: makeStubRetriever(),
    embedder: createStubEmbedder({ dimensions: 1536 }),
    pipeline,
  });
}

describe('router scope-guard completeness (M11 T3.1 — CWE-441 data half)', () => {
  it('every concrete /v1 data route has a scope guard OR a role/exempt allowlist entry', () => {
    const app = fullApp();
    const ungated = ungatedRoutes(app.routes);
    expect(ungated, `ungated /v1 routes (add requireScopeOnPrincipal or allowlist):\n${ungated.join('\n')}`).toEqual([]);
  });

  it('the conditionally-registered read routes ARE mounted (EC-1) and guarded', () => {
    const app = fullApp();
    const keys = new Set(app.routes.filter((r) => DATA_METHODS.has(r.method)).map((r) => `${r.method} ${r.path}`));
    for (const k of ['POST /v1/retrievals', 'POST /v1/answers', 'POST /v1/answers/stream']) {
      expect(keys.has(k), `${k} must be mounted`).toBe(true);
    }
    // and none of them is in the ungated list
    const ungated = ungatedRoutes(app.routes);
    expect(ungated).not.toContain('POST /v1/retrievals');
    expect(ungated).not.toContain('POST /v1/answers');
  });

  it('the webhook_endpoints routes (previously ZERO authz) are now guarded (EC-3)', () => {
    const app = fullApp();
    const ungated = ungatedRoutes(app.routes);
    for (const k of [
      'POST /v1/webhook_endpoints',
      'GET /v1/webhook_endpoints',
      'PATCH /v1/webhook_endpoints/:id',
      'DELETE /v1/webhook_endpoints/:id',
    ]) {
      expect(ungated, `${k} must be guarded`).not.toContain(k);
    }
  });

  // Positive + negative control (EC-4): prove the scanner itself works, using the
  // SAME requireScopeOnPrincipal/SCOPE_GUARD_MARKER the app uses.
  it('scanner DETECTS a guarded probe route (positive control)', () => {
    const probe = new Hono();
    probe.get('/v1/probe_guarded', requireScopeOnPrincipal('rag:read'), (c) => c.json({}));
    expect(ungatedRoutes(probe.routes)).not.toContain('GET /v1/probe_guarded');
  });

  it('scanner FLAGS an unguarded probe route (negative control)', () => {
    const probe = new Hono();
    probe.get('/v1/probe_open', (c) => c.json({}));
    expect(ungatedRoutes(probe.routes)).toContain('GET /v1/probe_open');
  });

  // Role axis (MEDIUM fix): admin surfaces must ACTUALLY carry requireRole — not
  // be trusted by path prefix. A future un-gated admin verb fails the build too.
  it('the admin surfaces carry a role guard (role-axis completeness)', () => {
    const app = fullApp();
    const roleKeys = new Set(
      app.routes
        .filter((r) => DATA_METHODS.has(r.method) && (r.handler as unknown as Record<symbol, unknown>)[ROLE_GUARD_MARKER] !== undefined)
        .map((r) => `${r.method} ${r.path}`),
    );
    for (const k of [
      'GET /v1/members', 'POST /v1/members', 'PATCH /v1/members/:user_id', 'DELETE /v1/members/:user_id',
      'POST /v1/api_keys', 'GET /v1/api_keys', 'DELETE /v1/api_keys/:id',
    ]) {
      expect(roleKeys.has(k), `${k} must carry requireRole`).toBe(true);
    }
  });

  it('scanner FLAGS a role-gated-prefix route missing its role guard (negative control)', () => {
    const probe = new Hono();
    probe.get('/v1/members', (c) => c.json({})); // role-gated prefix, NO requireRole
    expect(ungatedRoutes(probe.routes)).toContain('GET /v1/members');
  });

  it('scanner DETECTS a role-guarded admin probe route (positive control)', () => {
    const probe = new Hono();
    probe.get('/v1/members', requireRole('admin'), (c) => c.json({}));
    expect(ungatedRoutes(probe.routes)).not.toContain('GET /v1/members');
  });
});
