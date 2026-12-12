/**
 * r4-api-workspace-members P4 — contract tests for /v1/members management.
 *
 * Role-gating: managing members is an admin+ operation. A plain `member` key is
 * 403; an `admin` key succeeds. Invariants surface as status codes: re-adding an
 * existing member → 409; removing/demoting the last owner → 409; a member from
 * another workspace → 404.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { createInMemoryMembersRepository } from '../../src/server/store/members-store.js';
import type { MembersRepository } from '../../src/server/store/members-store.js';

const WS = 'ws_acme';
const OTHER_WS = 'ws_other';
const KEY_ADMIN = 'k-admin';
const KEY_MEMBER = 'k-member';

const roleVerifier: AuthVerifier = {
  resolvePrincipal(token: string): Promise<Principal | null> {
    const table: Record<string, Principal> = {
      [KEY_ADMIN]: { workspaceId: WS, userId: 'u_admin', role: 'admin', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
      [KEY_MEMBER]: { workspaceId: WS, userId: 'u_member', role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] },
    };
    return Promise.resolve(table[token] ?? null);
  },
  verify(token: string): Promise<boolean> {
    return Promise.resolve(token === KEY_ADMIN || token === KEY_MEMBER);
  },
};

const admin = { headers: { Authorization: `Bearer ${KEY_ADMIN}` } };
const member = { headers: { Authorization: `Bearer ${KEY_MEMBER}` } };

function jsonReq(headers: Record<string, string>, method: string, body: unknown): RequestInit {
  return { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

describe('/v1/members — role-gated management', () => {
  let repo: MembersRepository;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repo = createInMemoryMembersRepository();
    app = createApp({ authVerifier: roleVerifier, membersRepository: repo });
  });

  it('member is 403 on POST /v1/members', async () => {
    const res = await app.request('/v1/members', jsonReq(member.headers, 'POST', { email: 'a@x.test', role: 'member' }));
    expect(res.status).toBe(403);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'insufficient_role' });
  });

  it('admin adds a member: 201 returns the member', async () => {
    const res = await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: 'alice@x.test', role: 'admin' }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { user_id: string; email: string; role: string };
    expect(body.email).toBe('alice@x.test');
    expect(body.role).toBe('admin');
    expect(body.user_id).toMatch(/^usr_/);
  });

  it('422 on invalid email or role', async () => {
    const badEmail = await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: 'nope', role: 'admin' }));
    expect(badEmail.status).toBe(422);
    const badRole = await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: 'a@x.test', role: 'root' }));
    expect(badRole.status).toBe(422);
  });

  // #321 — 'a@' + 50k dots + newline took 4.1 s on the old email check, on the event loop
  // every tenant shares. The ceiling is far above the fixed time and far below the old one.
  it('422 quickly on a long hostile email', async () => {
    const started = performance.now();
    const res = await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: `a@${'.'.repeat(50_000)}\n`, role: 'member' }));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(res.status).toBe(422);
  });

  it('422 on an email longer than 254 characters, 201 at 254', async () => {
    const tooLong = `${'a'.repeat(64)}@${'b'.repeat(185)}.test`; // 255 chars
    expect((await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: tooLong, role: 'member' }))).status).toBe(422);
    const atLimit = `${'a'.repeat(64)}@${'b'.repeat(184)}.test`; // 254 chars
    expect((await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: atLimit, role: 'member' }))).status).toBe(201);
  });

  it('adding an existing member → 409', async () => {
    await repo.addByEmail(WS, 'dup@x.test', 'member');
    const res = await app.request('/v1/members', jsonReq(admin.headers, 'POST', { email: 'dup@x.test', role: 'admin' }));
    expect(res.status).toBe(409);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'member_already_exists' });
  });

  it('GET lists workspace members; member is 403', async () => {
    await repo.addByEmail(WS, 'a@x.test', 'owner');
    await repo.addByEmail(WS, 'b@x.test', 'member');
    const res = await app.request('/v1/members', admin);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { email: string }[] };
    expect(body.items.map((m) => m.email)).toEqual(['a@x.test', 'b@x.test']);

    expect((await app.request('/v1/members', member)).status).toBe(403);
  });

  it('PATCH changes a role; removing/demoting the last owner → 409', async () => {
    const owner = await repo.addByEmail(WS, 'sole@x.test', 'owner');
    const uid = owner.ok ? owner.member.user_id : '';

    const demote = await app.request(`/v1/members/${uid}`, jsonReq(admin.headers, 'PATCH', { role: 'member' }));
    expect(demote.status).toBe(409);
    expect((await demote.json()) as { error: string }).toMatchObject({ error: 'last_owner' });

    const del = await app.request(`/v1/members/${uid}`, { method: 'DELETE', ...admin });
    expect(del.status).toBe(409);
  });

  it('PATCH/DELETE an unknown member → 404', async () => {
    const patch = await app.request('/v1/members/usr_nope', jsonReq(admin.headers, 'PATCH', { role: 'admin' }));
    expect(patch.status).toBe(404);
    const del = await app.request('/v1/members/usr_nope', { method: 'DELETE', ...admin });
    expect(del.status).toBe(404);
  });

  it("a member from another workspace is invisible → 404 on PATCH (IDOR gate)", async () => {
    const other = await repo.addByEmail(OTHER_WS, 'x@x.test', 'member');
    const uid = other.ok ? other.member.user_id : '';
    const res = await app.request(`/v1/members/${uid}`, jsonReq(admin.headers, 'PATCH', { role: 'admin' }));
    expect(res.status).toBe(404);
  });

  it('admin can add a second owner then demote the first', async () => {
    const o1 = await repo.addByEmail(WS, 'o1@x.test', 'owner');
    await repo.addByEmail(WS, 'o2@x.test', 'owner');
    const uid = o1.ok ? o1.member.user_id : '';
    const res = await app.request(`/v1/members/${uid}`, jsonReq(admin.headers, 'PATCH', { role: 'admin' }));
    expect(res.status).toBe(200);
    expect((await res.json()) as { role: string }).toMatchObject({ role: 'admin' });
  });
});
