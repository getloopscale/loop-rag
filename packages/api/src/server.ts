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
import { tenantScopedPool } from 'looprag/tenant-isolation';
import { serve } from '@hono/node-server';
import { Pool, type PoolConfig } from 'pg';
import type PgBoss from 'pg-boss';

import { createApp } from './server/app.js';
import { setupGracefulDrain } from './server/queue/graceful-drain.js';
import { JOB_NAMES, ensureQueues, resolveQueue } from './server/queue/queue.js';
import { DatabaseRoleRefusal, assertRequestRoleContained } from './server/shared/db-role-guard.js';
import { BootConfigError, validateBootEnvironment } from './server/shared/env-guard.js';
import { createJsonLogger } from './server/shared/logger.js';
import { createPostgresWebhookEndpointsRepository } from './server/store/webhook-endpoints-store-pg.js';
import { createWebhookDeliveryHandler } from './server/webhooks/webhook-delivery-worker.js';
import { startReconciler, type ReconcilerHandle } from './server/webhooks/webhook-reconciler.js';
import { createHttpWebhookSender, realClock } from './server/webhooks/webhook-sender.js';
import { signWebhookBody, verifyWebhookSignature } from './server/webhooks/webhook-signing.js';

const SHUTDOWN_DEADLINE_MS = 30_000;

/**
 * v9-M1 EC-12 — replace the userinfo of any postgres URI with `***` before it reaches a
 * log sink. A dependency's own bootstrap error can embed the connection configuration,
 * and this entrypoint deliberately makes stdout a durable, scraped sink — which would
 * turn a transient stderr trace nobody ingests into a password in the log store.
 */
/**
 * Credential shapes a connection string can take. Table-driven because the v9-M1
 * /review defeated a single-pattern version 6 times out of 10: it assumed the
 * userinfo held no `@`, stopped at whitespace, and knew only the URI form — so an
 * unencoded `@`, a space in the password, `?password=`, a libpq DSN and a
 * `PGPASSWORD=` prefix all reached the sink intact.
 *
 * EC-12 makes this load-bearing: this milestone routes boot failures through the
 * DURABLE structured logger, so a leak here is a password in the log store, not a
 * transient stderr line nobody ingests.
 */
const CREDENTIAL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // URI userinfo. Anchored on the HOST DELIMITER, not on greed: everything between the
  // scheme and the LAST `@` that is still followed by a host is userinfo, so an
  // unencoded `@`, `/` or space inside the password cannot terminate the match early —
  // while `[^\r\n]` plus the host lookahead keep it from spanning newlines or swallowing
  // the hostname when a later `@` appears elsewhere on the line (re-review M-7: the
  // previous `[^/]*@` ate `hostA` out of a two-URI stack frame and collapsed traces).
  // `[\w+.-]+` covers `postgresql+psycopg2://` and friends.
  [/([\w+.-]+:\/\/)[^\r\n]*?@(?=[\w.[][^\s@]*(?:[\s/:)\]]|$))/gi, '$1***@'],
  // `?password=` / `&password=` query parameter.
  [/([?&]password=)[^&\s]+/gi, '$1***'],
  // libpq DSN keyword form: `password=secret` outside a URI. No idempotence guard —
  // `(?!\*\*\*)` was itself a bypass, leaving any value that merely STARTS with `***`
  // untouched (re-review M-6). Re-redacting an already-redacted value is harmless.
  [/(\bpassword=)[^\s&]+/gi, '$1***'],
  // `PGPASSWORD=secret` as an env assignment.
  [/(\bPGPASSWORD=)[^\s]+/gi, '$1***'],
];

export const redactUri = (text: string): string =>
  CREDENTIAL_PATTERNS.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), text);

/** Emitted once at boot when the ephemeral opt-in is honored (ADR 0008 D4). */
const EPHEMERAL_BANNER =
  '[looprag-api] EPHEMERAL MODE — LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE is set, so this ' +
  'process runs on in-memory stores. Every write is lost on restart, and /v1/healthz/ready ' +
  'reports not_ready so no orchestrator routes production traffic here.';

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
}

export function resolvePool(deps: ResolvePoolDeps): Pool | undefined {
  const pgUri = deps.uri ?? deps.env['LOOPKNOWLEDGE_PG_URI'];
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
    // Teto de conexões DECLARADO, nunca herdado: sem `max` o node-postgres usa o
    // default da biblioteca, que muda com a versão sem aparecer em nenhum diff.
    max: 10,
    // Aposenta cada conexão por TEMPO. Sem isto o node-postgres mantém um cliente
    // vivo indefinidamente: depois de um failover do Postgres gerenciado — ou de um
    // proxy reciclando conexões por baixo — o pool segue entregando clientes que
    // apontam para um servidor que já não existe, e o sintoma é um gotejar de queries
    // com erro, não uma queda que alguém perceba. `idleTimeoutMillis` fecha só a
    // metade ociosa; uma conexão em uso constante nunca era reciclada.
    maxLifetimeSeconds: 3_600,
    application_name: 'looprag-api',
  });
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

  // r4-api-workspace-isolation: the F-dom-5 `LOOPKNOWLEDGE_ACK_NO_AUTH` refuse-to-boot
  // guard is REMOVED. Per-workspace authorization now scopes every /v1 object to
  // the workspace resolved from the API key (cross-workspace access → 404), so
  // the multitenant-unsafe condition that guard protected against no longer
  // exists. Auth posture: when LOOPKNOWLEDGE_API_KEY is set (or a pool-backed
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
  const pool = rawPool === undefined ? undefined : tenantScopedPool(rawPool);
  const queue = resolveQueue({ env: process.env, warn });

  // v9-M1: the readiness verdict follows the BOOT DECISION, not pool presence — an
  // operator who sets both the URI and the opt-in gets a real Pool AND a 503, and that
  // precedence is deliberate (ADR 0008 D5).
  const opts: { pool?: Pool; rawPool?: Pool; queue?: PgBoss; ephemeral: boolean } = {
    ephemeral: bootEnv.mode === 'ephemeral',
  };
  if (pool !== undefined) opts.pool = pool;
  // Credential resolution needs the unscoped handle — see CreateServerOptions.rawPool.
  if (rawPool !== undefined) opts.rawPool = rawPool;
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
          if (err) console.error('[looprag-api] server.close() failed during shutdown:', redactUri(String(err)));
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
