/**
 * ROADMAP-v8 M2 T1.1 — RED tests for the pure `computeScaleCurve`: aggregate the
 * per-size (size, advantage) points, fit with `fitLogLinear`, report r², and solve
 * the crossover threshold T (or an honest none). Pure, deterministic — no I/O.
 */
import { describe, expect, it } from 'vitest';

import { computeScaleCurve } from './scale-curve.js';

describe('computeScaleCurve (pure fit + crossover threshold)', () => {
  it('test_fits_three_points_and_reports_r2', () => {
    // Arrange — 3 (size, advantage) points on a rising log-linear trend.
    const points = [
      { size: 4, advantageMean: -0.1, advantageStd: 0.02 },
      { size: 8, advantageMean: 0.0, advantageStd: 0.03 },
      { size: 16, advantageMean: 0.2, advantageStd: 0.04 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — a non-null fit and r² in [0,1] reported.
    expect(curve.fit).not.toBeNull();
    expect(curve.rSquared).toBeGreaterThanOrEqual(0);
    expect(curve.rSquared).toBeLessThanOrEqual(1);
    expect(curve.note).toBeTypeOf('string');
  });

  it('test_solves_crossover_when_advantage_rises_through_zero', () => {
    // Arrange — advantage clearly rises through 0 between size 8 and 16.
    const points = [
      { size: 4, advantageMean: -0.2, advantageStd: 0.01 },
      { size: 8, advantageMean: -0.05, advantageStd: 0.01 },
      { size: 16, advantageMean: 0.25, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — a positive crossover threshold T where advantage = slope·ln(T)+intercept = 0.
    expect(curve.crossoverThreshold).not.toBeNull();
    expect(curve.crossoverThreshold!).toBeGreaterThan(0);
    // Analytic check: T = exp(-intercept/slope) from the returned fit.
    const { slope, intercept } = curve.fit!;
    const expectedT = Math.exp(-intercept / slope);
    expect(curve.crossoverThreshold!).toBeCloseTo(expectedT, 6);
  });

  it('test_no_crossover_when_advantage_already_positive_reports_already_ahead', () => {
    // Arrange — advantage is positive at every tested size (global already ahead).
    const points = [
      { size: 4, advantageMean: 0.15, advantageStd: 0.01 },
      { size: 8, advantageMean: 0.2, advantageStd: 0.01 },
      { size: 16, advantageMean: 0.3, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — no crossover needed; honest "already ahead" note.
    expect(curve.crossoverThreshold).toBeNull();
    expect(curve.note.toLowerCase()).toContain('already ahead');
  });

  it('test_fewer_than_two_points_returns_null_with_note', () => {
    // Arrange — a single point cannot fit a trend.
    const points = [{ size: 4, advantageMean: -0.1, advantageStd: 0.01 }];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — null fit + null threshold + honest note; never NaN.
    expect(curve.fit).toBeNull();
    expect(curve.crossoverThreshold).toBeNull();
    expect(curve.rSquared).toBe(0);
    expect(curve.note.length).toBeGreaterThan(0);
  });

  it('test_no_crossover_when_advantage_flat_or_declining', () => {
    // Arrange — a declining trend (negative slope): advantage never crosses up through 0.
    const points = [
      { size: 4, advantageMean: 0.3, advantageStd: 0.01 },
      { size: 8, advantageMean: -0.1, advantageStd: 0.01 },
      { size: 16, advantageMean: -0.4, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — no rising crossover; null threshold + a 'no crossover' note.
    expect(curve.crossoverThreshold).toBeNull();
    expect(curve.note.toLowerCase()).toContain('no crossover');
  });

  it('test_exactly_flat_trend_slope_zero_reports_no_crossover', () => {
    // Arrange — every size has the IDENTICAL advantage → slope is exactly 0 (the plan's
    // distinct `flat` branch, not merely `declining`). fitLogLinear over equal ys yields slope=0.
    const points = [
      { size: 4, advantageMean: 0.1, advantageStd: 0.01 },
      { size: 8, advantageMean: 0.1, advantageStd: 0.01 },
      { size: 16, advantageMean: 0.1, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — a flat (non-rising) trend that is ALREADY positive: no crossover to solve.
    // The slope<=0 guard fires before the crossover solve; advantage is positive everywhere.
    expect(curve.fit).not.toBeNull();
    expect(curve.fit!.slope).toBeCloseTo(0, 10);
    expect(curve.crossoverThreshold).toBeNull();
  });

  it('test_crossover_literal_value_for_collinear_points', () => {
    // Arrange — 3 points COLLINEAR in ln(size): advantage = 0.2885·ln(size) − 0.6, which is
    // exactly 0 at ln(size)=ln(8) → the analytic crossover is T=8.0 and the fit is perfect (R²=1).
    // A literal T assertion catches a fitLogLinear / crossover-solve regression that a
    // self-recomputed `exp(-intercept/slope)` check cannot (it would move with a broken fit).
    const points = [
      { size: 4, advantageMean: -0.2, advantageStd: 0.01 },
      { size: 8, advantageMean: 0.0, advantageStd: 0.01 },
      { size: 16, advantageMean: 0.2, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — perfect fit (R²=1) and the crossover lands on the hand-computed T=8.0.
    expect(curve.rSquared).toBeCloseTo(1, 10);
    expect(curve.crossoverThreshold).not.toBeNull();
    expect(curve.crossoverThreshold!).toBeCloseTo(8.0, 6);
  });

  it('test_crossover_outside_range_is_flagged_directional', () => {
    // Arrange — a shallow rising trend whose solved crossover sits far above the max tested size.
    const points = [
      { size: 4, advantageMean: -0.5, advantageStd: 0.01 },
      { size: 8, advantageMean: -0.48, advantageStd: 0.01 },
      { size: 16, advantageMean: -0.45, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points);

    // Assert — a threshold is reported (rising slope) but flagged outside the tested range.
    expect(curve.crossoverThreshold).not.toBeNull();
    expect(curve.crossoverThreshold!).toBeGreaterThan(16);
    expect(curve.note.toLowerCase()).toContain('outside tested range');
  });

  it('test_low_r2_marks_threshold_directional', () => {
    // Arrange — a noisy rising trend that crosses 0 but fits poorly (low r²).
    const points = [
      { size: 4, advantageMean: -0.3, advantageStd: 0.01 },
      { size: 8, advantageMean: 0.4, advantageStd: 0.01 },
      { size: 16, advantageMean: 0.05, advantageStd: 0.01 },
    ];

    // Act
    const curve = computeScaleCurve(points, { r2Floor: 0.99 });

    // Assert — the low-r² fit flags the threshold as directional, not definitive.
    expect(curve.rSquared).toBeLessThan(0.99);
    expect(curve.note.toLowerCase()).toContain('directional');
  });
});
