/**
 * r4-api-workspace-members P2 — unit tests for the role authorization layer:
 * `roleSatisfies` (the rank comparison) and `requireRole` (the 403 gate).
 *
 * `requireRole` is exercised through a tiny Hono app whose Principal is injected
 * by a stub middleware, so the test isolates the role gate from token parsing.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AuthVerifier, Principal, WorkspaceRole } from '../auth/auth-verifier.js';
import { roleSatisfies } from '../auth/auth-verifier.js';
import { RAG_DATA_SCOPES } from '../auth/scope-hierarchy.js';
import { bearerAuth, getPrincipal, type RagScope, requireRole, requireScopeOnPrincipal, SCOPE_GUARD_MARKER } from './auth.js';

describe('roleSatisfies', () => {
  it('owner satisfies every minimum', () => {
    expect(roleSatisfies('owner', 'owner')).toBe(true);
    expect(roleSatisfies('owner', 'admin')).toBe(true);
    expect(roleSatisfies('owner', 'member')).toBe(true);
  });

  it('admin satisfies admin and member but not owner', () => {
    expect(roleSatisfies('admin', 'owner')).toBe(false);
    expect(roleSatisfies('admin', 'admin')).toBe(true);
    expect(roleSatisfies('admin', 'member')).toBe(true);
  });

  it('member satisfies only member', () => {
    expect(roleSatisfies('member', 'owner')).toBe(false);
    expect(roleSatisfies('member', 'admin')).toBe(false);
    expect(roleSatisfies('member', 'member')).toBe(true);
  });
});

/** Build a Hono app that injects `role` as the Principal, then gates on `min`. */
function appWithRole(role: WorkspaceRole, min: WorkspaceRole) {
  const app = new Hono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    const principal: Principal = { workspaceId: 'ws1', userId: 'u1', role, scopes: ['rag:read', 'rag:write', 'rag:delete'] };
    c.set('principal', principal);
    await next();
  });
  app.get('/guarded', requireRole(min), (c) => c.json({ ok: true }));
  return app;
}

describe('requireRole', () => {
  it('passes through when the role meets the minimum', async () => {
    const res = await appWithRole('admin', 'admin').request('/guarded');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('passes through when the role exceeds the minimum', async () => {
    const res = await appWithRole('owner', 'admin').request('/guarded');
    expect(res.status).toBe(200);
  });

  it('returns 403 insufficient_role when the role is below the minimum', async () => {
    const res = await appWithRole('member', 'admin').request('/guarded');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'insufficient_role', required: 'admin', actual: 'member' });
  });

  it('owner-gated route rejects an admin (403)', async () => {
    const res = await appWithRole('admin', 'owner').request('/guarded');
    expect(res.status).toBe(403);
  });
});

describe('bearerAuth — infra failure fails closed (F-auth-1)', () => {
  it('returns 503 (not 500, not a default-owner Principal) when resolvePrincipal throws', async () => {
    const throwingVerifier: AuthVerifier = {
      resolvePrincipal: () => Promise.reject(new Error('connection terminated: Postgres down')),
      verify: () => Promise.resolve(true),
    };
    const app = new Hono();
    app.use('/v1/*', bearerAuth(throwingVerifier));
    app.get('/v1/ping', (c) => c.json({ ok: true }));

    const res = await app.request('/v1/ping', { headers: { Authorization: 'Bearer anything' } });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'service_unavailable' });
  });
});

describe('requireScopeOnPrincipal (M11 — per-verb scope gate)', () => {
  /** Build an app whose Principal carries `scopes`, gated by `required`. */
  function appWithScopes(scopes: readonly string[], required: RagScope) {
    const app = new Hono<{ Variables: { principal: Principal } }>();
    app.use('*', async (c, next) => {
      c.set('principal', { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes });
      await next();
    });
    app.get('/guarded', requireScopeOnPrincipal(required), (c) => c.json({ ok: true }));
    return app;
  }

  it('passes through when the scope is present', async () => {
    const res = await appWithScopes(['rag:read'], 'rag:read').request('/guarded');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('returns 403 INSUFFICIENT_SCOPE {required, actual} when the scope is absent', async () => {
    const res = await appWithScopes(['rag:read'], 'rag:write').request('/guarded');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      code: 'INSUFFICIENT_SCOPE',
      message: 'Required scope "rag:write" not held by this credential.',
      required: 'rag:write',
      actual: ['rag:read'],
    });
  });

  it('platform-admin is 403 on every data verb (least privilege — NIST AC-6)', async () => {
    const verbs: RagScope[] = ['rag:read', 'rag:write', 'rag:delete'];
    for (const verb of verbs) {
      const res = await appWithScopes(['rag:platform-admin'], verb).request('/guarded');
      expect(res.status, `platform-admin must 403 on ${verb}`).toBe(403);
    }
  });

  it('the returned handler carries SCOPE_GUARD_MARKER === required (completeness seam)', () => {
    const guard = requireScopeOnPrincipal('rag:delete') as unknown as Record<symbol, string>;
    expect(guard[SCOPE_GUARD_MARKER]).toBe('rag:delete');
  });
});

describe('default-site scopes (M10 T3.2 — two-axis, least privilege)', () => {
  it('getPrincipal default (no principal set) resolves RAG_DATA_SCOPES, no admin on the scope axis', async () => {
    const app = new Hono();
    let captured: Principal | undefined;
    app.get('/x', (c) => {
      captured = getPrincipal(c);
      return c.json({ ok: true });
    });
    await app.request('/x');
    expect(captured?.scopes).toEqual([...RAG_DATA_SCOPES]);
    expect(captured?.scopes).not.toContain('rag:admin');
    expect(captured?.scopes).not.toContain('rag:platform-admin');
  });

  it('dev-mode default Principal (auth disabled — LOOPKNOWLEDGE_API_KEY unset) carries RAG_DATA_SCOPES, no admin', async () => {
    const saved = process.env['LOOPKNOWLEDGE_API_KEY'];
    delete process.env['LOOPKNOWLEDGE_API_KEY']; // force the auth-disabled dev-mode branch
    try {
      const app = new Hono();
      let captured: Principal | undefined;
      app.use('/v1/*', bearerAuth());
      app.get('/v1/x', (c) => {
        captured = getPrincipal(c);
        return c.json({ ok: true });
      });
      await app.request('/v1/x');
      expect(captured?.scopes).toEqual([...RAG_DATA_SCOPES]);
      expect(captured?.scopes).not.toContain('rag:admin');
      expect(captured?.scopes).not.toContain('rag:platform-admin');
    } finally {
      if (saved === undefined) delete process.env['LOOPKNOWLEDGE_API_KEY'];
      else process.env['LOOPKNOWLEDGE_API_KEY'] = saved;
    }
  });
});
