/**
 * r4-api-workspace-members P5 — authz regression suite (the role model itself).
 *
 * Three principals (owner / admin / member) in one workspace via an injected
 * verifier. The matrix proves the locked contract:
 *   - every workspace-management route is gated to admin+ → a plain `member`
 *     gets 403 on ALL of them;
 *   - owner and admin are NOT gated out (no 403) on any of them;
 *   - RAG endpoints (GET /v1/collections) stay OPEN to a plain member (role
 *     does NOT gate RAG — Slice 1's workspace scoping is the only RAG boundary).
 *
 * This is the cross-cutting guard that complements the per-endpoint api-keys /
 * members contract tests: if a future route forgets `requireRole`, the member
 * row below turns green where it must be 403 and this suite fails.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal, WorkspaceRole } from '../../src/server/auth/auth-verifier.js';

const WS = 'ws_acme';
const KEYS: Record<WorkspaceRole, string> = { owner: 'k-owner', admin: 'k-admin', member: 'k-member' };

const roleVerifier: AuthVerifier = {
  resolvePrincipal(token: string): Promise<Principal | null> {
    const entry = (Object.entries(KEYS) as [WorkspaceRole, string][]).find(([, k]) => k === token);
    return Promise.resolve(
      entry === undefined ? null : { workspaceId: WS, userId: `u_${entry[0]}`, role: entry[0], scopes: ['rag:read', 'rag:write', 'rag:delete'] },
    );
  },
  verify(token: string): Promise<boolean> {
    return Promise.resolve(Object.values(KEYS).includes(token));
  },
};

function bearer(role: WorkspaceRole): { Authorization: string } {
  return { Authorization: `Bearer ${KEYS[role]}` };
}

/** Each management route, with a body where the verb needs one. */
const MANAGEMENT_ROUTES: readonly {
  readonly label: string;
  readonly path: string;
  readonly method: string;
  readonly body?: unknown;
}[] = [
  { label: 'POST /v1/api_keys', path: '/v1/api_keys', method: 'POST', body: { name: 'ci' } },
  { label: 'GET /v1/api_keys', path: '/v1/api_keys', method: 'GET' },
  { label: 'DELETE /v1/api_keys/:id', path: '/v1/api_keys/akey_whatever', method: 'DELETE' },
  { label: 'GET /v1/members', path: '/v1/members', method: 'GET' },
  { label: 'POST /v1/members', path: '/v1/members', method: 'POST', body: { email: 'n@x.test', role: 'member' } },
  { label: 'PATCH /v1/members/:id', path: '/v1/members/usr_whatever', method: 'PATCH', body: { role: 'admin' } },
  { label: 'DELETE /v1/members/:id', path: '/v1/members/usr_whatever', method: 'DELETE' },
];

function request(app: ReturnType<typeof createApp>, role: WorkspaceRole, route: (typeof MANAGEMENT_ROUTES)[number]) {
  const init: RequestInit = { method: route.method, headers: { ...bearer(role) } };
  if (route.body !== undefined) {
    init.headers = { ...bearer(role), 'content-type': 'application/json' };
    init.body = JSON.stringify(route.body);
  }
  return app.request(route.path, init);
}

describe('workspace-members authz regression matrix', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp({ authVerifier: roleVerifier });
  });

  it.each(MANAGEMENT_ROUTES)('member is 403 on $label', async (route) => {
    const res = await request(app, 'member', route);
    expect(res.status).toBe(403);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'insufficient_role' });
  });

  it.each(MANAGEMENT_ROUTES)('owner is NOT role-gated on $label (status ≠ 403)', async (route) => {
    const res = await request(app, 'owner', route);
    expect(res.status).not.toBe(403);
  });

  it.each(MANAGEMENT_ROUTES)('admin is NOT role-gated on $label (status ≠ 403)', async (route) => {
    const res = await request(app, 'admin', route);
    expect(res.status).not.toBe(403);
  });

  it('RAG endpoint GET /v1/collections is OPEN to a plain member (role does NOT gate RAG)', async () => {
    const res = await app.request('/v1/collections', { headers: { ...bearer('member') } });
    expect(res.status).toBe(200);
  });

  it('an unknown key is 401 everywhere (not 403 — auth precedes authz)', async () => {
    const res = await app.request('/v1/members', { headers: { Authorization: 'Bearer nope' } });
    expect(res.status).toBe(401);
  });
});
