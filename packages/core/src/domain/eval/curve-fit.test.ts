import { describe, expect, it } from 'vitest';

import { fitLogLinear, percentile, type Point, project } from './curve-fit.js';

describe('fitLogLinear (M2)', () => {
  it('test_fit_log_linear_recovers_known_slope', () => {
    // value = 2·ln(n) + 3 at n = e^1, e^2, e^3, e^4 → slope 2, intercept 3.
    const points: Point[] = [1, 2, 3, 4].map((k) => ({ n: Math.exp(k), value: 2 * k + 3 }));
    const fit = fitLogLinear(points)!;
    expect(fit.slope).toBeCloseTo(2, 6);
    expect(fit.intercept).toBeCloseTo(3, 6);
    expect(fit.r2).toBeCloseTo(1, 6);
  });

  it('test_project_at_target_n', () => {
    const points: Point[] = [1, 2, 3].map((k) => ({ n: Math.exp(k), value: 2 * k + 3 }));
    const fit = fitLogLinear(points)!;
    // project to n = e^5 → 2·5 + 3 = 13.
    expect(project(fit, Math.exp(5))).toBeCloseTo(13, 6);
  });

  it('test_fit_empty_or_single_point_is_null', () => {
    expect(fitLogLinear([])).toBeNull();
    expect(fitLogLinear([{ n: 10, value: 1 }])).toBeNull(); // < 2 points → no fabricated line
  });
});

describe('percentile (M2)', () => {
  it('test_percentile_p50_p95', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(sorted, 50)).toBe(5); // lower-median (nearest-rank)
    expect(percentile(sorted, 100)).toBe(10);
    expect(percentile(sorted, 0)).toBe(1);
  });
  it('test_percentile_clamps_and_empty', () => {
    expect(percentile([], 50)).toBe(0); // empty → 0, no throw
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([1, 2, 3], 150)).toBe(3); // p>100 clamps to max
  });
});
