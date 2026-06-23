import { describe, expect, it } from 'vitest';

import { runFixtures } from '../../../eval/run-fixtures.js';

/**
 * Smoke test for the M2 DEMONSTRATION runner. Asserts the harness DETECTS the
 * rigged recall difference + the report shape — NOT that the real pipeline
 * improves quality (the fixture is rigged by construction; see run-fixtures.ts
 * header + EC-3). This is a harness self-test, not a quality measurement.
 */
describe('eval run-fixtures DEMONSTRATION (M2, EC-3)', () => {
  it('detects_rigged_recall_difference_and_reports_shape', async () => {
    const report = await runFixtures();

    expect(report.k).toBe(3);
    expect(Object.keys(report.configs).sort()).toEqual(['baseline', 'corrective', 'self_check']);

    const { baseline, corrective, self_check } = report.configs;
    // Rigged: baseline misses gold, corrective/self_check retrieve it.
    expect(baseline!.recall_at_k).toBe(0);
    expect(corrective!.recall_at_k).toBe(1);
    expect(self_check!.recall_at_k).toBe(1);
    // The whole point of the harness: it can SEE the difference.
    expect(corrective!.recall_at_k).toBeGreaterThan(baseline!.recall_at_k);

    // faithfulness graded only where an answer fn + grader exist (self_check).
    expect(self_check!.faithfulness).toBe(1);
    expect(baseline!.faithfulness).toBeNull();
    expect(corrective!.faithfulness).toBeNull();

    // EC-1: every mean is a real number, never NaN.
    for (const r of Object.values(report.configs)) {
      expect(Number.isNaN(r.recall_at_k)).toBe(false);
      expect(Number.isNaN(r.mrr)).toBe(false);
    }
  });

  it('deterministic_across_runs (injected clock)', async () => {
    const a = await runFixtures();
    const b = await runFixtures();
    expect(a).toEqual(b);
  });
});
