// The vector search of one customer among many (#217), through the code of the service:
//   1. it finds at least 95% of what an exact search finds, for a small customer and for a large one;
//   2. it answers in 300 ms (p95), without the call to the model.
// The vectors are made up: points around a few thousand centers, as texts on the same subjects are.
import { performance } from 'node:perf_hooks';

import { createVectorRetriever } from '/app/packages/core/src/domain/retrievers/vector-retriever.ts';
import { indexLargeWorkspaces } from '/app/packages/api/src/server/queue/vector-index.ts';
import pg from '/app/packages/api/node_modules/pg/lib/index.js';

/** Below 1 only to try the script out. */
const SCALE = Number(process.env.SEARCH_SCALE);
const OTHERS = 200_000 * SCALE;
const CUSTOMERS = [
  { id: 'medium', passages: 12_000 * SCALE },
  { id: 'large', passages: 100_000 * SCALE },
];
const QUESTIONS = 200;
const TOP = 10;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string): void => {
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: ${detail}`);
  if (!ok) failures.push(name);
};
const percentile = (values: number[], p: number): number =>
  [...values].sort((a, b) => a - b)[Math.ceil((values.length * p) / 100) - 1]!;

// 2,000 centers, and 4,000 smaller parts to move away from them.
await pool.query(`
  CREATE TABLE load_parts AS
  SELECT g AS id, (SELECT array_agg(((random() - 0.5) * CASE WHEN g <= 2000 THEN 1 ELSE 0.4 END + 0 * d)::real) FROM generate_series(1, 1536) d)::halfvec(1536) AS v
    FROM generate_series(1, 6000) g`);
await pool.query('ALTER TABLE load_parts ADD PRIMARY KEY (id)');

/** A center moved by two parts, so that the vectors have near neighbours and no two are equal. */
const POINT = (seed: string): string => `(
  SELECT c.v + a.v + b.v FROM load_parts c, load_parts a, load_parts b
   WHERE c.id = 1 + abs(hashint8(${seed} * 3)::bigint) % 2000
     AND a.id = 2001 + abs(hashint8(${seed} * 3 + 1)::bigint) % 4000
     AND b.id = 2001 + abs(hashint8(${seed} * 3 + 2)::bigint) % 4000)`;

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
            ${POINT('($2::bigint + g)')}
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

// The questions are points too, and none of them is stored.
const { rows: questions } = await pool.query<{ v: string }>(
  `SELECT ${POINT('(1000000000::bigint + g)')}::text AS v FROM generate_series(1, ${QUESTIONS}) g`,
);
let current: number[] = [];
const embedder = {
  provider: 'load',
  model: 'load',
  embed: () => Promise.resolve(current),
  embedBatch: (texts: readonly string[]) => Promise.resolve(texts.map(() => current)),
};
const retriever = createVectorRetriever({ pool, embedder });

for (const { id, passages } of CUSTOMERS) {
  const times: number[] = [];
  let found = 0;
  let asked = 0;
  for (const { v } of questions) {
    current = JSON.parse(v) as number[];
    const { rows: exact } = await pool.query<{ chunk_id: string }>(
      `SELECT chunk_id FROM (SELECT chunk_id, vector <=> $2::halfvec(1536) AS distance FROM passage_vectors WHERE workspace_id = $1 OFFSET 0) all_of_them
        ORDER BY distance, chunk_id LIMIT ${TOP}`,
      [id, v],
    );
    const since = performance.now();
    const answer = await retriever.retrieve({
      query: 'q', strategy: 'vector', top_k: TOP, rerank: false, recency_bias: false, workspaceId: id, collection: id,
    } as never);
    times.push(performance.now() - since);
    const ids = new Set(answer.map((passage) => passage.id));
    found += exact.filter((row) => ids.has(row.chunk_id)).length;
    asked += exact.length;
  }
  const recall = found / asked;
  const of = `${id} customer, ${passages} passages, ${((100 * passages) / (offset - 1000 * (CUSTOMERS.length + 200))).toFixed(1)}% of the base`;
  check(`${of}: finds what the exact search finds`, asked === QUESTIONS * TOP && recall >= 0.95, `${(100 * recall).toFixed(1)}% of ${asked}`);
  check(`${of}: answers in 300 ms`, percentile(times, 95) <= 300, `p50 ${percentile(times, 50).toFixed(0)} ms, p95 ${percentile(times, 95).toFixed(0)} ms`);
}
await pool.end();
if (failures.length > 0) {
  console.log(`${failures.length} of the checks failed`);
  process.exit(1);
}
console.log('The search holds: every check passed');
