/**
 * ROADMAP-v8 M0 T3.1 — integration test proving the corpus-scale measurement
 * orchestrator emits a well-formed per-stratum report end-to-end on a TINY
 * fixture (2–3 factoid + 2–3 global cases). Deterministic by injected fakes (no
 * real OpenAI/Postgres in this test — the REAL run is the separate `eval:v8-scale`
 * command); this asserts the report SHAPE + wiring: per_stratum keys for all 3
 * strata + cost + counts, with global measured by hit-rate and factoid by recall.
 */
import { describe, expect, it } from 'vitest';

import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { runV8ScaleEval } from '../../../eval/run-v8-scale-eval.js';
import type { V8Retrieved } from '../../../eval/run-v8-scale-eval.js';

const factoidDataset: EvalDataset & { matchOn?: 'id' | 'document_id' } = {
  k: 5,
  matchOn: 'document_id',
  cases: [
    { id: 'lf-1', stratum: 'local_fact', question: 'lf-q1', gold_chunk_ids: ['doc-1'] },
    { id: 'lf-2', stratum: 'local_fact', question: 'lf-q2', gold_chunk_ids: ['doc-2'] },
    { id: 'mh-1', stratum: 'multi_hop', question: 'mh-q1', gold_chunk_ids: ['doc-3'] },
  ],
};

const globalDataset: EvalDataset = {
  k: 5,
  cases: [
    { id: 'gq-1', stratum: 'global_sensemaking', question: 'gs-q1', gold_chunk_ids: [] },
    { id: 'gq-2', stratum: 'global_sensemaking', question: 'gs-q2', gold_chunk_ids: [] },
  ],
};

/** Deterministic fixture retrieve: factoid returns the gold doc; global tags a community only for 'global'. */
const goldByQ: Record<string, string> = { 'lf-q1': 'doc-1', 'lf-q2': 'doc-2', 'mh-q1': 'doc-3' };
const fixtureRetrieve = (question: string, strategy: 'global' | 'vector'): Promise<readonly V8Retrieved[]> => {
  const gold = goldByQ[question];
  if (gold !== undefined) return Promise.resolve([{ chunk_id: gold }]);
  return Promise.resolve(
    strategy === 'global' ? [{ chunk_id: 'c', metadata: { community_id: 'com-1' } }] : [{ chunk_id: 'c' }],
  );
};

describe('v8-scale-eval integration (tiny fixture)', () => {
  it('v8_scale_eval_emits_per_stratum_report', async () => {
    // Arrange — inject an ingest that reports non-zero counts + cost (runtime-metric proof).
    const ingest = (): Promise<{
      counts: { docs: number; chunks: number; communities: number };
      cost: { tokens_in: number; tokens_out: number; usd: number };
    }> =>
      Promise.resolve({
        counts: { docs: 6, chunks: 6, communities: 2 },
        cost: { tokens_in: 1000, tokens_out: 500, usd: 0.01 },
      });

    // Act
    const report = await runV8ScaleEval({ retrieve: fixtureRetrieve, factoidDataset, globalDataset, ingest });

    // Assert — all 3 strata present.
    expect(Object.keys(report.per_stratum).sort()).toEqual(['global_sensemaking', 'local_fact', 'multi_hop']);

    // Factoid strata measured by recall (not hit-rate).
    expect(report.per_stratum.local_fact.recall_global).toBeGreaterThan(0);
    expect(report.per_stratum.local_fact.recall_vector).toBeGreaterThan(0);
    expect(report.per_stratum.multi_hop.recall_global).toBeGreaterThan(0);
    expect(report.per_stratum.local_fact.global_hit_rate).toBeUndefined();

    // Global stratum measured by hit-rate (not recall).
    expect(report.per_stratum.global_sensemaking.global_hit_rate).toBe(1);
    expect(report.per_stratum.global_sensemaking.vector_hit_rate).toBe(0);
    expect(report.per_stratum.global_sensemaking.recall_global).toBeUndefined();

    // Cost + counts present and non-zero (runtime-metric proof).
    expect(report.counts).toEqual({ docs: 6, chunks: 6, communities: 2 });
    expect(report.cost.tokens_in).toBe(1000);
    expect(report.cost.tokens_out).toBe(500);
    expect(report.cost.usd).toBe(0.01);
    expect(report.cost.elapsed_ms).toBeGreaterThanOrEqual(0);
  });
});
