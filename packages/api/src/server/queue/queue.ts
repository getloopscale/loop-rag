/**
 * pg-boss DIP wrapper. The ONLY module in `packages/api/` allowed to import
 * `pg-boss` directly — all other consumers (worker.ts, handlers, tests) MUST
 * route through `resolveQueue` + `JOB_NAMES` to honor Unbreakable Rule 11
 * (Dependency Inversion: domain depends on the boundary, not the concrete
 * pg-boss types).
 *
 * Shape mirrors `resolvePool` in `packages/api/src/server.ts:39-57` — twin
 * functions for twin Postgres-backed resources (Pool + pg-boss share the
 * SAME `LOOPRAG_PG_URI` because pg-boss auto-creates its `pgboss` schema in
 * the LOOPRAG database on first `Boss.start()`).
 *
 * @see ADR D1 (pg-boss ^10.4.2 as queue engine — engine pin justified by
 *   Node-20 compatibility; v11+ deferred to backlog `r4-api-pg-boss-major-bump`)
 * @see ADR D2 (Separate worker process via `packages/api/src/worker.ts`)
 * @see Unbreakable Rule 11 (DIP wrapper around concrete dep)
 */
import type { Pool } from 'pg';
import PgBoss from 'pg-boss';

import { redactUri } from '../shared/redact-uri.js';

/**
 * Job-name registry. Frozen at runtime (Object.freeze) AND at compile-time
 * (`as const` narrows entries to string literals). Single entry — webhook
 * delivery + future job types add ONE line each per Rule 11 YAGNI (current
 * MVP has one consumer: the ingest worker in `worker.ts`).
 */
export const JOB_NAMES = Object.freeze({
  INGEST_DOCUMENT: 'ingest_document',
  // The same work, for a document whose file needs OCR first. It takes minutes, and apart it holds nobody back (#540).
  INGEST_SCAN: 'ingest_scan',
  WEBHOOK_DELIVERY: 'webhook_delivery',
  // M12 connector-foundation: a per-connection incremental sync run.
  CONNECTOR_SYNC: 'connector_sync',
  // A wiki page has a new name: the links to it are written again (#356).
  WIKI_RELINK: 'wiki_relink',
} as const);

/**
 * R4.1.6 T0.2 — DLQ queue name for webhook deliveries that exhausted
 * `WEBHOOK_DELIVERY_SEND_OPTIONS.retryLimit` retries. pg-boss v10's
 * `deadLetter: <queue-name>` option auto-redirects exhausted jobs into
 * this queue at the SQL layer. `server.ts` MUST call `boss.createQueue`
 * on this name BEFORE the first `boss.send(..., {deadLetter})` per
 * EC-2 absorbed (DLQ-queue-creation-order).
 *
 * NOT a `JOB_NAMES` entry because no worker registers against the DLQ
 * (it is read-only audit consumed via `GET /v1/webhook_deliveries`).
 */
export const WEBHOOK_DELIVERY_DLQ_QUEUE_NAME = 'webhook_delivery_dlq' as const;

/**
 * Job-level send options per EC-15 base policy: `retryLimit: 0` — failures
 * land in pg-boss's failed-state retention pool (pg-boss v10 stores
 * failed jobs in-table; there is no separate DLQ); operators trigger a
 * NEW job via POST /v1/documents/:id/retry (which honors per-stage
 * checkpoints from T3.3 to skip already-completed work). The
 * parsing-stage-only retry-1 nuance from EC-15's
 * permissive clause is DEFERRED to backlog `r4-api-parsing-retry-once-only`
 * (pg-boss retryLimit is whole-job not per-stage in v10).
 *
 * NOTE: in pg-boss v10, `retryLimit` lives on `SendOptions` (the producer
 * side at T4.2 handler) — NOT on `WorkOptions` (the consumer side at
 * T4.1 worker). This const exports the canonical send-time policy for
 * T4.2 to import.
 *
 * @see EC-15 absorbed (DOCUMENT) — retry policy
 */
// F-pipe-1 absorbed: type-narrow against `PgBoss.SendOptions` so the TS
// compiler errors if pg-boss renames `retryLimit` on a major bump (deferred
// to backlog `r4-api-pg-boss-major-bump`). Previously typed as a structural
// `Readonly<{retryLimit:number}>` which would silently accept a rename.
export const INGEST_SEND_OPTIONS: Readonly<Pick<PgBoss.SendOptions, 'retryLimit'>> = Object.freeze({
  retryLimit: 0,
});

/**
 * A long scan can take longer than the 15 minutes that pg-boss gives a job. The lease of the document,
 * and not this, tells that a worker died (#347).
 */
export const SCAN_EXPIRES_IN_SECONDS = 6 * 60 * 60;

/**
 * R4.1.6 T0.2 — send-options for `loopscale_webhook_delivery` jobs.
 *
 * EC-1 absorbed: pg-boss v10.4.2 does NOT expose `retryDelayMax`
 * (added in v11+). The blueprint specified it as a defensive cap;
 * with `retryLimit: 5` + `retryDelay: 2` + `retryBackoff: true`, the
 * exponential formula `2 * 2^N` produces delays of {2, 4, 8, 16, 32}s
 * across attempts 1..5 — peak 32s on attempt 5. Bounded by retryLimit
 * itself, so the missing ceiling is acceptable for v1. When pg-boss
 * bumps to v11+ (backlog `r4-api-pg-boss-major-bump`), add
 * `retryDelayMax: 300` here for defense against any future retryLimit
 * inflation.
 *
 * Per ADR D2 + blueprint Q4: pg-boss first-class DLQ via `deadLetter`
 * option auto-redirects exhausted jobs into `WEBHOOK_DELIVERY_DLQ_QUEUE_NAME`.
 * F-pipe-1 typecheck-guard pattern (mirror of INGEST_SEND_OPTIONS): the
 * Pick narrows against `PgBoss.SendOptions` so a future pg-boss rename
 * surfaces as a TS error here rather than silent acceptance.
 *
 * @see plan ADR D2 / blueprint § Q4 / edge-case-plan EC-1
 */
export const WEBHOOK_DELIVERY_SEND_OPTIONS: Readonly<
  Pick<PgBoss.SendOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff' | 'expireInSeconds' | 'deadLetter'>
> = Object.freeze({
  retryLimit: 5,
  retryDelay: 2,
  retryBackoff: true,
  expireInSeconds: 60,
  deadLetter: WEBHOOK_DELIVERY_DLQ_QUEUE_NAME,
});

/**
 * v9-M3 T0.1 — send-options for `connector_sync` jobs.
 *
 * BEFORE this constant, `connectors.ts` enqueued CONNECTOR_SYNC with NO third
 * argument — the only enqueue site in the repo to do so — and therefore inherited
 * pg-boss's own defaults: `retryLimit: 2`, `retryDelay: 0`, `retryBackoff: false`.
 * That is three executions of a long, network-bound provider scan back-to-back
 * with ZERO spacing, which multiplies every upstream call by three at exactly the
 * moment the provider is least able to serve them.
 *
 * What changes and what does NOT:
 *  - `retryLimit: 2` is pg-boss's own default, restated EXPLICITLY. A job-level
 *    retry is the layer that survives a worker restart mid-scan, so unlike
 *    `INGEST_SEND_OPTIONS` (retryLimit: 0, because ingest owns its idempotency)
 *    it is deliberately kept. Declaring it is the point: the attempt budget
 *    (v9-M3 T3.2) is `job retries x in-call retries x vendor SDK attempts`, and
 *    an emergent job factor makes the declared total a fiction.
 *  - `retryDelay: 30` + `retryBackoff: true` is the actual behavioural fix:
 *    pg-boss's `retryDelay * 2^N` yields 30s then 60s instead of 0s then 0s.
 *
 * `expireInSeconds` is deliberately NOT set here — job-duration coherence is
 * ROADMAP-v9 M6's declared bullet, and setting it here would duplicate an
 * ownership boundary (plan ADR D8).
 *
 * F-pipe-1 typecheck-guard pattern (mirror of the two constants above): the
 * `Pick` narrows against `PgBoss.SendOptions`, so a pg-boss rename of any key
 * surfaces as a TS error here rather than being silently accepted.
 *
 * @see .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md T0.1
 */
export const CONNECTOR_SYNC_SEND_OPTIONS: Readonly<
  Pick<PgBoss.SendOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff'>
> = Object.freeze({
  retryLimit: 2,
  retryDelay: 30,
  retryBackoff: true,
});

/**
 * r6-api-webhook-outbox (ADR D2): pg-boss v10 deduplicates same-`singletonKey`
 * sends ONLY within a `singletonSeconds` throttle window — a plain singletonKey
 * does NOT dedup sequential sends (verified against pg-boss@10.4.2). The
 * enqueuer + the reconciler both send with `singletonKey=delivery_id` + this
 * window so a race between the original send and a reconciler re-enqueue
 * collapses to one job. The window comfortably exceeds the default orphan age
 * (60s) so a recovering re-enqueue dedups against a recent original send.
 * Delivery is at-least-once regardless (consumers dedup on `event_id`); this is
 * an efficiency guard, not the correctness guarantee.
 */
export const WEBHOOK_DELIVERY_SINGLETON_SECONDS = 120;

/**
 * Resolver deps — mirrors `ResolvePoolDeps` shape. `buildQueue` is the test
 * seam (unit tests inject a fake `PgBoss` stub so the `resolveQueue` contract
 * is verifiable without opening a real Postgres connection).
 */
interface ResolveQueueDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly warn: (msg: string) => void;
  readonly buildQueue?: (config: PgBoss.ConstructorOptions) => PgBoss;
  /** The connections to use, instead of a pool of the queue's own. Whoever gives it closes it. */
  readonly pool?: Pick<Pool, 'query'>;
}

/**
 * Build a pg-boss queue client from `LOOPRAG_PG_URI` env, or `undefined`
 * (with a logged warning) when the env is unset/empty. Mirrors
 * `resolvePool` honesty: NEVER throws on missing env — the caller decides
 * whether absence is fatal (e.g., the worker.ts entrypoint refuses to boot
 * without a queue; the HTTP `createApp` boots with an absent queue and
 * fails-fast on handler enqueue attempts instead).
 */
export function resolveQueue(deps: ResolveQueueDeps): PgBoss | undefined {
  const pgUri = deps.env['LOOPRAG_PG_URI'];
  if (pgUri === undefined || pgUri === '') {
    deps.warn(
      '[looprag-api] LOOPRAG_PG_URI not set — queue is undefined (async ingest endpoints will fail-fast on enqueue).',
    );
    return undefined;
  }
  const builder = deps.buildQueue ?? ((config) => new PgBoss(config));
  const { pool } = deps;
  const queue = builder({
    connectionString: pgUri,
    application_name: 'looprag-api',
    ...(pool === undefined ? {} : { db: { executeSql: (text: string, values: unknown[]) => pool.query(text, values) } }),
  });
  // #202: pg-boss owns a second pg.Pool and re-emits its errors on the PgBoss instance, so an
  // idle connection killed by a Postgres restart reaches here. Without a listener the emit
  // throws and takes the process down, whatever the API pool does. pg-boss reconnects on the
  // next poll; the event only needs to be recorded.
  queue.on('error', (err) => {
    deps.warn(`[looprag-api] queue connection error: ${redactUri(String(err))}`);
  });
  return queue;
}

/**
 * Create EVERY application queue idempotently, BEFORE any producer `boss.send`
 * or consumer `boss.work` (issue #118). pg-boss v10 requires the target queue
 * to exist via `createQueue` first — otherwise the producer `send`
 * partition-fails (`execPartition.c`) and the HTTP ingest handler surfaces a
 * 500 (docs then sit in `status='pending'` forever, because no job was ever
 * enqueued). `createQueue` is idempotent, so this is safe to call from BOTH
 * entrypoints — the HTTP `server.ts` boot AND the `worker.ts` boot — whichever
 * starts first creates the queues. Centralizing the list here (instead of
 * ad-hoc `createQueue` calls scattered across boot blocks) eliminates the whole
 * "forgot to createQueue X" class: a NEW queue is added to `JOB_NAMES` and to
 * this one function, and both entrypoints get it for free.
 *
 * The DLQ name is included (no worker registers against it, but the webhook
 * `deadLetter` send option redirects into it at the SQL layer, so it MUST
 * exist before the first webhook send — the EC-2 ordering invariant).
 */
export async function ensureQueues(boss: Pick<PgBoss, 'createQueue'>): Promise<void> {
  await boss.createQueue(JOB_NAMES.INGEST_DOCUMENT);
  await boss.createQueue(JOB_NAMES.INGEST_SCAN);
  await boss.createQueue(JOB_NAMES.WEBHOOK_DELIVERY);
  await boss.createQueue(WEBHOOK_DELIVERY_DLQ_QUEUE_NAME);
  await boss.createQueue(JOB_NAMES.CONNECTOR_SYNC);
  await boss.createQueue(JOB_NAMES.WIKI_RELINK);
}
