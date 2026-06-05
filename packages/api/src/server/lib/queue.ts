/**
 * pg-boss DIP wrapper. The ONLY module in `packages/api/` allowed to import
 * `pg-boss` directly — all other consumers (worker.ts, handlers, tests) MUST
 * route through `resolveQueue` + `JOB_NAMES` to honor Unbreakable Rule 11
 * (Dependency Inversion: domain depends on the boundary, not the concrete
 * pg-boss types).
 *
 * Shape mirrors `resolvePool` in `packages/api/src/server.ts:39-57` — twin
 * functions for twin Postgres-backed resources (Pool + pg-boss share the
 * SAME `LOOPKNOWLEDGE_PG_URI` because pg-boss auto-creates its `pgboss` schema in
 * the LOOPKNOWLEDGE database on first `Boss.start()`).
 *
 * @see ADR D1 (pg-boss ^10.4.2 as queue engine — engine pin justified by
 *   Node-20 compatibility; v11+ deferred to backlog `r4-api-pg-boss-major-bump`)
 * @see ADR D2 (Separate worker process via `packages/api/src/worker.ts`)
 * @see Unbreakable Rule 11 (DIP wrapper around concrete dep)
 */
import PgBoss from 'pg-boss';

/**
 * Job-name registry. Frozen at runtime (Object.freeze) AND at compile-time
 * (`as const` narrows entries to string literals). Single entry — webhook
 * delivery + future job types add ONE line each per Rule 11 YAGNI (current
 * MVP has one consumer: the ingest worker in `worker.ts`).
 */
export const JOB_NAMES = Object.freeze({
  INGEST_DOCUMENT: 'ingest_document',
} as const);

/**
 * Resolver deps — mirrors `ResolvePoolDeps` shape. `buildQueue` is the test
 * seam (unit tests inject a fake `PgBoss` stub so the `resolveQueue` contract
 * is verifiable without opening a real Postgres connection).
 */
export interface ResolveQueueDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly warn: (msg: string) => void;
  readonly buildQueue?: (config: PgBoss.ConstructorOptions) => PgBoss;
}

/**
 * Build a pg-boss queue client from `LOOPKNOWLEDGE_PG_URI` env, or `undefined`
 * (with a logged warning) when the env is unset/empty. Mirrors
 * `resolvePool` honesty: NEVER throws on missing env — the caller decides
 * whether absence is fatal (e.g., the worker.ts entrypoint refuses to boot
 * without a queue; the HTTP `createApp` boots with an absent queue and
 * fails-fast on handler enqueue attempts instead).
 */
export function resolveQueue(deps: ResolveQueueDeps): PgBoss | undefined {
  const pgUri = deps.env['LOOPKNOWLEDGE_PG_URI'];
  if (pgUri === undefined || pgUri === '') {
    deps.warn(
      '[looprag-api] LOOPKNOWLEDGE_PG_URI not set — queue is undefined (async ingest endpoints will fail-fast on enqueue).',
    );
    return undefined;
  }
  const builder = deps.buildQueue ?? ((config) => new PgBoss(config));
  return builder({
    connectionString: pgUri,
    application_name: 'looprag-api',
  });
}
