/**
 * r4-api-workspace-members P3 — contract tests for /v1/api_keys management.
 *
 * Role-gating: minting/listing/revoking keys is an admin+ operation. A plain
 * `member` key is 403 on every route; an `admin` key succeeds. The raw key is
 * returned ONCE at mint and never re-exposed (list redacts it). A key id from
 * another workspace resolves to 404 (IDOR gate from Slice 1).
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { createInMemoryApiKeysRepository } from '../../src/server/store/api-keys-store.js';
import type { ApiKeysRepository } from '../../src/server/store/api-keys-store.js';
import { createInMemoryMembersRepository } from '../../src/server/store/members-store.js';
import type { MembersRepository } from '../../src/server/store/members-store.js';

const WS = 'ws_acme';
const OTHER_WS = 'ws_other';

const KEY_ADMIN = 'k-admin';
const KEY_MEMBER = 'k-member';
const KEY_OTHER_ADMIN = 'k-other-admin';

/** Three principals: admin@ws_acme, member@ws_acme, admin@ws_other. */
const roleVerifier: AuthVerifier = {
  resolvePrincipal(token: string): Promise<Principal | null> {
    const table: Record<string, Principal> = {
      [KEY_ADMIN]: { workspaceId: WS, userId: 'u_admin', role: 'admin', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
      [KEY_MEMBER]: { workspaceId: WS, userId: 'u_member', role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
      [KEY_OTHER_ADMIN]: { workspaceId: OTHER_WS, userId: 'u_other', role: 'admin', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
    };
    return Promise.resolve(table[token] ?? null);
  },
  verify(token: string): Promise<boolean> {
    return Promise.resolve([KEY_ADMIN, KEY_MEMBER, KEY_OTHER_ADMIN].includes(token));
  },
};

function auth(key: string): { headers: Record<string, string> } {
  return { headers: { Authorization: `Bearer ${key}` } };
}

describe('/v1/api_keys — role-gated management', () => {
  let repo: ApiKeysRepository;
  let members: MembersRepository;
  let app: ReturnType<typeof createApp>;
  let ownerId: string;
  let plainId: string;

  beforeEach(async () => {
    repo = createInMemoryApiKeysRepository();
    members = createInMemoryMembersRepository();
    // Seed the members whose ids the mint-validation (F-auth-3) looks up.
    const owner = await members.addByEmail(WS, 'owner@x.test', 'owner');
    const plain = await members.addByEmail(WS, 'plain@x.test', 'member');
    ownerId = owner.ok ? owner.member.user_id : '';
    plainId = plain.ok ? plain.member.user_id : '';
    app = createApp({ authVerifier: roleVerifier, apiKeysRepository: repo, membersRepository: members });
  });

  it('member is 403 on POST /v1/api_keys', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_MEMBER).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci' }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'insufficient_role' });
  });

  it('admin mints a key: 201 returns the raw key ONCE (sk_*) and id (akey_*)', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { key: { id: string; name: string }; raw_key: string };
    expect(body.raw_key).toMatch(/^sk_[A-Za-z0-9_-]+$/);
    expect(body.key.id).toMatch(/^akey_/);
    expect(body.key.name).toBe('ci');
    // The raw key never appears in the redacted view.
    expect((body.key as unknown as Record<string, unknown>)['key_hash']).toBeUndefined();
    expect((body.key as unknown as Record<string, unknown>)['raw_key']).toBeUndefined();
  });

  it('mint defaults the key actor to the caller userId when user_id omitted', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci' }),
    });
    const body = (await res.json()) as { key: { user_id: string } };
    expect(body.key.user_id).toBe('u_admin');
  });

  it('admin minting for a lower-ranked member (explicit user_id) → 201 (F-auth-3)', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'svc', user_id: plainId }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { key: { user_id: string } };
    expect(body.key.user_id).toBe(plainId);
  });

  it('admin minting for a NON-member user_id → 422 (F-auth-3)', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'svc', user_id: 'usr_ghost' }),
    });
    expect(res.status).toBe(422);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_api_key_params' });
  });

  it('admin minting for an owner (outranks the admin) → 403, no privilege escalation (F-auth-3)', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'escalate', user_id: ownerId }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'insufficient_role' });
  });

  it('422 on missing name', async () => {
    const res = await app.request('/v1/api_keys', {
      method: 'POST',
      headers: { ...auth(KEY_ADMIN).headers, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(422);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_api_key_params' });
  });

  it('GET lists only this workspace keys, redacted (no hash)', async () => {
    await repo.create(WS, { name: 'a', userId: 'u_admin' });
    await repo.create(WS, { name: 'b', userId: 'u_admin' });
    await repo.create(OTHER_WS, { name: 'x', userId: 'u_other' });

    const res = await app.request('/v1/api_keys', auth(KEY_ADMIN));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { name: string }[] };
    expect(body.items.map((k) => k.name).sort()).toEqual(['a', 'b']);
    expect((body.items[0] as unknown as Record<string, unknown>)['key_hash']).toBeUndefined();
  });

  it('member is 403 on GET /v1/api_keys', async () => {
    const res = await app.request('/v1/api_keys', auth(KEY_MEMBER));
    expect(res.status).toBe(403);
  });

  it('DELETE revokes a workspace key (204); a member is 403', async () => {
    const { key } = await repo.create(WS, { name: 'a', userId: 'u_admin' });

    const forbidden = await app.request(`/v1/api_keys/${key.id}`, {
      method: 'DELETE',
      ...auth(KEY_MEMBER),
    });
    expect(forbidden.status).toBe(403);

    const ok = await app.request(`/v1/api_keys/${key.id}`, { method: 'DELETE', ...auth(KEY_ADMIN) });
    expect(ok.status).toBe(204);
  });

  it("DELETE another workspace's key → 404 (IDOR gate)", async () => {
    const { key } = await repo.create(OTHER_WS, { name: 'x', userId: 'u_other' });
    const res = await app.request(`/v1/api_keys/${key.id}`, { method: 'DELETE', ...auth(KEY_ADMIN) });
    expect(res.status).toBe(404);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'api_key_not_found' });
  });
});
