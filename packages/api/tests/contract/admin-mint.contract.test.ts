/**
 * M12 T4.1/T4.2 — `/v1/admin/keys` mint surface contract tests.
 *
 * A stub AuthVerifier maps keys → Principals with specific scopes. Bootstrap is
 * tested at the handler level (a probe app + a fake consumer) since the pool-backed
 * consumer needs Postgres; the store-level role-pin (user_id=null) is proven in
 * `api-keys-store.test.ts` + the member-role→403 surface here.
 */
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { BOOTSTRAP_SUBJECT, type AuthVerifier, type Principal } from '../../src/server/auth/auth-verifier.js';
import { registerAdminKeysRoutes } from '../../src/server/handlers/admin-keys.js';
import { createInMemoryApiKeysRepository } from '../../src/server/store/api-keys-store.js';

const WS = 'default';
const K_ADMIN = 'k-admin'; // rag:admin scope, own workspace only
const K_PLATFORM = 'k-platform'; // rag:platform-admin — crosses tenants + mints admin
const K_MEMBER = 'k-member'; // member role + data scopes only — a minted-shaped key

const principals: Record<string, Principal> = {
  [K_ADMIN]: { workspaceId: WS, userId: 'u_admin', role: 'member', scopes: ['rag:admin'] },
  [K_PLATFORM]: { workspaceId: WS, userId: 'u_plat', role: 'member', scopes: ['rag:platform-admin'] },
  [K_MEMBER]: { workspaceId: WS, userId: 'u_mem', role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
};
const verifier: AuthVerifier = {
  resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null),
  verify: (t) => Promise.resolve(t in principals),
};

function bearer(k: string): { Authorization: string } {
  return { Authorization: `Bearer ${k}` };
}

let app: ReturnType<typeof createApp>;
beforeEach(() => {
  app = createApp({ authVerifier: verifier, apiKeysRepository: createInMemoryApiKeysRepository() });
});

async function post(key: string, body: unknown, query = ''): Promise<Response> {
  return app.request(`/v1/admin/keys${query}`, {
    method: 'POST',
    headers: { ...bearer(key), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /v1/admin/keys — mint (M12 T4.1)', () => {
  it('rag:admin mints a rag_live_ key with the requested scopes (returned once)', async () => {
    const res = await post(K_ADMIN, { name: 'tenant', scopes: ['rag:read', 'rag:write'] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { raw_key: string; key: { scopes: string[]; user_id: string | null } };
    expect(body.raw_key).toMatch(/^rag_live_/);
    expect(body.key.scopes).toEqual(['rag:read', 'rag:write']);
    expect(body.key.user_id).toBeNull(); // role=member pin
  });

  it('a member-role key (as a minted key resolves) is 403 on the management surface /v1/api_keys', async () => {
    const res = await app.request('/v1/api_keys', { headers: bearer(K_MEMBER) });
    expect(res.status).toBe(403); // requireRole('admin') — the role-pin's effect
  });

  it('a key without rag:admin scope is 403 on the mint surface', async () => {
    const res = await post(K_MEMBER, { name: 'x', scopes: ['rag:read'] });
    expect(res.status).toBe(403);
  });

  it('unknown scope → 422 listing the offender; empty scopes → 201 (zero-access)', async () => {
    const bad = await post(K_ADMIN, { name: 'x', scopes: ['rag:bogus'] });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { message: string }).message).toContain('rag:bogus');
    const empty = await post(K_ADMIN, { name: 'x', scopes: [] });
    expect(empty.status).toBe(201);
  });
});

describe('anti-escalation (M12 T4.1)', () => {
  it('rag:admin CANNOT mint rag:platform-admin (403)', async () => {
    const res = await post(K_ADMIN, { name: 'x', scopes: ['rag:platform-admin'] });
    expect(res.status).toBe(403);
  });

  it('rag:admin CANNOT mint for a foreign workspace (403)', async () => {
    const res = await post(K_ADMIN, { name: 'x', workspace_id: 'other-tenant', scopes: ['rag:read'] });
    expect(res.status).toBe(403);
  });

  it('only rag:platform-admin mints a key that acts for a user', async () => {
    const scopes = ['rag:read', 'rag:act-for-user'];
    expect((await post(K_ADMIN, { name: 'x', scopes })).status).toBe(403);
    expect((await post(K_PLATFORM, { name: 'x', scopes })).status).toBe(201);
  });

  it('rag:platform-admin CAN mint both (foreign workspace + platform-admin scope) → 201', async () => {
    const res = await post(K_PLATFORM, { name: 'x', workspace_id: 'other-tenant', scopes: ['rag:platform-admin'] });
    expect(res.status).toBe(201);
  });

  it('rotate re-applies anti-escalation: rag:admin CANNOT rotate a platform-admin key into a new one (403, B1)', async () => {
    // A platform-admin key co-resides in the same workspace.
    const plat = (await (await post(K_PLATFORM, { name: 'plat', scopes: ['rag:platform-admin'] })).json()) as { key: { id: string } };
    // A plain rag:admin caller must NOT obtain a platform-admin credential via rotate.
    const rot = await app.request(`/v1/admin/keys/${plat.key.id}/rotate`, { method: 'POST', headers: bearer(K_ADMIN) });
    expect(rot.status).toBe(403);
  });

  it('rejects a malformed workspace_id (422, M2)', async () => {
    expect((await post(K_PLATFORM, { name: 'x', workspace_id: '', scopes: ['rag:read'] })).status).toBe(422);
    expect((await post(K_PLATFORM, { name: 'x', workspace_id: 'bad id!', scopes: ['rag:read'] })).status).toBe(422);
  });
});

describe('GET/DELETE/rotate + foreign-workspace IDOR (M12 T4.2)', () => {
  it('lists tenant keys with scopes; DELETE by id → 204; foreign id → 404', async () => {
    const minted = (await (await post(K_ADMIN, { name: 'k', scopes: ['rag:read'] })).json()) as { key: { id: string } };
    const list = await app.request('/v1/admin/keys', { headers: bearer(K_ADMIN) });
    expect(list.status).toBe(200);
    const items = ((await list.json()) as { items: { id: string; scopes: string[] }[] }).items;
    expect(items.some((k) => k.id === minted.key.id && k.scopes[0] === 'rag:read')).toBe(true);
    expect((await app.request(`/v1/admin/keys/${minted.key.id}`, { method: 'DELETE', headers: bearer(K_ADMIN) })).status).toBe(204);
    expect((await app.request('/v1/admin/keys/akey_nope', { method: 'DELETE', headers: bearer(K_ADMIN) })).status).toBe(404);
  });

  it('rotate revokes old + returns a NEW rag_live_ with the same scopes; unknown id → 404', async () => {
    const minted = (await (await post(K_ADMIN, { name: 'k', scopes: ['rag:read', 'rag:write'] })).json()) as { key: { id: string } };
    const rot = await app.request(`/v1/admin/keys/${minted.key.id}/rotate`, { method: 'POST', headers: bearer(K_ADMIN) });
    expect(rot.status).toBe(201);
    const body = (await rot.json()) as { raw_key: string; key: { scopes: string[] } };
    expect(body.raw_key).toMatch(/^rag_live_/);
    expect(body.key.scopes).toEqual(['rag:read', 'rag:write']);
    expect((await app.request('/v1/admin/keys/akey_nope/rotate', { method: 'POST', headers: bearer(K_ADMIN) })).status).toBe(404);
  });

  it('a rag:admin key is 403 on a foreign ?workspace_id across GET/DELETE/rotate (IDOR); its own → not-403', async () => {
    expect((await app.request('/v1/admin/keys?workspace_id=other', { headers: bearer(K_ADMIN) })).status).toBe(403);
    expect((await app.request('/v1/admin/keys/akey_x?workspace_id=other', { method: 'DELETE', headers: bearer(K_ADMIN) })).status).toBe(403);
    expect((await app.request('/v1/admin/keys/akey_x/rotate?workspace_id=other', { method: 'POST', headers: bearer(K_ADMIN) })).status).toBe(403);
    expect((await app.request('/v1/admin/keys', { headers: bearer(K_ADMIN) })).status).toBe(200);
    expect((await app.request('/v1/admin/keys?workspace_id=other', { headers: bearer(K_PLATFORM) })).status).toBe(200);
  });
});

describe('bootstrap single-use (M12 T4.1, consume-first)', () => {
  /** Probe app: inject a bootstrap Principal + a fake consumer flipping once. */
  function bootstrapApp() {
    let consumed = false;
    const bootstrapConsumer = vi.fn(() => {
      if (consumed) return Promise.resolve(false);
      consumed = true;
      return Promise.resolve(true);
    });
    const probe = new Hono<{ Variables: { principal: Principal } }>();
    probe.use('/v1/*', async (c, next) => {
      c.set('principal', { workspaceId: WS, userId: BOOTSTRAP_SUBJECT, role: 'member', scopes: ['rag:platform-admin'] });
      await next();
    });
    registerAdminKeysRoutes(probe as unknown as Parameters<typeof registerAdminKeysRoutes>[0], {
      apiKeysRepo: createInMemoryApiKeysRepository(),
      bootstrapConsumer,
    });
    return probe;
  }

  async function bpost(probe: ReturnType<typeof bootstrapApp>, body: unknown): Promise<Response> {
    return probe.request('/v1/admin/keys', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  it('bootstrap without workspace_id → 422', async () => {
    const res = await bpost(bootstrapApp(), { name: 'first-admin', scopes: ['rag:admin'] });
    expect(res.status).toBe(422);
  });

  it('bootstrap mints once (201) then a second bootstrap → 403 already_consumed', async () => {
    const probe = bootstrapApp();
    const first = await bpost(probe, { name: 'first-admin', workspace_id: 'tenant-a', scopes: ['rag:admin'] });
    expect(first.status).toBe(201);
    const second = await bpost(probe, { name: 'second', workspace_id: 'tenant-a', scopes: ['rag:admin'] });
    expect(second.status).toBe(403);
    expect(((await second.json()) as { error: string }).error).toBe('bootstrap_already_consumed');
  });

  it('CONCURRENT double-mint: two racing bootstrap POSTs → exactly one 201, one 403 (consume-first)', async () => {
    const probe = bootstrapApp();
    const body = { name: 'first', workspace_id: 'tenant-a', scopes: ['rag:admin'] };
    const [a, b] = await Promise.all([bpost(probe, body), bpost(probe, body)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 403]); // no double-mint
  });

  it('the bootstrap token is MINT-ONLY: 403 on GET/DELETE/rotate (H1/M1)', async () => {
    const probe = bootstrapApp();
    expect((await probe.request('/v1/admin/keys', { headers: { 'content-type': 'application/json' } })).status).toBe(403);
    expect((await probe.request('/v1/admin/keys/x', { method: 'DELETE' })).status).toBe(403);
    expect((await probe.request('/v1/admin/keys/x/rotate', { method: 'POST' })).status).toBe(403);
  });
});
