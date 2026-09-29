/**
 * Two-tier health, K8s-idiomatic (theo-memory pattern):
 *
 *   GET /v1/healthz        — LIVENESS. 200 { status:'ok' } unconditionally. Never
 *                            touches the DB, so a DB blip does NOT get the process
 *                            restarted. This is the Docker HEALTHCHECK target.
 *   GET /v1/healthz/ready  — READINESS. Probes the injected dbProbe (2s timeout) so a
 *                            load-balancer / k8s readinessProbe stops routing when the
 *                            DB is unreachable. 200 ready / 503 not_ready. No probe
 *                            injected (the test-double default) is ready — nothing was
 *                            declared to depend on. v9-M1 EXCEPTION: a process that
 *                            BOOTED without persistence answers 503 db:'ephemeral' —
 *                            permanent incapacity, not "no dependency" (ADR 0008 D5).
 *
 * DIP: this module never imports `pg` — the composition root injects `dbProbe`
 * (a thin `SELECT 1`), so it stays unit-testable with a stub.
 *
 * r4-api-openapi-public T1.2: routes go through app.openapi(createRoute(...)) so they
 * appear in /v1/openapi.json.
 */
import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';

import { createJsonLogger } from '../shared/logger.js';
import type { Logger } from '../shared/logger.js';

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

/**
 * B-116 — `/v1/health` is the ECOSYSTEM's name for this answer (theo-contracts/httpsurface, D5).
 * Measured across nine services: four spelled it `healthz`, three `health`, and the contract chose
 * `health` because the `z` suffix is a Kubernetes-era convention that means nothing to someone
 * calling a `/v1` API — it stays valid outside the versioned prefix, where cluster probes point.
 *
 * The `healthz` route is NOT replaced. The Docker HEALTHCHECK points at it (see this file's
 * header), and renaming would make the container report unhealthy the moment this deploys. The
 * contract's migration is additive: both answer, and removal is its own item after a deadline.
 */
const healthRoute = createRoute({
  ...healthzRoute,
  path: '/v1/health',
});

export function registerHealthzRoute(app: OpenAPIHono): void {
  const liveness = (c: Parameters<Parameters<typeof app.openapi>[1]>[0]) =>
    c.json({ status: 'ok' as const }, 200);
  app.openapi(healthzRoute, liveness);
  app.openapi(healthRoute, liveness);
}

/** Readiness probe wraps the DB check in this timeout so a hung DB can't hang the probe. */
const READY_DB_TIMEOUT_MS = 2_000;

const readySchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.object({ db: z.enum(['ok', 'fail', 'skipped', 'ephemeral']) }),
});

const readyzRoute = createRoute({
  method: 'get',
  path: '/v1/healthz/ready',
  responses: {
    200: {
      content: { 'application/json': { schema: readySchema } },
      description: 'Service is ready to serve traffic',
    },
    503: {
      content: { 'application/json': { schema: readySchema } },
      description: 'Service is not ready — a required dependency is unavailable',
    },
  },
  tags: ['health'],
});

/**
 * Register GET /v1/healthz/ready.
 *
 * `dbProbe` (injected by the composition root) resolves when the DB answers. Absent → no
 * DB dependency declared: the TEST-DOUBLE default, which stays `ready`/`skipped`.
 *
 * `ephemeral` (v9-M1, ADR 0008 D5) is the other half of that distinction: the process
 * BOOTED without persistence behind THEORAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE — permanent
 * incapacity, so it answers 503 "to avoid directing traffic to Pods that can only respond
 * with error messages". It is checked FIRST, so ephemeral mode never pays the probe
 * timeout and never depends on whether a pool happened to be injected.
 */
/** B-116 — the canonical spelling of the same readiness answer. See `healthRoute` above. */
const healthReadyRoute = createRoute({
  ...readyzRoute,
  path: '/v1/health/ready',
});

export function registerReadyzRoute(
  app: OpenAPIHono,
  dbProbe?: () => Promise<void>,
  ephemeral?: boolean,
  logger: Logger = createJsonLogger(),
): void {
  const readiness = async (c: Parameters<Parameters<typeof app.openapi>[1]>[0]) => {
    if (ephemeral === true) {
      return c.json({ status: 'not_ready' as const, checks: { db: 'ephemeral' as const } }, 503);
    }
    if (dbProbe === undefined) {
      return c.json({ status: 'ready' as const, checks: { db: 'skipped' as const } }, 200);
    }
    try {
      await Promise.race([
        dbProbe(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('db_probe_timeout')), READY_DB_TIMEOUT_MS),
        ),
      ]);
      return c.json({ status: 'ready' as const, checks: { db: 'ok' as const } }, 200);
    } catch (err) {
      // Issue #235: this used to be a bare `catch {}`, so a 503 carried no cause anywhere and
      // a probe that could never succeed looked exactly like a database that was down.
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(
        { check: 'db', error_name: error.name, error_message: error.message },
        'readiness_probe_failed',
      );
      return c.json({ status: 'not_ready' as const, checks: { db: 'fail' as const } }, 503);
    }
  };

  app.openapi(readyzRoute, readiness);
  app.openapi(healthReadyRoute, readiness);
}
