import { Pool } from 'pg';
import type { PoolClient } from 'pg';

import { requireDbUrl } from './env.js';

let _pool: Pool | undefined;
let _verified = false;

/**
 * Lazy-init shared pg.Pool for integration tests in looprag-api.
 * First call verifies pgvector extension is present (fail-fast on a
 * non-pgvector container). Mirror of packages/rag/_helpers/db.ts.
 */
export async function getPool(): Promise<Pool> {
  if (_pool === undefined) {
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
          'OR run `pnpm --filter looprag-api run migrate`, which does it automatically.',
      );
    }
    // Mirror migration 0002_add_text_search (FTS tsvector + GIN) which
    // `db:push` does NOT run (raw-SQL generated column). The keyword + hybrid
    // retrievers REQUIRE `chunks.text_search`; idempotent so re-runs are safe.
    await _pool.query(
      "ALTER TABLE chunks ADD COLUMN IF NOT EXISTS text_search tsvector " +
        "GENERATED ALWAYS AS (to_tsvector('english', text)) STORED",
    );
    await _pool.query(
      'CREATE INDEX IF NOT EXISTS chunks_text_search_idx ON chunks USING GIN (text_search)',
    );
    _verified = true;
  }
    // The lane lock is taken HERE, at the only door every integration test goes
    // through, and not in `truncateAll`. Measured reason (#105/#146): three files
    // run a raw `TRUNCATE` without going through `truncateAll`, one of them on `workspaces`,
    // and that was exactly the one that kept breaking `collections` in the other lane
    // after the lock covered only `truncateAll`. A guard that depends on each
    // author remembering to call it is not a guard: the same half-guard failure
    // closed in #131.
    await acquireLaneLock(_pool);
  return _pool;
}

/**
 * TRUNCATE collections for isolation between tests. Minimal slice: only
 * `collections` exists in the API package's scope; documents/chunks/etc
 * land when R4.1.3+ slices arrive.
 *
 * CASCADE handles downstream FKs to collections (documents.collection_id
 * is ON DELETE CASCADE) so we are safe even if a test happened to insert
 * a document referencing the collection.
 */
/**
 * Advisory lock that serialises a whole integration LANE against the others (#105,
 * #146). `fileParallelism: false` serialises files within a lane; nothing serialises
 * `core` against `api`, which share this database. Measured on 2026-07-28, with both
 * lanes forced to run at once: 30 failures in core, 21 in api, 7 of them SQLSTATE 23503:
 * a TRUNCATE from one lane landing in the middle of the other's seed.
 *
 * CI passes today because `pnpm -r` orders by dependency and api depends on core. That is
 * ACCIDENTAL protection: it goes away the day that dependency changes. The exclusion belongs to
 * the contended resource (the database), not to the test runner.
 *
 * Two-integer form (not the bigint) because `pg_locks` exposes `classid`/`objid`
 * directly that way, and the contract test must be able to ASSERT that the lock exists.
 */
export const LANE_LOCK_CLASS = 7203;
export const LANE_LOCK_OBJ = 1990;

let _lockClient: PoolClient | undefined;

/**
 * Takes the lock once per process and holds it until `closePool()`. Idempotent.
 *
 * Blocks while the other lane runs, which is the whole point. That is why `hookTimeout` in the
 * integration configs allows for the wait: a hook waiting for exclusive access to the database
 * is working, not stuck.
 *
 * Advisory locks are per session: if this process dies, the server releases it on its own.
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
  // The connection goes back to the pool ALIVE, so the session survives and the lock with it: the
  // explicit unlock is mandatory, not zeal. `release(true)` would destroy it as a safety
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
 * `members-pg.integration.test.ts` truncates `workspaces` to test the members logic and
 * re-seeds only ITS OWN workspaces. The 'default' row was left destroyed, and
 * since `collections.workspace_id` falls on it by DEFAULT, every `INSERT INTO collections`
 * without an explicit workspace started violating the FK. Measured: running the api lane BEFORE the
 * core one breaks `schema-introspection` even with NO concurrency at all. It was not a race; it was
 * damage that outlives the lock.
 *
 * Called from `truncateAll` instead of fixed inside `members-pg` on purpose: a
 * local fix depends on every future author remembering to restore what they truncated. Here the
 * baseline comes back on its own at the next `beforeEach`, wherever the damage came from.
 *
 * Idempotent through `ON CONFLICT DO NOTHING`: negligible cost, and the price of not depending
 * on discipline.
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
 * Postgres error codes for TRANSIENT lock contention. A `TRUNCATE ... CASCADE`
 * takes an ACCESS EXCLUSIVE lock; if an in-flight insert (e.g. a not-yet-drained
 * async worker) still holds a lock on `collections`/`documents`, the truncate can
 * deadlock or lose a serialization race. These are safe to retry (issue #105 —
 * belt-and-suspenders on top of `fileParallelism: false`, which already serializes
 * the file-level truncate/FK race).
 */
const TRANSIENT_PG_CODES = new Set(['40P01', '55P03', '40001']);

export async function truncateAll(): Promise<void> {
  const pool = await getPool();
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
      await restoreMigrationBaseline(pool);
      return;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (attempt === maxAttempts || code === undefined || !TRANSIENT_PG_CODES.has(code)) {
        throw err;
      }
      // Let the in-flight statement settle, then retry (bounded exponential backoff).
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

export async function closePool(): Promise<void> {
  await releaseLaneLock();
  if (_pool !== undefined) {
    await _pool.end();
    _pool = undefined;
    _verified = false;
  }
}

/**
 * Idempotently (re)seed the `default` workspace + its owner user + membership —
 * mirrors migrations 0003/0004 (which `db:push` does NOT run). REQUIRED before
 * any HTTP integration test: the auth test-helper resolves the Principal to the
 * `default` workspace, and `members-pg.integration.test.ts` truncates the
 * `workspaces` table, so the row must be re-established per test (order-
 * independent) or downstream inserts fail the workspace_id FK.
 */
export async function seedDefaultWorkspace(): Promise<void> {
  const pool = await getPool();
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
 * Helper for tests: { Before each test, truncate; after suite, close. }
 * Mirror of packages/rag pattern.
 */
export function setupCleanDb(hooks: {
  beforeEach: (fn: () => Promise<void>) => void;
  afterAll: (fn: () => Promise<void>) => void;
}): void {
  hooks.beforeEach(async () => {
    await truncateAll();
    // Re-establish the default workspace another suite (members-pg) may have
    // truncated, so the auth helper's default-workspace Principal has a valid
    // workspace_id FK target.
    await seedDefaultWorkspace();
  });
  hooks.afterAll(async () => {
    await closePool();
  });
}
