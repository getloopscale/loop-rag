import { describe, expect, it } from 'vitest';

import type { AggregatedStrata } from './aggregate-runs.js';
import { computeM1Verdict } from './m1-verdict.js';

/** Build an AggregatedStrata carrying the means (+ std) the verdict reads. */
function agg(input: {
  gR: number;
  gV: number;
  lfR: number;
  lfV: number;
  mhR: number;
  mhV: number;
}): AggregatedStrata {
  const ms = (m: number, s = 0.05) => ({ mean: m, std: s });
  return {
    global_sensemaking: { global_hit_rate_router: ms(input.gR), vector_hit_rate: ms(input.gV) },
    local_fact: { recall_router: ms(input.lfR), recall_vector: ms(input.lfV) },
    multi_hop: { recall_router: ms(input.mhR), recall_vector: ms(input.mhV) },
  };
}

describe('computeM1Verdict', () => {
  it('go_when_router_global_beats_vector_by_margin_no_factoid_regression', () => {
    // Arrange — router-global 0.70 vs vector 0.20 (Δ 0.50 ≥ 0.10) and factoid not regressed.
    const v = computeM1Verdict(agg({ gR: 0.7, gV: 0.2, lfR: 0.8, lfV: 0.8, mhR: 0.6, mhV: 0.6 }));

    // Assert
    expect(v.verdict).toBe('GO');
    expect(v.globalHitRouter).toBe(0.7);
    expect(v.globalHitVector).toBe(0.2);
    expect(v.localFactOk).toBe(true);
    expect(v.multiHopOk).toBe(true);
  });

  it('nogo_when_router_global_below_margin', () => {
    // Arrange — Δ 0.05 < 0.10 default margin.
    const v = computeM1Verdict(agg({ gR: 0.25, gV: 0.2, lfR: 0.8, lfV: 0.8, mhR: 0.6, mhV: 0.6 }));

    // Assert
    expect(v.verdict).toBe('NO-GO');
  });

  it('nogo_when_factoid_regresses', () => {
    // Arrange — global wins big, but local_fact router 0.3 vs vector 0.9 (regressed > 0.05 tolerance).
    const v = computeM1Verdict(agg({ gR: 0.9, gV: 0.1, lfR: 0.3, lfV: 0.9, mhR: 0.6, mhV: 0.6 }));

    // Assert
    expect(v.verdict).toBe('NO-GO');
    expect(v.localFactOk).toBe(false);
  });

  it('body_includes_mean_and_std_per_stratum', () => {
    // Arrange
    const v = computeM1Verdict(agg({ gR: 0.7, gV: 0.2, lfR: 0.8, lfV: 0.8, mhR: 0.6, mhV: 0.6 }));

    // Assert — the audit body renders every stratum + the verdict, with mean±std.
    expect(v.body).toContain('global_sensemaking');
    expect(v.body).toContain('local_fact');
    expect(v.body).toContain('multi_hop');
    expect(v.body).toContain('±');
    expect(v.body).toContain('VERDICT: GO');
  });
});
