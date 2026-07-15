/**
 * ROADMAP-v8 M5 T2.1 — RED tests for the pure per-level verdict. CHANGE only when all-levels beats
 * level-0 by the margin; STAY otherwise (v7-M4 discipline). Pure, deterministic — no I/O.
 */
import { describe, expect, it } from 'vitest';

import { computeM5Verdict } from './m5-verdict.js';

describe('computeM5Verdict (per-level community-report policy)', () => {
  it('test_m5_change_when_all_beats_l0_by_margin', () => {
    // Arrange — all-levels 0.6 vs level-0 0.4, delta 0.2 ≥ margin 0.10.
    const res = computeM5Verdict({ mean: 0.4, std: 0.05 }, { mean: 0.6, std: 0.05 }, { margin: 0.1 });

    // Assert
    expect(res.verdict).toBe('CHANGE_TO_ALL_LEVELS');
    expect(res.delta).toBeCloseTo(0.2, 10);
    expect(res.table.toLowerCase()).toContain('coverage');
  });

  it('test_m5_stay_when_below_margin', () => {
    // Arrange — all 0.45 vs l0 0.40, delta 0.05 < 0.10.
    const res = computeM5Verdict({ mean: 0.4, std: 0.05 }, { mean: 0.45, std: 0.05 }, { margin: 0.1 });

    // Assert — a coverage bump below the margin does NOT change production.
    expect(res.verdict).toBe('STAY_LEVEL_0');
    expect(res.delta).toBeCloseTo(0.05, 10);
  });

  it('test_m5_stay_on_regression', () => {
    // Arrange — all 0.3 WORSE than l0 0.6 (negative delta).
    const res = computeM5Verdict({ mean: 0.6, std: 0.05 }, { mean: 0.3, std: 0.05 }, { margin: 0.1 });

    // Assert — never change on a regression.
    expect(res.verdict).toBe('STAY_LEVEL_0');
    expect(res.delta).toBeLessThan(0);
  });

  it('test_m5_default_margin_is_ten_percent', () => {
    // Arrange — no opts → the default 0.10 margin; a delta clearly above it → CHANGE.
    const res = computeM5Verdict({ mean: 0.4, std: 0 }, { mean: 0.65, std: 0 });
    expect(res.margin).toBe(0.1);
    expect(res.verdict).toBe('CHANGE_TO_ALL_LEVELS');
  });

  it('test_m5_change_at_exact_margin_boundary', () => {
    // DEBT-3: the `>=` boundary is the single most error-prone line — delta EXACTLY === margin → CHANGE.
    const res = computeM5Verdict({ mean: 0.4, std: 0 }, { mean: 0.5, std: 0 }, { margin: 0.1 });
    expect(res.delta).toBeCloseTo(0.1, 10);
    expect(res.verdict).toBe('CHANGE_TO_ALL_LEVELS');
  });

  it('test_m5_caveat_flags_retrieval_artifact_on_negative_delta', () => {
    // DEBT-1: on a coverage-SUPERSET metric all-levels CANNOT legitimately score below level-0
    // unless the retrieval path drops results. A negative delta is a retrieval ARTIFACT (finer
    // communities out-rank + resolve less), NOT a report-quality signal — the caveat MUST say so,
    // instead of only warning about the (wrong-direction) over-coverage case.
    const res = computeM5Verdict({ mean: 0.3148, std: 0.0262 }, { mean: 0.037, std: 0.0262 }, { margin: 0.1 });
    expect(res.delta).toBeLessThan(0);
    const t = res.table.toLowerCase();
    expect(t).toContain('artifact');
    expect(t).toContain('not a'); // "NOT a quality signal" — honest direction
  });
});
