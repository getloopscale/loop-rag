/**
 * M10 T3.2: tests of the per-case comparison.
 *
 * Pure functions over in-memory objects: no mocks, no I/O. The case that matters most here
 * is `test_case_removed_from_golden_set_does_not_count_as_regression`: without it, improving the
 * dataset would show up as a quality drop, and the gate would become noise.
 */
import { describe, expect, it } from 'vitest';

import {
  comparePerCase,
  formatRegressions,
  type PerCaseReport,
} from './per-case-baseline.js';

const m = (recall: number, mrr = 1, hit = 1) => ({
  recall_at_k: recall,
  mrr,
  hit_rate_at_k: hit,
});

describe('per-case baseline comparison (M10 T3.2)', () => {
  it('test_compare_points_to_which_case_regressed', () => {
    const baseline: PerCaseReport = { 'q-1': m(1), 'q-2': m(1) };
    const current: PerCaseReport = { 'q-1': m(1), 'q-2': m(0) };

    const r = comparePerCase(current, baseline);

    // The point of the module: it is not "regressed", it is "q-2 regressed".
    expect(r.regressions.map((x) => x.caseId)).toContain('q-2');
    expect(r.regressions.every((x) => x.caseId !== 'q-1')).toBe(true);
  });

  it('test_case_removed_from_golden_set_does_not_count_as_regression', () => {
    // Deleting a bad question improves the dataset. Counting it as a drop would teach the
    // team that the gate complains when we improve: the shortest path to turning it off.
    const baseline: PerCaseReport = { 'q-1': m(1), 'q-obsoleta': m(1) };
    const current: PerCaseReport = { 'q-1': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.regressions).toHaveLength(0);
    expect(r.removed).toEqual(['q-obsoleta']);
  });

  it('test_new_case_does_not_count_as_improvement', () => {
    // Symmetric: there was nothing to compare with.
    const baseline: PerCaseReport = { 'q-1': m(1) };
    const current: PerCaseReport = { 'q-1': m(1), 'q-nova': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.improvements).toHaveLength(0);
    expect(r.added).toEqual(['q-nova']);
  });

  it('test_improvement_is_reported_separately_from_regression', () => {
    const baseline: PerCaseReport = { 'q-1': m(0) };
    const current: PerCaseReport = { 'q-1': m(1) };

    const r = comparePerCase(current, baseline);

    expect(r.regressions).toHaveLength(0);
    expect(r.improvements.map((x) => x.caseId)).toEqual(['q-1']);
  });

  it('test_tolerance_absorbs_ranking_tie_noise', () => {
    const baseline: PerCaseReport = { 'q-1': m(1, 1.0) };
    const current: PerCaseReport = { 'q-1': m(1, 0.99) };

    // Without tolerance the difference is a regression; with it, it is absorbed noise.
    expect(comparePerCase(current, baseline).regressions).toHaveLength(1);
    expect(comparePerCase(current, baseline, 0.05).regressions).toHaveLength(0);
  });

  it('test_report_names_the_case_before_the_magnitude', () => {
    const baseline: PerCaseReport = { 'q-7': m(1) };
    const current: PerCaseReport = { 'q-7': m(0.5) };

    const lines = formatRegressions(comparePerCase(current, baseline));

    // Whoever reads a regression report wants to know WHERE to look first.
    expect(lines[0]).toMatch(/^q-7: recall_at_k/u);
  });

  it('test_no_difference_reports_nothing', () => {
    const same: PerCaseReport = { 'q-1': m(1), 'q-2': m(0.5) };

    const r = comparePerCase(same, same);

    expect(r.regressions).toHaveLength(0);
    expect(r.improvements).toHaveLength(0);
    expect(r.removed).toHaveLength(0);
    expect(r.added).toHaveLength(0);
  });
});
