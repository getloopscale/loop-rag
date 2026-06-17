/**
 * r4-api-workspace-members P4 — `/v1/members` management handlers.
 *
 * - GET    /v1/members            — list workspace members
 * - POST   /v1/members           — add a member by email + role
 * - PATCH  /v1/members/:user_id  — change a member's role
 * - DELETE /v1/members/:user_id  — remove a member
 *
 * All routes are gated by `requireRole('admin')` (owner ⊇ admin). Every call is
 * scoped by `getPrincipal(c).workspaceId`, so a member from another workspace
 * resolves to 404. Invariants: a workspace must always retain ≥ 1 owner, so
 * removing/demoting the last owner returns 409; re-adding an existing member
 * returns 409.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';

import { jsonErr } from '../_internal/handler-errors.js';
import type { WorkspaceRole } from '../auth/auth-verifier.js';
import { getPrincipal, requireRole } from '../auth/middleware.js';
import type { MembersRepository } from '../store/members-store.js';

import { readJsonBody } from './_internal/helpers.js';

const ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'member'];
// Pragmatic email shape check — full RFC 5322 is overkill (KISS); the auth
// model never sends mail, so this only guards obviously-malformed input.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function isRole(v: unknown): v is WorkspaceRole {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

export function registerMembersRoutes(app: OpenAPIHono, repository: MembersRepository): void {
  app.get('/v1/members', requireRole('admin'), async (c) => {
    const items = await repository.list(getPrincipal(c).workspaceId);
    return c.json({ items }, 200);
  });

  app.post('/v1/members', requireRole('admin'), async (c) => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const email = body['email'];
    const role = body['role'];
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) {
      return jsonErr(c, 422, { error: 'invalid_member_params', message: "'email' must be a valid email" });
    }
    if (!isRole(role)) {
      return jsonErr(c, 422, { error: 'invalid_member_params', message: "'role' must be owner|admin|member" });
    }
    const result = await repository.addByEmail(getPrincipal(c).workspaceId, email, role);
    if (!result.ok) {
      return jsonErr(c, 409, { error: 'member_already_exists', email });
    }
    return c.json(result.member, 201);
  });

  app.patch('/v1/members/:user_id', requireRole('admin'), async (c) => {
    const userId = c.req.param('user_id');
    const body = await readJsonBody<Record<string, unknown>>(c);
    const role = body['role'];
    if (!isRole(role)) {
      return jsonErr(c, 422, { error: 'invalid_member_params', message: "'role' must be owner|admin|member" });
    }
    const result = await repository.setRole(getPrincipal(c).workspaceId, userId, role);
    if (!result.ok) {
      if (result.reason === 'not_found') return jsonErr(c, 404, { error: 'member_not_found', user_id: userId });
      return jsonErr(c, 409, { error: 'last_owner', message: 'cannot demote the last owner of a workspace' });
    }
    return c.json(result.member, 200);
  });

  app.delete('/v1/members/:user_id', requireRole('admin'), async (c) => {
    const userId = c.req.param('user_id');
    const result = await repository.remove(getPrincipal(c).workspaceId, userId);
    if (!result.ok) {
      if (result.reason === 'not_found') return jsonErr(c, 404, { error: 'member_not_found', user_id: userId });
      return jsonErr(c, 409, { error: 'last_owner', message: 'cannot remove the last owner of a workspace' });
    }
    return c.body(null, 204);
  });
}
