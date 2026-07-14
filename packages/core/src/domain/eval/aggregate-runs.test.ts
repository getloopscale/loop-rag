import { describe, expect, it } from 'vitest';

import { aggregatePerStratum } from './aggregate-runs.js';
import type { PerStratumMetrics } from './aggregate-runs.js';

describe('aggregatePerStratum', () => {
  it('aggregate_mean_and_std_over_three_runs', () => {
    // Arrange — 3 runs, one stratum/metric with values [0.4, 0.6, 0.5].
    const runs: readonly PerStratumMetrics[] = [
      { global_sensemaking: { global_hit_rate_router: 0.4 } },
      { global_sensemaking: { global_hit_rate_router: 0.6 } },
      { global_sensemaking: { global_hit_rate_router: 0.5 } },
    ];

    // Act
    const agg = aggregatePerStratum(runs);

    // Assert — population mean 0.5, population std sqrt(mean([0.01,0.01,0])) ≈ 0.08165.
    expect(agg['global_sensemaking']?.['global_hit_rate_router']?.mean).toBeCloseTo(0.5, 10);
    expect(agg['global_sensemaking']?.['global_hit_rate_router']?.std).toBeCloseTo(0.0816496580927726, 10);
  });

  it('single_run_has_zero_std', () => {
    // Arrange — one run only.
    const runs: readonly PerStratumMetrics[] = [{ local_fact: { recall_router: 0.7 } }];

    // Act
    const agg = aggregatePerStratum(runs);

    // Assert
    expect(agg['local_fact']?.['recall_router']?.mean).toBe(0.7);
    expect(agg['local_fact']?.['recall_router']?.std).toBe(0);
  });

  it('missing_metric_in_some_runs_aggregates_over_present', () => {
    // Arrange — the metric is present only in 2 of 3 runs (a NaN slips through if unfiltered).
    const runs: readonly PerStratumMetrics[] = [
      { global_sensemaking: { vector_hit_rate: 0.2 } },
      { global_sensemaking: { vector_hit_rate: Number.NaN } },
      { global_sensemaking: {} },
    ];

    // Act
    const agg = aggregatePerStratum(runs);

    // Assert — aggregated only over the single finite value; no NaN.
    expect(agg['global_sensemaking']?.['vector_hit_rate']?.mean).toBe(0.2);
    expect(agg['global_sensemaking']?.['vector_hit_rate']?.std).toBe(0);
    expect(Number.isNaN(agg['global_sensemaking']?.['vector_hit_rate']?.mean ?? Number.NaN)).toBe(false);
  });
});
