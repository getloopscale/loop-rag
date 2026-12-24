import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { requireDbUrl } from './env.js';

let _pool: Pool | undefined;
let _verified = false;

/**
 * Lazy-init shared pg.Pool for integration tests. First call verifies
 * pgvector extension is present (EC-14 — fail-fast).
 */
export async function getPool(): Promise<Pool> {
  if (!_pool) {
    _pool = new Pool({ connectionString: requireDbUrl() });
  }
  if (!_verified) {
    const result = await _pool.query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname='vector'",
    );
    if (result.rows.length === 0) {
      throw new Error(
        'pgvector extension not installed in $LOOPRAG_PG_URI database. ' +
          'Run: psql $LOOPRAG_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector" ' +
          'OR run pnpm --filter looprag-api run migrate, which does it automatically.',
      );
    }
    _verified = true;
  }
    // The lane lock is taken HERE, at the only door every integration test goes
    // through, and not in `truncateAll`. Measured reason (#105/#146): three files
    // run a raw `TRUNCATE` without going through `truncateAll`, one of them on `workspaces`,
    // and it was exactly that one that kept breaking the other lane's `collections`
    // after the lock only covered `truncateAll`. A guard that depends on each
    // author remembering to call it is not a guard. It is the same half-guard failure
    // closed in #131.
    await acquireLaneLock(_pool);
  return _pool;
}

/**
 * Advisory lock that serialises a whole integration LANE against the others (#105,
 * #146). `fileParallelism: false` serialises files inside a lane; nothing serialises
 * `core` against `api`, which share this database. Measured on 2026-07-28, with both
 * lanes forced to run simultaneously: 30 failures in core, 21 in api, 7 of them SQLSTATE
 * 23503, a TRUNCATE from one lane landing in the middle of the other's seed.
 *
 * CI passes today because `pnpm -r` orders by dependency and api depends on core. That is
 * ACCIDENTAL protection: it vanishes the day that dependency changes. The exclusion belongs
 * to the contended resource (the database) and not to the test runner.
 *
 * Two-integer form (not the bigint) because `pg_locks` exposes `classid`/`objid`
 * directly that way, and the contract test needs to be able to ASSERT that the lock exists.
 */
export const LANE_LOCK_CLASS = 7203;
export const LANE_LOCK_OBJ = 1990;

let _lockClient: PoolClient | undefined;

/**
 * Takes the lock once per process and holds it until `closePool()`. Idempotent.
 *
 * Blocks while the other lane runs, which is the whole point. That is why `hookTimeout` in the
 * integration configs accommodates the wait: a hook waiting for exclusive access to the
 * database is working, not hung.
 *
 * Advisory locks are session-scoped: if this process dies, the server releases it on its own.
 */
async function acquireLaneLock(pool: Pool): Promise<void> {
  if (_lockClient !== undefined) return;
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1, $2)', [LANE_LOCK_CLASS, LANE_LOCK_OBJ]);
  } catch (err) {
    client.release();
    throw err;
  }
  _lockClient = client;
}

async function releaseLaneLock(): Promise<void> {
  const client = _lockClient;
  if (client === undefined) return;
  _lockClient = undefined;
  // The connection goes back to the pool ALIVE, so the session survives and the lock with it:
  // the explicit unlock is mandatory, not zeal. `release(true)` would destroy it as a safety
  // net, but destroying a connection on every file wastes the pool.
  try {
    await client.query('SELECT pg_advisory_unlock($1, $2)', [LANE_LOCK_CLASS, LANE_LOCK_OBJ]);
  } finally {
    client.release();
  }
}

/**
 * Restores the rows that the MIGRATIONS establish as a schema invariant, and that
 * `TRUNCATE` deletes along with the test data (#105/#146, second defect).
 *
 *   0003_workspace_isolation.sql  workspaces('default')  +  collections.workspace_id
 *                                 DEFAULT 'default' NOT NULL
 *   0004_workspace_members.sql    users('default-owner') +  workspace_users(default,…)
 *
 * `members-pg.integration.test.ts` truncates `workspaces` to test the membership logic and
 * re-seeds only ITS OWN workspaces. The 'default' row was left destroyed, and since
 * `collections.workspace_id` falls into it by DEFAULT, every `INSERT INTO collections`
 * without an explicit workspace started violating the FK. Measured: running the api lane
 * BEFORE the core one breaks `schema-introspection` even with NO concurrency at all. It was
 * not a race; it was damage that outlives the lock.
 *
 * Called from `truncateAll` instead of fixed inside `members-pg` on purpose: a local fix
 * depends on every future author remembering to restore what they truncated. Here the
 * baseline comes back on its own at the next `beforeEach`, wherever the damage came from.
 *
 * Idempotent through `ON CONFLICT DO NOTHING`: negligible cost, and the price of not
 * depending on discipline.
 */
export async function restoreMigrationBaseline(pool: Pool): Promise<void> {
  await pool.query(
    "INSERT INTO workspaces (id, name) VALUES ('default', 'Default Workspace') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO users (id, email, name) VALUES ('default-owner', 'owner@default.local', 'Default Owner') ON CONFLICT (id) DO NOTHING",
  );
  await pool.query(
    "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ('default', 'default-owner', 'owner') ON CONFLICT DO NOTHING",
  );
}

/**
 * Truncate all tables for isolation between tests. Cascade order matters.
 */
export async function truncateAll(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'TRUNCATE TABLE graph_extraction_cache, graph_community_reports, graph_community_members, graph_communities, graph_edges, graph_entities, webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE',
  );
  await restoreMigrationBaseline(pool);
}

/**
 * F-8 absorbed (R1.4.x.2 T3.1 / ADR D4): ensure the HNSW index
 * `embeddings_vector_hnsw` exists on `embeddings.vector`. Idempotent
 * (CREATE INDEX IF NOT EXISTS).
 *
 * Required because drizzle-kit does NOT natively emit pgvector index
 * DDL. The migration SQL at
 * `src/vectorstore/migrations/0000_striped_bloodstorm.sql:92-93`
 * carries the manual statement, but a fresh test environment that
 * applies the schema via `npm run db:push` may produce a schema WITHOUT
 * the HNSW index. Tests that depend on planner HNSW selection (the F-9
 * EXPLAIN-under-SET-LOCAL scenario) MUST call this before seeding.
 *
 * Localized to test infra per ADR D4 — does NOT modify the migration
 * SQL nor the `npm run db:push` flow.
 */
export async function ensureHnswIndex(pool: Pool): Promise<void> {
  await pool.query(
    'CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON embeddings USING hnsw (vector vector_cosine_ops)',
  );
}

export async function closePool(): Promise<void> {
  await releaseLaneLock();
  if (_pool) {
    await _pool.end();
    _pool = undefined;
    _verified = false;
  }
}

/**
 * Helper for tests: { Before each test, truncate; after suite, close. }
 */
export function setupCleanDb(
  hooks: {
    beforeEach: (fn: () => Promise<void>) => void;
    afterAll: (fn: () => Promise<void>) => void;
  },
): void {
  hooks.beforeEach(async () => {
    await truncateAll();
  });
  hooks.afterAll(async () => {
    await closePool();
  });
}
