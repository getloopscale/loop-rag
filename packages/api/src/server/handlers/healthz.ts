/**
 * Minimal liveness probe consumed by `scripts/smoke.sh`. Returns 200 +
 * `{ status: 'ok' }` unconditionally. Future iterations replace with the
 * `theo-memory` two-tier model (`/v1/health` warming-up + `/v1/health/db`
 * connection probe).
 *
 * r4-api-openapi-public T1.2: migrated from plain app.get() to
 * app.openapi(createRoute(...)) so the route appears in /v1/openapi.json.
 */
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';

const healthzRoute = createRoute({
  method: 'get',
  path: '/v1/healthz',
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ status: z.literal('ok') }) } },
      description: 'Service is alive',
    },
  },
  tags: ['health'],
});

export function registerHealthzRoute(app: OpenAPIHono): void {
  app.openapi(healthzRoute, (c) => c.json({ status: 'ok' as const }, 200));
}
