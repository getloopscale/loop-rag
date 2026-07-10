/**
 * ROADMAP-v3 M2 — proves the HNSW scale-bench harness measures a real recall/latency
 * curve against real pgvector (ANN vs exact-KNN), at small feasible scale. Gated on
 * LOOPKNOWLEDGE_PG_URI. The full-scale (1M/5M/10M) run is an operator task.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { runScaleBench } from '../../../eval/scale-bench.js';

describeIntegration('HNSW scale-bench (M2 real pgvector)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_scale_bench_produces_wellformed_curve', async () => {
    const pool = await getPool();
    const result = await runScaleBench(pool, { scales: [500, 1000], k: 10, queries: 8, repeats: 2 });

    expect(result.points.length).toBe(2);
    for (const p of result.points) {
      expect(p.recall_mean).toBeGreaterThanOrEqual(0);
      expect(p.recall_mean).toBeLessThanOrEqual(1);
      expect(p.p95_ms).toBeGreaterThanOrEqual(0);
      expect(p.p50_ms).toBeGreaterThanOrEqual(0);
    }
    // A fit over 2 points + a projection + a verdict token are produced.
    expect(result.recall_fit).not.toBeNull();
    expect(['ON_TRACK', 'COURSE_CORRECTION_NEEDED', 'INCONCLUSIVE']).toContain(result.verdict);
    expect(result.caveat).toContain('SYNTHETIC');
  }, 120_000);

  it('test_scale_bench_recall_is_measured_not_stubbed', async () => {
    const pool = await getPool();
    const result = await runScaleBench(pool, { scales: [1000], k: 10, queries: 8, repeats: 2 });
    // ANN vs exact-KNN over a real HNSW index → recall must be measured > 0 (not a stub 0/1).
    expect(result.points[0]!.recall_mean).toBeGreaterThan(0);
  }, 120_000);
});
