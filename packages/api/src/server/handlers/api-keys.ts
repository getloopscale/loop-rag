/**
 * r4-api-workspace-members P3 — `/v1/api_keys` management handlers.
 *
 * - POST   /v1/api_keys      — mint a key; returns the raw token ONCE
 * - GET    /v1/api_keys      — list workspace keys (redacted; no hash)
 * - DELETE /v1/api_keys/:id  — revoke; cross-workspace id → 404
 *
 * All routes are gated by `requireRole('admin')` (owner ⊇ admin) — minting and
 * revoking credentials is a workspace-management operation, not a RAG operation.
 * Every repository call is scoped by `getPrincipal(c).workspaceId`, so a key id
 * from another workspace resolves to 404 (mirrors the IDOR gate from Slice 1).
 */
import { createRoute, z as oz, type OpenAPIHono } from '@hono/zod-openapi';

import { roleSatisfies } from '../auth/auth-verifier.js';
import { getPrincipal, requireRole } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { ApiKeysRepository, CreateApiKeyInput } from '../store/api-keys-store.js';
import type { MembersRepository } from '../store/members-store.js';

import { readJsonBody } from './_internal/helpers.js';

const MAX_NAME_LEN = 200;

// r4-api-openapi-public (D1 register-only / D2 security): OpenAPI route defs.
const okErr = oz.object({ error: oz.string() }).passthrough();
const okSEC = [{ bearerAuth: [] }];
const apiKeysRouteDefs = [
  createRoute({
    method: 'post', path: '/v1/api_keys', security: okSEC, tags: ['api_keys'],
    request: { body: { content: { 'application/json': { schema: oz.object({ name: oz.string(), user_id: oz.string().optional() }) } } } },
    responses: {
      201: { description: 'API key minted (raw token returned once)', content: { 'application/json': { schema: oz.object({}).passthrough() } } },
      403: { description: 'Insufficient role', content: { 'application/json': { schema: okErr } } },
      422: { description: 'Validation error', content: { 'application/json': { schema: okErr } } },
    },
  }),
  createRoute({
    method: 'get', path: '/v1/api_keys', security: okSEC, tags: ['api_keys'],
    responses: { 200: { description: 'List of API keys (redacted)', content: { 'application/json': { schema: oz.object({ items: oz.array(oz.object({}).passthrough()) }) } } } },
  }),
  createRoute({
    method: 'delete', path: '/v1/api_keys/{id}', security: okSEC, tags: ['api_keys'],
    request: { params: oz.object({ id: oz.string() }) },
    responses: { 204: { description: 'Revoked' }, 404: { description: 'Not found', content: { 'application/json': { schema: okErr } } } },
  }),
];

export function registerApiKeysRoutes(
  app: OpenAPIHono,
  repository: ApiKeysRepository,
  membersRepository: MembersRepository,
): void {
  for (const def of apiKeysRouteDefs) app.openAPIRegistry.registerPath(def);

  app.post('/v1/api_keys', requireRole('admin'), async (c) => {
    const body = await readJsonBody<Record<string, unknown>>(c);
    const name = body['name'];
    if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_LEN) {
      return jsonErr(c, 422, {
        error: 'invalid_api_key_params',
        message: `'name' must be a non-empty string ≤ ${MAX_NAME_LEN} chars`,
      });
    }
    const rawUserId = body['user_id'];
    if (rawUserId !== undefined && typeof rawUserId !== 'string') {
      return jsonErr(c, 422, {
        error: 'invalid_api_key_params',
        message: "'user_id' must be a string when provided",
      });
    }
    const principal = getPrincipal(c);
    // When an explicit user_id is given, it MUST be a member of the caller's
    // workspace (F-auth-3 — never mint a key bound to a non-member), AND the
    // caller MUST NOT mint a key that outranks themselves (privilege escalation:
    // an admin minting an owner-bound key would resolve to owner via the role
    // join). Omitting user_id binds the key to the caller's own member.
    if (rawUserId !== undefined && rawUserId !== principal.userId) {
      const targetRole = await membersRepository.getMemberRole(principal.workspaceId, rawUserId);
      if (targetRole === null) {
        return jsonErr(c, 422, {
          error: 'invalid_api_key_params',
          message: `user_id '${rawUserId}' is not a member of this workspace`,
        });
      }
      if (!roleSatisfies(principal.role, targetRole)) {
        return jsonErr(c, 403, {
          error: 'insufficient_role',
          message: 'cannot mint an api key for a member that outranks you',
        });
      }
    }
    const input: CreateApiKeyInput = {
      name: name.trim(),
      userId: rawUserId ?? principal.userId,
    };
    const result = await repository.create(principal.workspaceId, input);
    return c.json(result, 201);
  });

  app.get('/v1/api_keys', requireRole('admin'), async (c) => {
    const keys = await repository.list(getPrincipal(c).workspaceId);
    return c.json({ items: keys }, 200);
  });

  app.delete('/v1/api_keys/:id', requireRole('admin'), async (c) => {
    const id = c.req.param('id');
    const ok = await repository.revoke(getPrincipal(c).workspaceId, id);
    if (!ok) return jsonErr(c, 404, { error: 'api_key_not_found', id });
    return c.body(null, 204);
  });
}
