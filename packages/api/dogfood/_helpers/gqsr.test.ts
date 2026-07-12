import { describe, expect, it } from 'vitest';

import { computeGqsr, costPer1kChunks } from './gqsr.js';

describe('computeGqsr', () => {
  it('compute_gqsr_is_accepted_over_global_queries', () => {
    expect(computeGqsr(2, 1)).toEqual({ gqsr: 0.5, gqsr_global_queries: 2, gqsr_accepted: 1 });
    expect(computeGqsr(4, 4).gqsr).toBe(1);
  });

  it('compute_gqsr_zero_global_queries_is_zero', () => {
    expect(computeGqsr(0, 0)).toEqual({ gqsr: 0, gqsr_global_queries: 0, gqsr_accepted: 0 });
  });

  it('clamps_accepted_to_the_global_query_count', () => {
    // accepted can never exceed global_queries (defensive)
    expect(computeGqsr(2, 5).gqsr_accepted).toBe(2);
    expect(computeGqsr(2, -1).gqsr_accepted).toBe(0);
  });

  it('honest_no_go_reads_zero', () => {
    // M2 NO-GO: 1 global query, 0 accepted (fell back to vector) → GQSR 0
    expect(computeGqsr(1, 0).gqsr).toBe(0);
  });
});

describe('costPer1kChunks', () => {
  it('computes_cost_per_1k_chunks', () => {
    expect(costPer1kChunks(0.05, 500)).toBeCloseTo(0.1, 6); // 0.05 / (500/1000)
  });

  it('guards_zero_chunks_with_null', () => {
    expect(costPer1kChunks(1.23, 0)).toBeNull();
    expect(costPer1kChunks(1.23, -3)).toBeNull();
  });
});
