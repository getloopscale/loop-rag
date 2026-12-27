// The vector search of one customer among many (#217), through the code of the service:
//   1. it finds at least 95% of what an exact search finds, for a small customer and for a large one;
//   2. it answers in 300 ms (p95), without the call to the model.
import { performance } from 'node:perf_hooks';

import { indexLargeWorkspaces } from '/app/packages/api/src/server/queue/vector-index.ts';
import pg from '/app/packages/api/node_modules/pg/lib/index.js';

import { compareWithExact, QUESTIONS, TOP } from './compare-with-exact.mts';
import { createPoints, point } from './points.mts';

/** Below 1 only to try the script out. */
const SCALE = Number(process.env.SEARCH_SCALE);
const OTHERS = 200_000 * SCALE;
const CUSTOMERS = [
  { id: 'medium', passages: 12_000 * SCALE },
  { id: 'large', passages: 100_000 * SCALE },
];

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string): void => {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${detail}`);
  if (!ok) failures.push(name);
};

await createPoints(pool);

async function store(workspace: string, passages: number, offset: number): Promise<void> {
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [workspace]);
  await pool.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $1, $1)', [workspace]);
  await pool.query(
    `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash)
     SELECT 'doc_' || lpad(($2::bigint + g)::text, 24, '0'), $1, $1, 'ready', g::text, 'raw', $1 || g
       FROM generate_series(0, $3::int / 20) g`,
    [workspace, offset, passages],
  );
  await pool.query(
    `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
     SELECT 'chk_' || lpad(($2::bigint + g)::text, 24, '0'), 'doc_' || lpad(($2::bigint + g / 20)::text, 24, '0'), $1, $1, g, 'passage ' || g
       FROM generate_series(0, $3::int - 1) g`,
    [workspace, offset, passages],
  );
  await pool.query(
    `INSERT INTO passage_vectors (workspace_id, collection_id, document_id, chunk_id, provider, model, vector)
     SELECT $1, $1, 'doc_' || lpad(($2::bigint + g / 20)::text, 24, '0'), 'chk_' || lpad(($2::bigint + g)::text, 24, '0'), 'load', 'load',
            ${point('($2::bigint + g)')}
       FROM generate_series(0, $3::int - 1) g`,
    [workspace, offset, passages],
  );
}

let offset = 0;
for (const { id, passages } of [...CUSTOMERS, ...Array.from({ length: 200 }, (_, i) => ({ id: `other_${i}`, passages: OTHERS / 200 }))]) {
  await store(id, passages, offset);
  offset += passages + 1000;
}
const startedAt = performance.now();
const indexed = await indexLargeWorkspaces(pool);
console.log(`${indexed} passages in the vector index, in ${Math.round((performance.now() - startedAt) / 1000)} s`);
await pool.query('VACUUM ANALYZE passage_vectors');
await pool.query('ANALYZE chunks');
await pool.query('ANALYZE documents');

for (const { id, passages } of CUSTOMERS) {
  const { recall, asked, p50, p95 } = await compareWithExact(pool, { workspace: id, collection: id, provider: 'load', model: 'load' });
  const of = `${id} customer, ${passages} passages, ${((100 * passages) / (offset - 1000 * (CUSTOMERS.length + 200))).toFixed(1)}% of the base`;
  check(`${of}: finds what the exact search finds`, asked === QUESTIONS * TOP && recall >= 0.95, `${(100 * recall).toFixed(1)}% of ${asked}`);
  check(`${of}: answers in 300 ms`, p95 <= 300, `p50 ${p50.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms`);
}
await pool.end();
if (failures.length > 0) {
  console.log(`${failures.length} of the checks failed`);
  process.exit(1);
}
console.log('The search holds: every check passed');
