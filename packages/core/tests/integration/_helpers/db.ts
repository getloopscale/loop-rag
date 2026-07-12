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
    'TRUNCATE TABLE graph_extraction_cache, graph_community_reports, graph_community_members, graph_communities, graph_edges, graph_entities, webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE',
  );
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
