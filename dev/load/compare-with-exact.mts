// What the vector search of the service finds in one workspace, next to an exact search of it.
import { performance } from 'node:perf_hooks';

import { createVectorRetriever } from '/app/packages/core/src/domain/retrievers/vector-retriever.ts';
import type pg from '/app/packages/api/node_modules/pg/lib/index.js';

import { point } from './points.mts';

export const QUESTIONS = 200;
export const TOP = 10;

export async function compareWithExact(
  pool: pg.Pool,
  { workspace, collection, provider, model }: { workspace: string; collection: string; provider: string; model: string },
): Promise<{ recall: number; asked: number; p50: number; p95: number }> {
  // The questions are points too, and none of them is stored.
  const { rows: questions } = await pool.query<{ v: string }>(
    `SELECT ${point('(1000000000::bigint + g)')}::text AS v FROM generate_series(1, ${QUESTIONS}) g`,
  );
  let current: number[] = [];
  const embedder = {
    provider,
    model,
    embed: () => Promise.resolve(current),
    embedBatch: (texts: readonly string[]) => Promise.resolve(texts.map(() => current)),
  };
  const retriever = createVectorRetriever({ pool, embedder });
  const times: number[] = [];
  let found = 0;
  let asked = 0;
  for (const { v } of questions) {
    current = JSON.parse(v) as number[];
    const { rows: exact } = await pool.query<{ chunk_id: string }>(
      `SELECT chunk_id FROM (SELECT chunk_id, vector <=> $2::halfvec(1536) AS distance FROM passage_vectors WHERE workspace_id = $1 OFFSET 0) all_of_them
        ORDER BY distance, chunk_id LIMIT ${TOP}`,
      [workspace, v],
    );
    const since = performance.now();
    const answer = await retriever.retrieve({
      query: 'q', strategy: 'vector', top_k: TOP, rerank: false, recency_bias: false, workspaceId: workspace, collection,
    } as never);
    times.push(performance.now() - since);
    const ids = new Set(answer.map((passage) => passage.id));
    found += exact.filter((row) => ids.has(row.chunk_id)).length;
    asked += exact.length;
  }
  times.sort((a, b) => a - b);
  const percentile = (p: number): number => times[Math.ceil((times.length * p) / 100) - 1]!;
  return { recall: found / asked, asked, p50: percentile(50), p95: percentile(95) };
}
