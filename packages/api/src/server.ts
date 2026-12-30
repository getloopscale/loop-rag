/**
 * Node entry point for `looprag-api`. Boots the Hono app via
 * `@hono/node-server`, listens on PORT (default 8787), and logs the
 * resolved address. Mirrors loopmem's runner shape.
 *
 * R4.1.2 (EC-3 absorbed): when `LOOPRAG_PG_URI` is exported, this
 * entry point builds a `pg.Pool` and injects it into `createApp({pool})`
 * so collections persist to Postgres. Without the env var, the
 * in-memory fallback is used and a warning is logged so operators
 * notice that data will NOT survive restart.
 *
 * R4.1.3 T4.3: also resolves a `pg-boss` queue via `resolveQueue` (same
 * `LOOPRAG_PG_URI` per ADR D1 — pg-boss co-locates in the LOOPRAG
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
import { tenantScopedPool } from 'looprag-core/tenant-isolation';
import { Pool, type PoolConfig } from 'pg';
import type PgBoss from 'pg-boss';

import { createApp } from './server/app.js';
import { warnWithoutFfmpeg } from './server/ingest/video-frames.js';
import { createServiceMetrics, metricsPortFrom, serveMetrics } from './server/metrics/service-metrics.js';
import { createWaitingFiles, type WaitingFiles } from './server/ingest/waiting-files.js';
import { originalStorageFrom } from './server/originals/original-storage.js';
import { createOriginals, type Originals } from './server/originals/originals.js';
import { setupGracefulDrain } from './server/queue/graceful-drain.js';
import { ensureQueues, resolveQueue } from './server/queue/queue.js';
import { DatabaseRoleRefusal, assertRequestRoleContained } from './server/shared/db-role-guard.js';
import { BootConfigError, validateBootEnvironment } from './server/shared/env-guard.js';
import { createJsonLogger } from './server/shared/logger.js';
import { redactUri } from './server/shared/redact-uri.js';

const SHUTDOWN_DEADLINE_MS = 30_000;

// The redaction lives in its own module so `queue.ts` can share it (#202). Re-exported
// because `mcp.ts`, `migrate.ts` and the tests import it from here.
export { redactUri };

/** Emitted once at boot when the ephemeral opt-in is honored (ADR 0008 D4). */
const EPHEMERAL_BANNER =
  '[looprag-api] EPHEMERAL MODE — LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE is set, so this ' +
  'process runs on in-memory stores. Every write is lost on restart, and /v1/healthz/ready ' +
  'reports not_ready so no orchestrator routes production traffic here.';

/**
 * F-tests-6 absorbed: extract Pool resolution so it is testable as a
 * pure function. Returns `undefined` when `LOOPRAG_PG_URI` is unset
 * AND logs a warning via the injected logger (default: console).
 *
 * NOTE: production callers MUST consume the resolved Pool; tests can
 * inject a no-op logger or a recording spy to assert on the warn call.
 */
export interface ResolvePoolDeps {
  readonly env: NodeJS.ProcessEnv;
  /**
   * The URI already validated (and trimmed) by `validateBootEnvironment`. The boot
   * path passes it so the pool is built from the value the guard actually checked.
   * Without it `resolvePool` re-read the raw env var, which made the guard's trim
   * dead code and let the two paths drift — a validated value nobody consumes is a
   * validation that does not exist (review H-2). Optional so the many test call
   * sites that only inject `env` keep working.
   */
  readonly uri?: string;
  readonly warn: (msg: string) => void;
  readonly buildPool?: (config: PoolConfig) => Pool;
  /**
   * A write does not wait for the disk. After a crash of the database the last ones may be gone,
   * always the last and never one in the middle, so this is only for work that is done again: the
   * worker's. A document it indexes takes a dozen writes, and each one waited.
   */
  readonly asynchronousCommit?: boolean;
}

export function resolvePool(deps: ResolvePoolDeps): Pool | undefined {
  const pgUri = deps.uri ?? deps.env['LOOPRAG_PG_URI'];
  if (pgUri === undefined || pgUri === '') {
    deps.warn(
      '[looprag-api] LOOPRAG_PG_URI not set — using in-memory store (data will NOT persist across restarts).',
    );
    return undefined;
  }
  const builder = deps.buildPool ?? ((config) => new Pool(config));
  const pool = builder({
    connectionString: pgUri,
    // F-dom-4 absorbed: fail fast on misconfigured URIs (default is
    // unlimited which lets a wrong-port URI hang the first request
    // for ~120s of OS TCP retry).
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Connection ceiling DECLARED, never inherited: without `max` node-postgres uses the
    // library default, which changes with the version without showing up in any diff.
    max: 10,
    // Retires each connection by TIME. Without this node-postgres keeps a client
    // alive indefinitely: after a failover of the managed Postgres, or a proxy
    // recycling connections underneath, the pool keeps handing out clients that
    // point to a server that no longer exists, and the symptom is a trickle of queries
    // failing, not an outage someone would notice. `idleTimeoutMillis` closes only the
    // idle half; a connection in constant use was never recycled.
    maxLifetimeSeconds: 3_600,
    application_name: 'looprag-api',
  });
  // #202: node-postgres re-emits the error of an IDLE client on the Pool when its connection
  // dies outside a query (Postgres restart, failover, pg_terminate_backend). With no listener
  // that emit throws, and the process dies of an uncaught exception. The pool drops the dead
  // client on its own and the next checkout opens a fresh one, so logging is all that is left.
  pool.on('error', (err) => {
    deps.warn(`[looprag-api] idle client error: ${redactUri(String(err))}`);
  });
  // The pool listens to a client only while it is idle. One in use between two queries, as in a
  // transaction, has no listener of its own (#372). Its next query fails, and who took it handles that.
  pool.on('connect', (client) => {
    client.on('error', (err) => deps.warn(`[looprag-api] client error: ${redactUri(String(err))}`));
  });
  if (deps.asynchronousCommit === true) {
    // The queries of a client run in order, so this one is before any other.
    pool.on('connect', (client) => {
      client.query('SET synchronous_commit TO off').catch((err: unknown) => {
        deps.warn(`[looprag-api] writes wait for the disk: ${redactUri(String(err))}`);
      });
    });
  }
  return pool;
}

/* eslint-disable no-console */
/**
 * v9-M1 T1.3 — the whole boot sequence, so a single top-level `.catch` owns every
 * failure path. The FIRST statement is the environment guard: it runs before any
 * `Pool` or `PgBoss` is constructed, because pg-boss's own config assert is a
 * truthiness check and it hands the config to `new pg.Pool()`, which falls back to
 * libpq localhost defaults — so a client built before validation can silently connect
 * to a phantom database (ADR 0008 D2).
 */
async function bootServer(): Promise<void> {
  const logger = createJsonLogger();
  const bootEnv = validateBootEnvironment(process.env);
  if (bootEnv.mode === 'ephemeral') {
    logger.warn({ mode: 'ephemeral', persistence: false }, EPHEMERAL_BANNER);
  }
  const warn = (msg: string): void => logger.warn({ component: 'boot' }, msg);

  // r4-api-workspace-isolation: the F-dom-5 `LOOPRAG_ACK_NO_AUTH` refuse-to-boot
  // guard is REMOVED. Per-workspace authorization now scopes every /v1 object to
  // the workspace resolved from the API key (cross-workspace access → 404), so
  // the multitenant-unsafe condition that guard protected against no longer
  // exists. Auth posture: when LOOPRAG_API_KEY is set (or a pool-backed
  // api_keys table is populated) requests are authenticated + scoped; with
  // neither, the server runs in single-"default"-workspace dev mode (no
  // cross-tenant surface). OWASP A01:2021 — closed.
  const port = Number(process.env['PORT'] ?? 8787);
  // `pgUri` lives only on the persistent branch of the discriminated union, so narrow
  // rather than reach: in ephemeral mode there is no validated URI to pass and
  // resolvePool correctly falls through to its no-pool path.
  // The request path gets the workspace-scoped view of the pool: every
  // connection it hands out carries `app.workspace_id` from the request scope,
  // which is what the fail-closed policies of migration 0027 read. Data-access
  // code is unchanged — it still just receives "a Pool".
  //
  // Handing the raw pool to a store here would silently disable tenant
  // isolation for that store alone, which is the failure this exists to remove.
  const rawPool = resolvePool({
    env: process.env,
    ...(bootEnv.mode === 'persistent' ? { uri: bootEnv.pgUri } : {}),
    warn,
  });
  // loopscale#474: refuse to serve through a role row level security does not bind. Checked
  // before the queue or the app exist, so a refusal leaves nothing running but this pool.
  // Ephemeral mode is exempt: it reports not_ready and must never receive traffic.
  if (bootEnv.mode === 'persistent' && rawPool !== undefined) {
    try {
      const posture = await assertRequestRoleContained(rawPool);
      logger.info({ component: 'boot', role: posture.role }, 'request connection is bound by row level security');
    } catch (err) {
      await rawPool.end().catch(() => undefined);
      throw err;
    }
  }
  void warnWithoutFfmpeg(warn);
  const pool = rawPool === undefined ? undefined : tenantScopedPool(rawPool);
  const queue = resolveQueue({ env: process.env, warn });

  // v9-M1: the readiness verdict follows the BOOT DECISION, not pool presence — an
  // operator who sets both the URI and the opt-in gets a real Pool AND a 503, and that
  // precedence is deliberate (ADR 0008 D5).
  const opts: { pool?: Pool; rawPool?: Pool; queue?: PgBoss; originals?: Originals; waitingFiles?: WaitingFiles; ephemeral: boolean } = {
    ephemeral: bootEnv.mode === 'ephemeral',
  };
  if (pool !== undefined) opts.pool = pool;
  // Credential resolution needs the unscoped handle — see CreateServerOptions.rawPool.
  if (rawPool !== undefined) opts.rawPool = rawPool;
  if (queue !== undefined) opts.queue = queue;
  const originalStorage = originalStorageFrom(process.env);
  if (pool !== undefined) {
    if (originalStorage !== undefined) opts.originals = createOriginals(pool, originalStorage);
    opts.waitingFiles = createWaitingFiles(pool, originalStorage);
  }
  const metricsPort = metricsPortFrom(process.env);
  // The queue has no row of a workspace, so the unscoped handle reads it.
  const metrics = metricsPort === undefined ? undefined : createServiceMetrics({ pool: rawPool, warn });
  const app = createApp({ ...opts, ...(metrics === undefined ? {} : { metrics }) });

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

    // #243: webhook delivery and the orphan reconciler run in the worker. They span every
    // workspace, and this process only holds the workspace-scoped pool, where each of their
    // queries failed with WorkspaceScopeError outside a request.
  }

  const server = serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
    console.log(`looprag-api listening on http://127.0.0.1:${actualPort}`);
  });

  const metricsServer =
    metrics === undefined || metricsPort === undefined ? undefined : serveMetrics(metrics, { port: metricsPort, warn });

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
          if (err) console.error('[looprag-api] server.close() failed during shutdown:', redactUri(String(err)));
          resolve();
        });
      }),
  ];
  if (metricsServer !== undefined) {
    drainables.push(() => Promise.resolve(metricsServer.stop()));
  }
  if (queue !== undefined) {
    drainables.push(async () => {
      try {
        await queue.stop();
      } catch (err) {
        console.error('[looprag-api] queue.stop() failed during shutdown:', redactUri(String(err)));
      }
    });
  }
  if (pool !== undefined) {
    drainables.push(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('[looprag-api] pool.end() failed during shutdown:', redactUri(String(err)));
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
}

// Boot — only executed when this file is the entry point (not when
// imported by tests).
if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  bootServer().catch((error: unknown) => {
    const logger = createJsonLogger();
    if (error instanceof BootConfigError) {
      logger.error({ variable: error.variable }, error.message);
    } else if (error instanceof DatabaseRoleRefusal) {
      logger.error({ role: error.role }, error.message);
    } else {
      // EC-15: keep the stack — a bare string conversion of the error would drop it and
      // make a queue/pool bootstrap failure LESS diagnosable than before this guard.
      // EC-12: redact both fields; a dependency's error can embed the connection URI.
      const detail = error instanceof Error ? error.message : `non-Error throw: ${typeof error}`;
      const stack = error instanceof Error ? (error.stack ?? '') : '';
      logger.error({ err: redactUri(detail), stack: redactUri(stack) }, 'boot failed');
    }
    // EC-1: NEVER terminate the process eagerly here — on a pipe (Docker/k8s/CI) that
    // discards the buffered
    // stdout write above, dropping the refusal in exactly the context that made this
    // defect high-risk. Assigning exitCode lets the event loop drain and exit 1 anyway;
    // nothing is left running, because the guard fires before any listener/pool/queue.
    process.exitCode = 1;
  });
}
/* eslint-enable no-console */
