/**
 * HNSW scale benchmark (ROADMAP-v3 M2). Integration-tier: seeds N synthetic chunks
 * into real pgvector, then measures ANN **recall@k vs an exact-KNN ground truth**
 * (reusing M0 `recallAtK` — Rule 9) + p50/p95 query latency, over parametrized
 * scales, fits a log-linear curve, and projects to target N with an honest caveat.
 *
 * Composition root: the `pg` pool is wired here (infra); the pure fit + M0 metric
 * are injected from the domain (DIP — `rules/architecture.md § 2`). `runScaleBench`
 * is the testable core (pool injected); `main()` is the operator entrypoint.
 */
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import type { Pool, PoolClient } from 'pg';

import { fitLogLinear, percentile, project, recallAtK } from '../src/domain/eval/index.js';

const VECTOR_DIM = 1536;
const TARGET_SCALES = [1_000_000, 5_000_000, 10_000_000];
const RECALL_FLOOR = 0.9;

export interface ScalePoint {
  readonly n: number;
  readonly recall_mean: number;
  readonly recall_std: number;
  readonly p50_ms: number;
  readonly p95_ms: number;
}

export interface ScaleBenchResult {
  readonly k: number;
  readonly points: readonly ScalePoint[];
  readonly recall_fit: { slope: number; intercept: number; r2: number } | null;
  readonly latency_fit: { slope: number; intercept: number; r2: number } | null;
  readonly projection: Readonly<Record<string, { recall: number | null; p95_ms: number | null }>>;
  readonly verdict: 'ON_TRACK' | 'COURSE_CORRECTION_NEEDED' | 'INCONCLUSIVE';
  readonly caveat: string;
}

/** A random unit-ish vector as a pgvector literal `[a,b,...]`. */
function randomVectorLiteral(): string {
  const v = Array.from({ length: VECTOR_DIM }, () => Math.random() * 2 - 1);
  return `[${v.join(',')}]`;
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}
function std(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/** Seed a fresh collection + document + N chunks/embeddings (batched multi-VALUES INSERT). */
async function seedScale(client: PoolClient, n: number): Promise<{ collectionId: string; sampleVectors: string[] }> {
  const collectionId = `sb_col_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const docId = `sb_doc_${collectionId}`;

  // The bench runs on a single connection, so the workspace context is applied ONCE,
  // here, and holds for all its following statements, including the
  // ANN/exact queries that measure recall. Without this, the writes fall into
  // `DEFAULT 'default'` (the shared bucket) and, under a connection subject to the
  // 0027 policy, are refused by `WITH CHECK`.
  //
  // Its own workspace for the same reason the collection has its own id: the bench
  // cannot share space with the integration lanes or with real data.
  const workspaceId = `ws_scale_bench_${collectionId}`;
  await client.query(
    `INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING`,
    [workspaceId],
  );
  await client.query(`SELECT set_config('app.workspace_id', $1, false)`, [workspaceId]);

  await client.query(
    `INSERT INTO collections (id, workspace_id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [collectionId, workspaceId, collectionId, null, false, false, null, null, null, null, null, null],
  );
  await client.query(
    `INSERT INTO documents (id, workspace_id, collection_id, status, current_step, name, external_id, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [docId, workspaceId, collectionId, 'ready', null, 'scale-bench', null, 'raw', null, 0, null, null, JSON.stringify({}), []],
  );
  const sampleVectors: string[] = [];
  const sampleEvery = Math.max(1, Math.floor(n / 20));
  const BATCH = 500;
  for (let start = 0; start < n; start += BATCH) {
    const count = Math.min(BATCH, n - start);

    // chunks batch (FK parent) — 9 columns.
    const chunkRows: string[] = [];
    const chunkParams: unknown[] = [];
    for (let j = 0; j < count; j++) {
      const idx = start + j;
      const b = j * 10;
      chunkRows.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10})`);
      chunkParams.push(`sb_chk_${collectionId}_${idx}`, workspaceId, docId, collectionId, idx, `chunk ${idx}`, JSON.stringify({}), null, null, null);
    }
    await client.query(
      `INSERT INTO chunks (id, workspace_id, document_id, collection_id, index, text, metadata, token_count, page_number, section_title) VALUES ${chunkRows.join(',')}`,
      chunkParams,
    );

    // embeddings batch — 6 columns, vector cast to ::vector.
    const embRows: string[] = [];
    const embParams: unknown[] = [];
    for (let j = 0; j < count; j++) {
      const idx = start + j;
      const vec = randomVectorLiteral();
      if (idx % sampleEvery === 0 && sampleVectors.length < 20) sampleVectors.push(vec);
      const b = j * 6;
      embRows.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6}::vector)`);
      embParams.push(`sb_emb_${collectionId}_${idx}`, `sb_chk_${collectionId}_${idx}`, 'stub', 'sb', VECTOR_DIM, vec);
    }
    await client.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ${embRows.join(',')}`,
      embParams,
    );
  }
  await client.query('UPDATE passage_vectors SET in_index = true WHERE collection_id = $1', [collectionId]);
  return { collectionId, sampleVectors: sampleVectors.length > 0 ? sampleVectors : [randomVectorLiteral()] };
}

/** Through the index, with the settings of the service. */
async function annIds(client: PoolClient, collectionId: string, qvec: string, k: number): Promise<{ ids: string[]; ms: number }> {
  await client.query('BEGIN');
  // With few rows PostgreSQL would rather sort them all, and the index would not be measured.
  await client.query('SET LOCAL enable_sort = off; SET LOCAL enable_seqscan = off');
  await client.query("SET LOCAL hnsw.ef_search = 200; SET LOCAL hnsw.iterative_scan = 'strict_order'");
  const t0 = performance.now();
  const r = await client.query(
    `SELECT chunk_id FROM passage_vectors WHERE in_index AND collection_id = $1 ORDER BY vector <=> $2::halfvec(${VECTOR_DIM}) LIMIT $3`,
    [collectionId, qvec, k],
  );
  const ms = performance.now() - t0;
  await client.query('COMMIT');
  return { ids: r.rows.map((row: { chunk_id: string }) => row.chunk_id), ms };
}

/** `OFFSET 0` computes every distance first, so no index can answer this one. */
async function exactIds(client: PoolClient, collectionId: string, qvec: string, k: number): Promise<string[]> {
  const r = await client.query(
    `SELECT chunk_id FROM (
       SELECT chunk_id, vector <=> $2::halfvec(${VECTOR_DIM}) AS distance FROM passage_vectors WHERE collection_id = $1 OFFSET 0
     ) every_passage ORDER BY distance LIMIT $3`,
    [collectionId, qvec, k],
  );
  return r.rows.map((row: { chunk_id: string }) => row.chunk_id);
}

/** Run the benchmark over the given scales; returns the measured curve + projection + verdict. */
export async function runScaleBench(
  pool: Pool,
  opts: { scales: readonly number[]; k?: number; queries?: number; repeats?: number },
): Promise<ScaleBenchResult> {
  const k = opts.k ?? 10;
  const queries = opts.queries ?? 20;
  const repeats = opts.repeats ?? 3;
  const points: ScalePoint[] = [];

  for (const n of opts.scales) {
    const client = await pool.connect();
    try {
      const { collectionId, sampleVectors } = await seedScale(client, n);
      const recalls: number[] = [];
      const latencies: number[] = [];
      for (let r = 0; r < repeats; r++) {
        for (let q = 0; q < queries; q++) {
          const qvec = sampleVectors[q % sampleVectors.length]!;
          const { ids: ann, ms } = await annIds(client, collectionId, qvec, k);
          const exact = await exactIds(client, collectionId, qvec, k);
          recalls.push(recallAtK(ann, exact, k));
          latencies.push(ms);
        }
      }
      latencies.sort((a, b) => a - b);
      points.push({
        n,
        recall_mean: mean(recalls),
        recall_std: std(recalls),
        p50_ms: percentile(latencies, 50),
        p95_ms: percentile(latencies, 95),
      });
    } finally {
      client.release();
    }
  }

  const recallFit = fitLogLinear(points.map((p) => ({ n: p.n, value: p.recall_mean })));
  const latencyFit = fitLogLinear(points.map((p) => ({ n: p.n, value: p.p95_ms })));
  // Only project when the fit explains the trend (r² ≥ floor); else INCONCLUSIVE — never
  // report a misleading extrapolation (e.g. a noisy negative-slope latency → negative ms).
  const R2_FLOOR = 0.5;
  const usableRecallFit = recallFit && recallFit.r2 >= R2_FLOOR ? recallFit : null;
  const usableLatencyFit = latencyFit && latencyFit.r2 >= R2_FLOOR ? latencyFit : null;
  const projection: Record<string, { recall: number | null; p95_ms: number | null }> = {};
  for (const t of TARGET_SCALES) {
    projection[String(t)] = {
      recall: usableRecallFit ? project(usableRecallFit, t) : null,
      p95_ms: usableLatencyFit ? project(usableLatencyFit, t) : null,
    };
  }
  const minRecall = points.length > 0 ? Math.min(...points.map((p) => p.recall_mean)) : 0;
  const projected10m = projection[String(10_000_000)]?.recall ?? null;
  let verdict: 'ON_TRACK' | 'COURSE_CORRECTION_NEEDED' | 'INCONCLUSIVE';
  if (minRecall < RECALL_FLOOR) {
    verdict = 'COURSE_CORRECTION_NEEDED'; // recall already below floor at a measured scale
  } else if (projected10m === null || projected10m >= RECALL_FLOOR) {
    // Measured recall holds; projection either confirms or is inconclusive at feasible scale.
    verdict = projected10m === null ? 'INCONCLUSIVE' : 'ON_TRACK';
  } else {
    verdict = 'COURSE_CORRECTION_NEEDED';
  }
  return {
    k,
    points,
    recall_fit: recallFit,
    latency_fit: latencyFit,
    projection,
    verdict,
    caveat:
      'SYNTHETIC corpus (random vectors) at feasible in-session scales. HNSW recall typically SATURATES at 1.0 for small N, so recall DEGRADATION is not observable in-session — it appears only at much larger N; the projection is therefore directional, and a low-r² (< 0.5) fit is reported as INCONCLUSIVE rather than an extrapolated number. A definitive verdict requires the operator to re-run at 1M/5M/10M on prod hardware (SCALE_BENCH_SCALES).',
  };
}

async function main(): Promise<void> {
  const pgUri = process.env['LOOPRAG_PG_URI'];
  if (!pgUri) throw new Error('LOOPRAG_PG_URI is not set — start pgvector and export the connection string.');
  const { Pool } = await import('pg');
  const { writeFileSync } = await import('node:fs');
  const pool = new Pool({ connectionString: pgUri });
  try {
    const scales = (process.env['SCALE_BENCH_SCALES'] ?? '1000,2000,5000').split(',').map((s) => parseInt(s, 10));
    const result = await runScaleBench(pool, { scales });
    const out = fileURLToPath(new URL('./baselines/scale-curve.json', import.meta.url));
    writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
