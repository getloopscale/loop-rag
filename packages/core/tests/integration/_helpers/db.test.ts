import { afterAll, beforeAll, expect, it } from 'vitest';

import { closePool, ensureHnswIndex, getPool } from './db.js';
import { describeIntegration } from './env.js';

describeIntegration('ensureHnswIndex (R1.4.x.2 T3.1 / F-8)', () => {
  beforeAll(async () => {
    const pool = await getPool();
    // Force the helper's preconditions: drop the HNSW index so the first
    // ensureHnswIndex() call has to create it (RED state for the F-8 case
    // where drizzle-kit produced a schema without HNSW).
    await pool.query('DROP INDEX IF EXISTS passage_vectors_nearest');
  });

  afterAll(async () => {
    // Restore the index so subsequent suites observe the normal schema.
    const pool = await getPool();
    await pool.query(
      'CREATE INDEX IF NOT EXISTS passage_vectors_nearest ON passage_vectors USING hnsw (vector halfvec_cosine_ops) WHERE in_index',
    );
    await closePool();
  });

  it('ensureHnswIndex_creates_missing_index', async () => {
    const pool = await getPool();
    // Sanity: index is absent at this point.
    const before = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE indexname='passage_vectors_nearest'",
    );
    expect(before.rows).toHaveLength(0);

    await ensureHnswIndex(pool);

    const after = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE indexname='passage_vectors_nearest'",
    );
    expect(after.rows).toHaveLength(1);
  });

  it('ensureHnswIndex_is_idempotent', async () => {
    const pool = await getPool();
    // Index already exists from the prior test. A second call MUST NOT
    // throw and MUST NOT duplicate the index (CREATE INDEX IF NOT EXISTS).
    await ensureHnswIndex(pool);
    await ensureHnswIndex(pool);

    const rows = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE indexname='passage_vectors_nearest'",
    );
    expect(rows.rows).toHaveLength(1);
  });
});
