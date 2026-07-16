import { Pool } from 'pg';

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
        'pgvector extension not installed in $LOOPKNOWLEDGE_PG_URI database. ' +
          'Run: psql $LOOPKNOWLEDGE_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector" ' +
          'OR re-run `pnpm --filter looprag run db:push` which does it automatically.',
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
  return _pool;
}

/**
 * TRUNCATE collections for isolation between tests. Slice-mínimo: only
 * `collections` exists in the API package's scope; documents/chunks/etc
 * land when R4.1.3+ slices arrive.
 *
 * CASCADE handles downstream FKs to collections (documents.collection_id
 * is ON DELETE CASCADE) so we are safe even if a test happened to insert
 * a document referencing the collection.
 */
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
