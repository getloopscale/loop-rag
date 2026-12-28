// Made up vectors: points around 2,000 centers, as texts on the same subjects are.
import type pg from '/app/packages/api/node_modules/pg/lib/index.js';

/** 2,000 centers, and 4,000 smaller parts to move away from them. */
export async function createPoints(pool: pg.Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE load_parts AS
    SELECT g AS id, (SELECT array_agg(((random() - 0.5) * CASE WHEN g <= 2000 THEN 1 ELSE 0.4 END + 0 * d)::real) FROM generate_series(1, 1536) d)::halfvec(1536) AS v
      FROM generate_series(1, 6000) g`);
  await pool.query('ALTER TABLE load_parts ADD PRIMARY KEY (id)');
}

/** A center moved by two parts, so that the vectors have near neighbours and no two are equal. */
export const point = (seed: string): string => `(
  SELECT c.v + a.v + b.v FROM load_parts c, load_parts a, load_parts b
   WHERE c.id = 1 + abs(hashint8(${seed} * 3)::bigint) % 2000
     AND a.id = 2001 + abs(hashint8(${seed} * 3 + 1)::bigint) % 4000
     AND b.id = 2001 + abs(hashint8(${seed} * 3 + 2)::bigint) % 4000)`;
