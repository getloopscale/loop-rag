import { describe, expect, it } from 'vitest';

import { computeGateVerdict, GLOBAL_CONFIG, GRAPH_BOUNDED_CONFIG, HYBRID_RERANK_CONFIG } from './gate-verdict.js';
import type { EvalReport } from './types.js';

/** Build a synthetic ConfigReport carrying the by_stratum recall values the verdict reads. */
function cfg(gs: number, lf: number, mh: number) {
  const stratum = (recall: number) => ({
    recall_at_k: recall,
    mrr: recall,
    precision_at_k: recall,
    hit_rate_at_k: recall,
    ndcg_at_k: recall,
    count: 2,
    errored: 0,
  });
  return {
    name: 'x',
    recall_at_k: gs,
    mrr: gs,
    precision_at_k: gs,
    hit_rate_at_k: gs,
    ndcg_at_k: gs,
    faithfulness: 0,
    count: 6,
    errored: 0,
    by_stratum: { global_sensemaking: stratum(gs), local_fact: stratum(lf), multi_hop: stratum(mh) },
  };
}

function report(g: ReturnType<typeof cfg>, hr: ReturnType<typeof cfg>, gb: ReturnType<typeof cfg>): EvalReport {
  return { k: 3, configs: { [GLOBAL_CONFIG]: g, [HYBRID_RERANK_CONFIG]: hr, [GRAPH_BOUNDED_CONFIG]: gb } } as unknown as EvalReport;
}

describe('computeGateVerdict', () => {
  it('GO_when_global_strictly_beats_the_best_comparison_and_no_local_regression', () => {
    // global retrieves the corpus-level gold (gs=1.0); chunk/entity retrieval structurally misses (gs=0)
    const v = computeGateVerdict(report(cfg(1.0, 1.0, 0.5), cfg(0.0, 1.0, 0.5), cfg(0.0, 0.5, 1.0)), '2026-07-12');
    expect(v.verdict).toBe('GO');
    expect(v.globalStratumRecall).toBe(1.0);
    expect(v.bestComparisonRecall).toBe(0.0);
    expect(v.report).toContain('VERDICT: GO');
  });

  it('NO_GO_when_a_comparison_matches_global_on_the_global_stratum', () => {
    const v = computeGateVerdict(report(cfg(0.5, 1.0, 0.5), cfg(0.5, 1.0, 0.5), cfg(0.0, 0.5, 1.0)), '2026-07-12');
    expect(v.verdict).toBe('NO-GO');
    expect(v.report).toContain('VERDICT: NO-GO');
  });

  it('NO_GO_when_global_wins_the_global_stratum_but_regresses_local_fact', () => {
    const v = computeGateVerdict(report(cfg(1.0, 0.2, 0.5), cfg(0.0, 1.0, 0.5), cfg(0.0, 0.5, 1.0)), '2026-07-12');
    expect(v.verdict).toBe('NO-GO');
    expect(v.localFactOk).toBe(false);
  });

  it('throws_when_a_config_is_missing', () => {
    const partial = { k: 3, configs: { [GLOBAL_CONFIG]: cfg(1, 1, 1) } } as unknown as EvalReport;
    expect(() => computeGateVerdict(partial, '2026-07-12')).toThrow(/missing one of the three configs/);
  });
});
