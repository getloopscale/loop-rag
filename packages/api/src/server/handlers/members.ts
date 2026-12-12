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
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';

import type { WorkspaceRole } from '../auth/auth-verifier.js';
import { getPrincipal, requireRole } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { MembersRepository } from '../store/members-store.js';

import { MAX_EMAIL_LENGTH, readJsonBody } from './_internal/helpers.js';

const ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'member'];
// Pragmatic email shape check — full RFC 5322 is overkill (KISS); the auth
// model never sends mail, so this only guards obviously-malformed input. Domain
// labels exclude the dot that separates them: when `[^@\s]+\.` could also eat
// dots, 'a@' plus a run of dots backtracked quadratically (#321).
const EMAIL_RE = /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/;

function isRole(v: unknown): v is WorkspaceRole {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route defs.
const omMember = oz.object({ user_id: oz.string(), email: oz.string(), role: oz.string() }).passthrough();
const omErr = oz.object({ error: oz.string() }).passthrough();
const omSEC = [{ bearerAuth: [] }];
const omJsonErr = (description: string) => ({ description, content: { 'application/json': { schema: omErr } } });
const membersRouteDefs = [
  createRoute({
    method: 'get', path: '/v1/members', security: omSEC, tags: ['members'],
    responses: { 200: { description: 'List of members', content: { 'application/json': { schema: oz.object({ items: oz.array(omMember) }) } } } },
  }),
  createRoute({
    method: 'post', path: '/v1/members', security: omSEC, tags: ['members'],
    request: { body: { content: { 'application/json': { schema: oz.object({ email: oz.string(), role: oz.string() }) } } } },
    responses: { 201: { description: 'Member added', content: { 'application/json': { schema: omMember } } }, 409: omJsonErr('Member already exists'), 422: omJsonErr('Validation error') },
  }),
  createRoute({
    method: 'patch', path: '/v1/members/{user_id}', security: omSEC, tags: ['members'],
    request: { params: oz.object({ user_id: oz.string() }), body: { content: { 'application/json': { schema: oz.object({ role: oz.string() }) } } } },
    responses: { 200: { description: 'Role changed', content: { 'application/json': { schema: omMember } } }, 404: omJsonErr('Not found'), 409: omJsonErr('Last owner'), 422: omJsonErr('Validation error') },
  }),
  createRoute({
    method: 'delete', path: '/v1/members/{user_id}', security: omSEC, tags: ['members'],
    request: { params: oz.object({ user_id: oz.string() }) },
    responses: { 204: { description: 'Removed' }, 404: omJsonErr('Not found'), 409: omJsonErr('Last owner') },
  }),
];

export function registerMembersRoutes(app: OpenAPIHono, repository: MembersRepository): void {
  for (const def of membersRouteDefs) app.openAPIRegistry.registerPath(def);

  app.get('/v1/members', requireRole('admin'), async (c) => {
    const items = await repository.list(getPrincipal(c).workspaceId);
    return c.json({ items }, 200);
  });

  app.post('/v1/members', requireRole('admin'), async (c) => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const email = body['email'];
    const role = body['role'];
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email)) {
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
