/**
 * ROADMAP-v8 M1 T2.1 — integration test proving the multi-run hypothesis driver
 * aggregates >=3 injected runs into mean±std per stratum + a GO/NO-GO verdict, and
 * honestly EXCLUDES errored runs (flagging when <3 succeed). Deterministic by an
 * injected fake `runOnce` (EC-1 seam) — NO OpenAI/Postgres in this test (the REAL
 * >=3-run measurement is the separate `eval:v8-m1` command). This asserts the
 * aggregation + verdict WIRING, not the semantic result.
 */
import { describe, expect, it } from 'vitest';

import type { EvalCase, PerStratumMetrics } from '../../../src/domain/eval/index.js';
import type { QueryClass } from '../../../src/domain/query-classifier/index.js';
import { collectClassifications, runV8M1 } from '../../../eval/run-v8-m1-hypothesis.js';

/** A run where router-global crushes vector and factoid does not regress → a GO over the runs. */
function goRun(gR: number): PerStratumMetrics {
  return {
    global_sensemaking: { global_hit_rate_router: gR, vector_hit_rate: 0.1 },
    local_fact: { recall_router: 0.8, recall_vector: 0.8 },
    multi_hop: { recall_router: 0.6, recall_vector: 0.6 },
  };
}

describe('v8-m1-hypothesis integration (injected fakes)', () => {
  it('v8_m1_emits_go_nogo_verdict_over_runs', async () => {
    // Arrange — 3 injected runs with router-global [0.6, 0.8, 0.7] vs vector 0.1.
    const runsValues = [0.6, 0.8, 0.7];
    const runOnce = (i: number): Promise<PerStratumMetrics> => Promise.resolve(goRun(runsValues[i]!));

    // Act — inject the router classifications for the guardrail too.
    const result = await runV8M1({
      runOnce,
      runs: 3,
      classifications: [
        { gold: 'global_sensemaking', predicted: 'global_sensemaking' },
        { gold: 'local_fact', predicted: 'local_fact' },
        { gold: 'multi_hop', predicted: 'graph' as never },
      ],
    });

    // Assert — 3 successful runs, aggregated mean/std per stratum, a GO/NO-GO verdict.
    expect(result.runs).toBe(3);
    expect(result.flag).toBeUndefined();
    expect(result.aggregated['global_sensemaking']?.['global_hit_rate_router']?.mean).toBeCloseTo(0.7, 10);
    expect(result.aggregated['global_sensemaking']?.['global_hit_rate_router']?.std).toBeGreaterThan(0);
    expect(['GO', 'NO-GO']).toContain(result.verdict.verdict);
    expect(result.verdict.verdict).toBe('GO');
    // Classifier guardrail computed when classifications are provided.
    expect(result.classifier?.total).toBe(3);
  });

  it('v8_m1_excludes_errored_runs_from_aggregate', async () => {
    // Arrange — run index 1 throws (ingest failure); only 2 of 3 succeed → flagged insufficient.
    const runOnce = (i: number): Promise<PerStratumMetrics> => {
      if (i === 1) return Promise.reject(new Error('ingest failed'));
      return Promise.resolve(goRun(0.7));
    };

    // Act
    const result = await runV8M1({ runOnce, runs: 3 });

    // Assert — the errored run is excluded; verdict is over the 2 survivors; <3 flagged.
    expect(result.runs).toBe(2);
    expect(result.flag).toBe('insufficient_runs');
    expect(result.aggregated['global_sensemaking']?.['global_hit_rate_router']?.mean).toBeCloseTo(0.7, 10);
    // No classifications passed → no classifier report (honest absence, not fabricated).
    expect(result.classifier).toBeUndefined();
  });
});

describe('collectClassifications (H1 guardrail gold labels)', () => {
  const caseOf = (id: string, question: string, stratum: EvalCase['stratum']): EvalCase => ({
    id,
    question,
    gold_chunk_ids: [],
    ...(stratum === undefined ? {} : { stratum }),
  });

  it('labels each case with its TRUE stratum as gold, once — never hardcoded global_sensemaking', async () => {
    // Arrange — mixed strata; classify echoes a per-question predicted class.
    const cases: EvalCase[] = [
      caseOf('c1', 'a factoid', 'local_fact'),
      caseOf('c2', 'a sensemaking', 'global_sensemaking'),
      caseOf('c3', 'a multihop', 'multi_hop'),
    ];
    const predicted: Record<string, QueryClass> = {
      'a factoid': 'local_fact',
      'a sensemaking': 'multi_hop', // a MISS — but gold must be the case's true stratum, not global
      'a multihop': 'multi_hop',
    };
    const classify = (q: string): Promise<QueryClass> => Promise.resolve(predicted[q]!);

    // Act
    const pairs = await collectClassifications(cases, classify);

    // Assert — one pair per unique case, gold = the case's TRUE stratum (not 'global_sensemaking').
    expect(pairs).toEqual([
      { gold: 'local_fact', predicted: 'local_fact' },
      { gold: 'global_sensemaking', predicted: 'multi_hop' },
      { gold: 'multi_hop', predicted: 'multi_hop' },
    ]);
    // A correct local_fact prediction is scored a HIT — not a miss against a wrong global gold.
    expect(pairs[0]).toEqual({ gold: 'local_fact', predicted: 'local_fact' });
  });

  it('skips cases with no declared stratum (no fabricated gold)', async () => {
    const cases: EvalCase[] = [caseOf('c1', 'q1', 'local_fact'), caseOf('c2', 'q2', undefined)];
    const classify = (): Promise<QueryClass> => Promise.resolve('local_fact');

    const pairs = await collectClassifications(cases, classify);

    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toEqual({ gold: 'local_fact', predicted: 'local_fact' });
  });
});
