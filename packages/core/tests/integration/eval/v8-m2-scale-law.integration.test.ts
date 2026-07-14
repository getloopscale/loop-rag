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

import { runV8M2 } from '../../../eval/run-v8-m2-scale-law.js';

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
