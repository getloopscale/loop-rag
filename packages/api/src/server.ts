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
import { resolveQueue } from './server/lib/queue.js';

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
  // F-dom-5 fix: fail-closed authn posture at deploy boundary. The slice
  // ships WITHOUT per-request auth (no AuthVerifier wired); operators
  // who deploy this to anything beyond a private dev env MUST opt in via
  // `LOOPKNOWLEDGE_ACK_NO_AUTH=1`. README must NOT use production-ready language
  // until per-handler IDOR (assertCallerOwns) lands in backlog slice
  // `r4-api-documents-tenancy-and-authz`. OWASP A01:2021 — fail-closed.
  if (process.env['LOOPKNOWLEDGE_ACK_NO_AUTH'] !== '1') {
    console.error(
      '[looprag-api] REFUSING TO BOOT — no authn wired on /v1/documents endpoints. ' +
        'This slice is multitenant-unsafe by design (see review F-dom-5 + backlog ' +
        'r4-api-documents-tenancy-and-authz). To opt in for trusted dev/private ' +
        'networks, export LOOPKNOWLEDGE_ACK_NO_AUTH=1.',
    );
    process.exit(1);
  }
  const port = Number(process.env['PORT'] ?? 8787);
  const pool = resolvePool({ env: process.env, warn: (msg) => console.warn(msg) });
  const queue = resolveQueue({ env: process.env, warn: (msg) => console.warn(msg) });

  const opts: { pool?: Pool; queue?: PgBoss } = {};
  if (pool !== undefined) opts.pool = pool;
  if (queue !== undefined) opts.queue = queue;
  const app = createApp(opts);

  // F-pipe-4 fix: await queue.start() BEFORE serve() — otherwise a POST
  // arriving during pg-boss schema bootstrap calls queue.send on an
  // uninitialised Boss and throws 500. Sequencing the start ensures the
  // HTTP server only accepts traffic when the queue is fully bootstrapped.
  if (queue !== undefined) {
    await queue.start();
  }

  const server = serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
    console.log(`looprag-api listening on http://127.0.0.1:${actualPort}`);
  });

  // F-dom-3 absorbed + R4.1.3 T4.3: shutdown wraps server.close +
  // queue.stop + pool.end in try/finally + a hard deadline so containers
  // exit even when one of the graceful drains hangs. Drain ORDER:
  // server.close (stop accepting new requests) → queue.stop (let pg-boss
  // drain in-flight enqueues) → pool.end (release Postgres connections).
  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[looprag-api] received ${signal}; shutting down...`);
    const deadline = setTimeout(() => {
      console.error(`[looprag-api] graceful shutdown exceeded ${SHUTDOWN_DEADLINE_MS}ms; forcing exit`);
      process.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
    deadline.unref();
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    } finally {
      if (queue !== undefined) {
        try {
          await queue.stop();
        } catch (err) {
          console.error('[looprag-api] queue.stop() failed during shutdown:', err);
        }
      }
      if (pool !== undefined) {
        try {
          await pool.end();
        } catch (err) {
          console.error('[looprag-api] pool.end() failed during shutdown:', err);
        }
      }
      clearTimeout(deadline);
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  /* eslint-enable no-console */
}
