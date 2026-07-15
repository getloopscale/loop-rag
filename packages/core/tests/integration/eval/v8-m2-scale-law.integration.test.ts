/**
 * ROADMAP-v8 M2 T2.1 — integration test proving the scale-law sweep driver runs the
 * per-size advantage measurement over an INJECTED `measureAt` seam, collects the
 * (size, advantage) points, fits the curve (`computeScaleCurve`), and emits the
 * crossover threshold T (or an honest none). Deterministic — NO OpenAI/Postgres
 * (the REAL >=3-size sweep is the separate `eval:v8-m2` command). This asserts the
 * sweep + fit + threshold WIRING, not the semantic result. A size whose
 * measurement throws is honestly excluded from the curve.
 */
import { describe, expect, it } from 'vitest';

import { combineAdvantageStd, renderAudit, runV8M2 } from '../../../eval/run-v8-m2-scale-law.js';
import type { AggregatedStrata } from '../../../src/domain/eval/index.js';

describe('v8-m2-scale-law integration (injected fakes)', () => {
  it('v8_m2_emits_crossover_threshold_or_none', async () => {
    // Arrange — an injected measureAt returning rising advantages over sizes 4/8/16.
    const advantageBySize: Record<number, number> = { 4: -0.2, 8: -0.05, 16: 0.25 };
    const measureAt = (size: number): Promise<{ advantageMean: number; advantageStd: number }> =>
      Promise.resolve({ advantageMean: advantageBySize[size]!, advantageStd: 0.02 });

    // Act
    const result = await runV8M2({ measureAt, sizes: [4, 8, 16] });

    // Assert — 3 collected points + a fitted curve with r² + a crossover threshold (or honest null).
    expect(result.points).toHaveLength(3);
    expect(result.points.map((p) => p.size)).toEqual([4, 8, 16]);
    expect(result.curve.fit).not.toBeNull();
    expect(result.curve.rSquared).toBeGreaterThanOrEqual(0);
    expect(result.curve.rSquared).toBeLessThanOrEqual(1);
    // Rising advantage crossing 0 → a positive crossover threshold.
    expect(result.curve.crossoverThreshold).not.toBeNull();
    expect(result.curve.crossoverThreshold!).toBeGreaterThan(0);
  });

  it('v8_m2_excludes_failed_size_from_curve', async () => {
    // Arrange — measureAt throws for size 8 (ingest failure); 4 and 16 succeed.
    const measureAt = (size: number): Promise<{ advantageMean: number; advantageStd: number }> => {
      if (size === 8) return Promise.reject(new Error('ingest failed'));
      return Promise.resolve({ advantageMean: size === 4 ? -0.1 : 0.2, advantageStd: 0.02 });
    };

    // Act
    const result = await runV8M2({ measureAt, sizes: [4, 8, 16] });

    // Assert — the failed size is excluded; the curve fits over the 2 survivors (no fabricated point).
    expect(result.points).toHaveLength(2);
    expect(result.points.map((p) => p.size)).toEqual([4, 16]);
    expect(result.curve.fit).not.toBeNull();
  });

  it('v8_m2_reports_insufficient_sizes_when_fewer_than_two_usable', async () => {
    // Arrange — only size 4 succeeds; 8 and 16 throw → a single usable point cannot fit a trend.
    const measureAt = (size: number): Promise<{ advantageMean: number; advantageStd: number }> => {
      if (size === 4) return Promise.resolve({ advantageMean: -0.1, advantageStd: 0.02 });
      return Promise.reject(new Error('extraction timeout'));
    };

    // Act
    const result = await runV8M2({ measureAt, sizes: [4, 8, 16] });

    // Assert — <2 usable sizes → null fit + honest note, NOT a fabricated crossover T.
    expect(result.points).toHaveLength(1);
    expect(result.curve.fit).toBeNull();
    expect(result.curve.crossoverThreshold).toBeNull();
    expect(result.curve.note.length).toBeGreaterThan(0);
  });
});

describe('renderAudit (pure — the runtime-evidence renderer)', () => {
  it('v8_m2_renderAudit_omits_insufficient_banner_when_two_or_more_sizes', async () => {
    // Arrange — a 3-size sweep (≥2 usable).
    const measureAt = (size: number): Promise<{ advantageMean: number; advantageStd: number }> =>
      Promise.resolve({ advantageMean: size === 4 ? 0.1 : size === 8 ? 0.2 : 0.3, advantageStd: 0.02 });
    const result = await runV8M2({ measureAt, sizes: [4, 8, 16] });

    // Act
    const audit = renderAudit(result, '2026-07-14');

    // Assert — the header + reproduction line render; NO insufficient-sizes banner for ≥2 sizes.
    expect(audit).toContain('# ROADMAP-v8 M2 scale-law');
    expect(audit).toContain('Usable sizes: 3');
    expect(audit).toContain('Reproduce:');
    expect(audit).not.toContain('INSUFFICIENT SIZES');
  });

  it('v8_m2_renderAudit_shows_insufficient_banner_when_fewer_than_two_usable', async () => {
    // Arrange — only 1 size succeeds → the honest "not a rigorous claim" banner (plan Failure-scenarios).
    const measureAt = (size: number): Promise<{ advantageMean: number; advantageStd: number }> =>
      size === 4
        ? Promise.resolve({ advantageMean: 0.1, advantageStd: 0.02 })
        : Promise.reject(new Error('extraction timeout'));
    const result = await runV8M2({ measureAt, sizes: [4, 8, 16] });

    // Act
    const audit = renderAudit(result, '2026-07-14');

    // Assert — the banner fires and is honest about non-rigour.
    expect(audit).toContain('INSUFFICIENT SIZES');
    expect(audit).toContain('NOT a rigorous claim');
    expect(audit).toContain('Usable sizes: 1');
  });
});

describe('combineAdvantageStd (pure error-propagation of the advantage std)', () => {
  const mk = (routerStd: number, vectorStd: number): AggregatedStrata =>
    ({
      global_sensemaking: {
        global_hit_rate_router: { mean: 0, std: routerStd },
        vector_hit_rate: { mean: 0, std: vectorStd },
      },
    }) as unknown as AggregatedStrata;

  it('combines_two_stds_as_sqrt_of_sum_of_squares', () => {
    // Arrange — router std 0.3, vector std 0.4 → sqrt(0.09+0.16)=0.5.
    // Act + Assert
    expect(combineAdvantageStd(mk(0.3, 0.4))).toBeCloseTo(0.5, 12);
  });

  it('returns_zero_when_both_stds_are_zero_single_run', () => {
    // Arrange — a single successful run per path → population std 0 both sides.
    // Act + Assert
    expect(combineAdvantageStd(mk(0, 0))).toBe(0);
  });

  it('defaults_missing_global_stratum_to_zero_not_nan', () => {
    // Arrange — the global_sensemaking stratum is absent (e.g., no successful global run).
    const aggregated = {} as unknown as AggregatedStrata;
    // Act
    const std = combineAdvantageStd(aggregated);
    // Assert — 0, never NaN (no silent NaN propagation into the artifact).
    expect(std).toBe(0);
    expect(Number.isNaN(std)).toBe(false);
  });
});
