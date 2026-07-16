/**
 * Node entry point for `looprag-api`. Boots the Hono app via
 * `@hono/node-server`, listens on PORT (default 8787), and logs the
 * resolved address. Mirrors loopmem's runner shape.
 *
 * R4.1.2 (EC-3 absorbed): when `LOOPKNOWLEDGE_PG_URI` is exported, this
 * entry point builds a `pg.Pool` and injects it into `createApp({pool})`
 * so collections persist to Postgres. Without the env var, the
 * in-memory fallback is used and a warning is logged so operators
 * notice that data will NOT survive restart.
 *
 * R4.1.3 T4.3: also resolves a `pg-boss` queue via `resolveQueue` (same
 * `LOOPKNOWLEDGE_PG_URI` per ADR D1 — pg-boss co-locates in the LOOPKNOWLEDGE
 * Postgres schema). The queue is injected into `createApp({pool, queue})`
 * so POST `/v1/documents/raw` + `/url` can enqueue ingest jobs. Without
 * the queue, those endpoints return 503. Worker boot (the consumer of
 * those jobs) is a SEPARATE process — see `packages/api/src/worker.ts`
 * + the `worker` npm script + T5.3 docker-compose worker service.
 *
 * F-dom-3 + F-dom-4 absorbed: Pool tuning (connectionTimeoutMillis,
 * idleTimeoutMillis, application_name) prevents the ~120s OS TCP
 * retry hang on misconfigured URIs. SIGTERM/SIGINT shutdown wraps
 * the server.close + queue.stop + pool.end in try/finally + a deadline
 * so container shutdowns are bounded even when graceful drain fails.
 * Drain ORDER on shutdown: server.close → queue.stop → pool.end (HTTP
 * acceptors first, queue producers second, pool resources last).
 */
import { serve } from '@hono/node-server';
import { Pool, type PoolConfig } from 'pg';
import type PgBoss from 'pg-boss';

import { createApp } from './server/app.js';
import { setupGracefulDrain } from './server/queue/graceful-drain.js';
import { JOB_NAMES, ensureQueues, resolveQueue } from './server/queue/queue.js';
import { createPostgresWebhookEndpointsRepository } from './server/store/webhook-endpoints-store-pg.js';
import { createWebhookDeliveryHandler } from './server/webhooks/webhook-delivery-worker.js';
import { startReconciler, type ReconcilerHandle } from './server/webhooks/webhook-reconciler.js';
import { createHttpWebhookSender, realClock } from './server/webhooks/webhook-sender.js';
import { signWebhookBody, verifyWebhookSignature } from './server/webhooks/webhook-signing.js';

const SHUTDOWN_DEADLINE_MS = 30_000;

/**
 * F-tests-6 absorbed: extract Pool resolution so it is testable as a
 * pure function. Returns `undefined` when `LOOPKNOWLEDGE_PG_URI` is unset
 * AND logs a warning via the injected logger (default: console).
 *
 * NOTE: production callers MUST consume the resolved Pool; tests can
 * inject a no-op logger or a recording spy to assert on the warn call.
 */
export interface ResolvePoolDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly warn: (msg: string) => void;
  readonly buildPool?: (config: PoolConfig) => Pool;
}

export function resolvePool(deps: ResolvePoolDeps): Pool | undefined {
  const pgUri = deps.env['LOOPKNOWLEDGE_PG_URI'];
  if (pgUri === undefined || pgUri === '') {
    deps.warn(
      '[looprag-api] LOOPKNOWLEDGE_PG_URI not set — using in-memory store (data will NOT persist across restarts).',
    );
    return undefined;
  }
  const builder = deps.buildPool ?? ((config) => new Pool(config));
  return builder({
    connectionString: pgUri,
    // F-dom-4 absorbed: fail fast on misconfigured URIs (default is
    // unlimited which lets a wrong-port URI hang the first request
    // for ~120s of OS TCP retry).
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: 'looprag-api',
  });
}

// Boot — only executed when this file is the entry point (not when
// imported by tests).
if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  /* eslint-disable no-console */
  // r4-api-workspace-isolation: the F-dom-5 `LOOPKNOWLEDGE_ACK_NO_AUTH` refuse-to-boot
  // guard is REMOVED. Per-workspace authorization now scopes every /v1 object to
  // the workspace resolved from the API key (cross-workspace access → 404), so
  // the multitenant-unsafe condition that guard protected against no longer
  // exists. Auth posture: when LOOPKNOWLEDGE_API_KEY is set (or a pool-backed
  // api_keys table is populated) requests are authenticated + scoped; with
  // neither, the server runs in single-"default"-workspace dev mode (no
  // cross-tenant surface). OWASP A01:2021 — closed.
  const port = Number(process.env['PORT'] ?? 8787);
  const pool = resolvePool({ env: process.env, warn: (msg) => console.warn(msg) });
  const queue = resolveQueue({ env: process.env, warn: (msg) => console.warn(msg) });

  const opts: { pool?: Pool; queue?: PgBoss } = {};
  if (pool !== undefined) opts.pool = pool;
  if (queue !== undefined) opts.queue = queue;
  const app = createApp(opts);

  // r6-api-webhook-outbox: the reconciler handle, set when both a queue and a
  // pool exist. Stopped FIRST in graceful drain so no re-enqueue races a
  // stopping queue.
  let reconciler: ReconcilerHandle | undefined;

  // F-pipe-4 fix: await queue.start() BEFORE serve() — otherwise a POST
  // arriving during pg-boss schema bootstrap calls queue.send on an
  // uninitialised Boss and throws 500. Sequencing the start ensures the
  // HTTP server only accepts traffic when the queue is fully bootstrapped.
  if (queue !== undefined) {
    await queue.start();

    // Issue #118: create EVERY app queue (ingest_document, webhook_delivery,
    // DLQ, connector_sync) BEFORE any producer send. pg-boss v10 partition-fails
    // a send to a queue that was never createQueue'd — which surfaced as HTTP 500
    // on POST /v1/documents/raw in fresh environments (only ingest/connector were
    // missing here). EC-2 ordering (DLQ before the first webhook deadLetter send)
    // is preserved: ensureQueues creates the DLQ too.
    await ensureQueues(queue);

    if (pool !== undefined) {
      const webhookRepo = createPostgresWebhookEndpointsRepository(pool);
      const sender = createHttpWebhookSender({ fetch: globalThis.fetch });
      const deliveryHandler = createWebhookDeliveryHandler({
        repo: webhookRepo,
        sender,
        signer: { signWebhookBody, verifyWebhookSignature },
        clock: realClock,
      });
      await queue.work(
        JOB_NAMES.WEBHOOK_DELIVERY,
        // F#16: includeMetadata exposes job.retryCount so the delivery worker
        // records an accurate attempt_count in the audit log on each retry.
        { pollingIntervalSeconds: 2, includeMetadata: true },
        deliveryHandler,
      );

      // r6-api-webhook-outbox: start the orphan-recovery reconciler. Closes the
      // H1 crash window — re-enqueues webhook_deliveries rows whose original
      // send never landed. Interval + orphan-age are env-tunable.
      const reconcileMs = Number(process.env['LOOPKNOWLEDGE_WEBHOOK_RECONCILE_MS'] ?? 30_000);
      const orphanAgeMs = Number(process.env['LOOPKNOWLEDGE_WEBHOOK_ORPHAN_AGE_MS'] ?? 60_000);
      reconciler = startReconciler(
        {
          repo: webhookRepo,
          queue,
          batchLimit: 100,
          orphanAgeMs,
          logger: console,
        },
        reconcileMs,
      );
    }
  }

  const server = serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
    console.log(`looprag-api listening on http://127.0.0.1:${actualPort}`);
  });

  // F-arch-8 fix: unify graceful drain via setupGracefulDrain from T2.6.
  // Previously this file had a bespoke try/finally + deadline loop that
  // diverged from worker.ts's pattern (DRY violation that re-created the
  // problem the T2.6 in-tree helper was supposed to solve). Both
  // entrypoints now share ONE drain contract. Errors from individual
  // drainables are wrapped to log + continue (the previous bespoke
  // implementation swallowed errors via per-drainable try/catch; the
  // helper aborts on first throw, so we adapt each drainable to be
  // best-effort to preserve the previous semantics).
  const drainables: (() => Promise<void>)[] = [
    () =>
      new Promise<void>((resolve) => {
        server.close((err) => {
          if (err) console.error('[looprag-api] server.close() failed during shutdown:', err);
          resolve();
        });
      }),
  ];
  // r6-api-webhook-outbox: stop the reconciler BEFORE queue.stop so it cannot
  // enqueue against a stopping queue.
  if (reconciler !== undefined) {
    const stop = reconciler.stop;
    drainables.push(() => {
      stop();
      return Promise.resolve();
    });
  }
  if (queue !== undefined) {
    drainables.push(async () => {
      try {
        await queue.stop();
      } catch (err) {
        console.error('[looprag-api] queue.stop() failed during shutdown:', err);
      }
    });
  }
  if (pool !== undefined) {
    drainables.push(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('[looprag-api] pool.end() failed during shutdown:', err);
      }
    });
  }
  setupGracefulDrain({
    drainables,
    timeoutMs: SHUTDOWN_DEADLINE_MS,
    logger: {
      info: (obj, msg) => console.log(`[looprag-api] ${msg}`, obj),
      error: (obj, msg) => console.error(`[looprag-api] ${msg}`, obj),
    },
  });
  /* eslint-enable no-console */
}
