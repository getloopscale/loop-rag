/** What the workspace uses, and its limits (#424): `GET /v1/usage`, and the route that sets them. */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { withWorkspaceScope } from 'looprag-core/tenant-isolation';

import { BOOTSTRAP_SUBJECT } from '../auth/auth-verifier.js';
import { scopeSatisfies } from '../auth/scope-hierarchy.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { jsonErr } from '../shared/handler-errors.js';
import type { WorkspaceUsageRepository } from '../store/workspace-usage.js';

import { readJsonBody } from './_internal/helpers.js';

const counts = z.object({ documents: z.number().int(), stored_bytes: z.number().int(), questions_per_month: z.number().int() });
const limit = z.number().int().min(0).nullable();
const Limits = z.object({ documents: limit, stored_bytes: limit, questions_per_month: limit });
const NewLimits = Limits.partial().strict();

export function registerUsageRoutes(app: OpenAPIHono, usage: WorkspaceUsageRepository | undefined): void {
  app.openAPIRegistry.registerPath(
    createRoute({
      method: 'get', path: '/v1/usage', security: [{ bearerAuth: [] }], tags: ['usage'],
      responses: {
        200: {
          description: 'What the workspace uses, and its limits. A null limit is no limit.',
          content: { 'application/json': { schema: z.object({ used: counts, limits: Limits }) } },
        },
        503: { description: 'The service has no database', content: { 'application/json': { schema: z.object({ error: z.string() }) } } },
      },
    }),
  );
  app.get('/v1/usage', requireScopeOnPrincipal('rag:read'), async (c) => {
    if (usage === undefined) return jsonErr(c, 503, { error: 'usage_unavailable', message: 'the service has no database' });
    return c.json(await usage.read(getPrincipal(c).workspaceId));
  });

  // For whoever runs the service, as the keys of the other workspaces are: a customer must not
  // raise its own limits.
  app.put('/v1/admin/workspaces/:id/limits', requireScopeOnPrincipal('rag:admin'), async (c) => {
    const { scopes, userId } = getPrincipal(c);
    if (userId === BOOTSTRAP_SUBJECT || !scopeSatisfies(scopes, 'rag:platform-admin')) {
      return jsonErr(c, 403, { error: 'insufficient_scope', message: 'setting limits requires rag:platform-admin' });
    }
    if (usage === undefined) return jsonErr(c, 503, { error: 'usage_unavailable', message: 'the service has no database' });
    const parsed = NewLimits.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return jsonErr(c, 422, { error: 'invalid_limits', message: 'documents, stored_bytes and questions_per_month are whole numbers, or null for the default' });
    }
    const id = c.req.param('id');
    const limits = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined));
    return c.json(await withWorkspaceScope(id, () => usage.setLimits(id, limits)));
  });
}
