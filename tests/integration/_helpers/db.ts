import { Pool } from 'pg';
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
        'pgvector extension not installed in $LOOPKNOWLEDGE_PG_URI database. ' +
          'Run: psql $LOOPKNOWLEDGE_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector" ' +
          'OR re-run npm run db:push which does it automatically.',
      );
    }
    _verified = true;
  }
  return _pool;
}

/**
 * Truncate all tables for isolation between tests. Cascade order matters.
 */
export async function truncateAll(): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE',
  );
}

export async function closePool(): Promise<void> {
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
