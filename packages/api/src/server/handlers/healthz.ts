/**
 * Minimal liveness probe consumed by `scripts/smoke.sh`. Returns 200 +
 * `{ status: 'ok' }` unconditionally. Future iterations replace with the
 * `theo-memory` two-tier model (`/v1/health` warming-up + `/v1/health/db`
 * connection probe).
 */
import type { OpenAPIHono } from '@hono/zod-openapi';

export function registerHealthzRoute(app: OpenAPIHono): void {
  app.get('/v1/healthz', (c) => c.json({ status: 'ok' }, 200));
}
