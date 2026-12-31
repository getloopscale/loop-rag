/**
 * r4-api-workspace-members P2 — unit tests for the role authorization layer:
 * `roleSatisfies` (the rank comparison) and `requireRole` (the 403 gate).
 *
 * `requireRole` is exercised through a tiny Hono app whose Principal is injected
 * by a stub middleware, so the test isolates the role gate from token parsing.
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import type { AuthVerifier, Principal, WorkspaceRole } from '../auth/auth-verifier.js';
import { roleSatisfies } from '../auth/auth-verifier.js';
import { RAG_DATA_SCOPES } from '../auth/scope-hierarchy.js';
import { bearerAuth, getPrincipal, parseRequireCredentialEnv, type RagScope, requireRole, requireScopeOnPrincipal, SCOPE_GUARD_MARKER } from './auth.js';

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

  // Issue #241 — on dev-public every Bearer answered 503 and the pod logged nothing about
  // why: the cause (`relation "api_keys" does not exist`) was swallowed by this catch.
  it('logs the error it maps to 503', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const cause = Object.assign(new Error('relation "api_keys" does not exist'), { code: '42P01' });
    const failingVerifier: AuthVerifier = {
      resolvePrincipal: () => Promise.reject(cause),
      verify: () => Promise.resolve(true),
    };
    const app = new Hono();
    app.use('/v1/*', bearerAuth(failingVerifier, { logger }));
    app.get('/v1/ping', (c) => c.json({ ok: true }));

    const response = await app.request('/v1/ping', { headers: { Authorization: 'Bearer rag_live_secret_value' } });

    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After'), 'a client knows that it can try again').toBe('1');
    expect(logger.error).toHaveBeenCalledWith(
      { error_name: 'Error', error_message: 'relation "api_keys" does not exist', error_code: '42P01' },
      'credential_resolution_failed',
    );
  });

  it('never writes the presented token to the log', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const failingVerifier: AuthVerifier = {
      resolvePrincipal: () => Promise.reject(new Error('connection terminated')),
      verify: () => Promise.resolve(true),
    };
    const app = new Hono();
    app.use('/v1/*', bearerAuth(failingVerifier, { logger }));
    app.get('/v1/ping', (c) => c.json({ ok: true }));

    await app.request('/v1/ping', { headers: { Authorization: 'Bearer rag_live_secret_value' } });

    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('rag_live_secret_value');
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

  it('dev-mode default Principal (auth disabled — LOOPRAG_API_KEY unset) carries RAG_DATA_SCOPES, no admin', async () => {
    const saved = process.env['LOOPRAG_API_KEY'];
    delete process.env['LOOPRAG_API_KEY']; // force the auth-disabled dev-mode branch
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
      if (saved === undefined) delete process.env['LOOPRAG_API_KEY'];
      else process.env['LOOPRAG_API_KEY'] = saved;
    }
  });
});

describe('parseRequireCredentialEnv (M13 — strict true/1 only)', () => {
  it('enables on true/1/TRUE/padded (case-insensitive, trimmed)', () => {
    for (const v of ['true', '1', 'TRUE', 'True', ' 1 ', '  true  ']) {
      expect(parseRequireCredentialEnv(v), `"${v}" should enable`).toBe(true);
    }
  });

  it('disables on everything else (false/0/yes/on/2/empty/whitespace/undefined)', () => {
    for (const v of ['false', '0', 'yes', 'on', '2', '', '   ', 'enabled']) {
      expect(parseRequireCredentialEnv(v), `"${v}" should disable`).toBe(false);
    }
    expect(parseRequireCredentialEnv(undefined)).toBe(false);
  });
});

describe('bearerAuth fail-closed multi-tenant mode (M13)', () => {
  /** Run body with LOOPRAG_API_KEY unset (the no-credential-config path). */
  async function withoutApiKey(body: () => Promise<void>): Promise<void> {
    const saved = process.env['LOOPRAG_API_KEY'];
    delete process.env['LOOPRAG_API_KEY'];
    try {
      await body();
    } finally {
      if (saved === undefined) delete process.env['LOOPRAG_API_KEY'];
      else process.env['LOOPRAG_API_KEY'] = saved;
    }
  }

  it('no credential configured + require → 401 CREDENTIAL_REQUIRED + WWW-Authenticate (invariant #5)', async () => {
    await withoutApiKey(async () => {
      const app = new Hono();
      app.use('/v1/*', bearerAuth(undefined, { requireCredential: true }));
      app.get('/v1/ping', (c) => c.json({ ok: true }));
      const res = await app.request('/v1/ping');
      expect(res.status).toBe(401);
      expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
      expect(await res.json()).toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
    });
  });

  it('present-but-invalid token + require → 401 (a DIFFERENT body than CREDENTIAL_REQUIRED)', async () => {
    const nullVerifier: AuthVerifier = {
      resolvePrincipal: () => Promise.resolve(null),
      verify: () => Promise.resolve(false),
    };
    const app = new Hono();
    app.use('/v1/*', bearerAuth(nullVerifier, { requireCredential: true }));
    app.get('/v1/ping', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/ping', { headers: { Authorization: 'Bearer bad' } });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code?: string; error?: string };
    expect(body.code).toBeUndefined(); // NOT CREDENTIAL_REQUIRED
    expect(body.error).toBe('unauthorized');
  });

  it('verifier throws + require → 503 (unchanged, never a default Principal)', async () => {
    const throwing: AuthVerifier = {
      resolvePrincipal: () => Promise.reject(new Error('Postgres down')),
      verify: () => Promise.resolve(true),
    };
    const app = new Hono();
    app.use('/v1/*', bearerAuth(throwing, { requireCredential: true }));
    app.get('/v1/ping', (c) => c.json({ ok: true }));
    const res = await app.request('/v1/ping', { headers: { Authorization: 'Bearer x' } });
    expect(res.status).toBe(503);
  });

  it('exempt path (healthz) stays 200 under require (EC-2 — probe not locked out)', async () => {
    await withoutApiKey(async () => {
      const app = new Hono();
      app.use('/v1/*', bearerAuth(undefined, { requireCredential: true }));
      app.get('/v1/healthz', (c) => c.json({ status: 'ok' }));
      const res = await app.request('/v1/healthz');
      expect(res.status).toBe(200);
    });
  });

  it('exempt path (version) stays 200 under require — build info is public', async () => {
    await withoutApiKey(async () => {
      const app = new Hono();
      app.use('/v1/*', bearerAuth(undefined, { requireCredential: true }));
      app.get('/v1/version', (c) => c.json({ git_sha: 'abc' }));
      const res = await app.request('/v1/version');
      expect(res.status).toBe(200);
    });
  });

  it('backward compat: no config + require OFF → the dev-default owner Principal resolves (200)', async () => {
    await withoutApiKey(async () => {
      const app = new Hono();
      let role: string | undefined;
      app.use('/v1/*', bearerAuth(undefined, { requireCredential: false }));
      app.get('/v1/ping', (c) => {
        role = getPrincipal(c).role;
        return c.json({ ok: true });
      });
      const res = await app.request('/v1/ping');
      expect(res.status).toBe(200);
      expect(role).toBe('owner');
    });
  });

  it('EC-1: an explicit opts.requireCredential=false overrides a truthy env (?? precedence)', async () => {
    await withoutApiKey(async () => {
      const savedReq = process.env['LOOPRAG_REQUIRE_CREDENTIAL'];
      process.env['LOOPRAG_REQUIRE_CREDENTIAL'] = 'true';
      try {
        const app = new Hono();
        app.use('/v1/*', bearerAuth(undefined, { requireCredential: false }));
        app.get('/v1/ping', (c) => c.json({ ok: true }));
        const res = await app.request('/v1/ping');
        expect(res.status).toBe(200); // explicit false wins over env 'true'
      } finally {
        if (savedReq === undefined) delete process.env['LOOPRAG_REQUIRE_CREDENTIAL'];
        else process.env['LOOPRAG_REQUIRE_CREDENTIAL'] = savedReq;
      }
    });
  });

  it('EC-2: single-key mode (LOOPRAG_API_KEY set) + require → valid token 200, missing header → 401 unauthorized (NOT CREDENTIAL_REQUIRED)', async () => {
    const saved = process.env['LOOPRAG_API_KEY'];
    process.env['LOOPRAG_API_KEY'] = 'single-key-secret';
    try {
      const app = new Hono();
      app.use('/v1/*', bearerAuth(undefined, { requireCredential: true }));
      app.get('/v1/ping', (c) => c.json({ ok: true }));
      // valid token → 200: the no-config gate is skipped when apiKey is set.
      const ok = await app.request('/v1/ping', { headers: { Authorization: 'Bearer single-key-secret' } });
      expect(ok.status).toBe(200);
      // missing header → 401 via the existing path, NOT the CREDENTIAL_REQUIRED gate
      // (proves the fail-closed gate is scoped to the no-config branch only).
      const missing = await app.request('/v1/ping');
      expect(missing.status).toBe(401);
      const body = (await missing.json()) as { code?: string; error?: string };
      expect(body.code).toBeUndefined();
      expect(body.error).toBe('unauthorized');
    } finally {
      if (saved === undefined) delete process.env['LOOPRAG_API_KEY'];
      else process.env['LOOPRAG_API_KEY'] = saved;
    }
  });
});
