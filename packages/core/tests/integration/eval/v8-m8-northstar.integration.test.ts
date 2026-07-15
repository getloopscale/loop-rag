/**
 * ROADMAP-v8 M8 T2.1 — the north-star driver + audit. Deterministic — NO OpenAI/Postgres (the pure core
 * takes an INJECTED M2 curve + v7-M7 recall, mirroring the runV8M6 seam).
 */
import { describe, expect, it } from 'vitest';

import { renderM8Audit, runV8M8 } from '../../../eval/run-v8-m8-northstar.js';

// The committed M2 curve shape (positive slope, advantage positive at every size, no crossover).
const M2_CURVE = {
  points: [
    { size: 4, advantageMean: 0.2407 },
    { size: 8, advantageMean: 0.2593 },
    { size: 16, advantageMean: 0.4074 },
  ],
  fit: { slope: 0.1202, intercept: 0.0525, r2: 0.8322 },
  crossoverThreshold: null,
} as const;

const V7M7_RECALL = { routerGs: 0.3667, vectorGs: 0.7167 } as const;

describe('v8-m8 north-star driver (injected M2 curve + v7-M7 recall)', () => {
  it('test_v8_m8_verdict_inconclusive_from_committed_evidence', () => {
    // Arrange — the actual v8 evidence: proxy grows (slope>0, positive), gold favors vector, answer-quality
    // not confirmed → INCONCLUSIVE (the honest CONDITIONAL-GO outcome).
    const result = runV8M8({ curve: M2_CURVE, recall: V7M7_RECALL, answerQualityConfirmed: false });
    expect(result.verdict).toBe('NORTH_STAR_INCONCLUSIVE');
    expect(result.result.productionChanged).toBe(false);
  });

  it('test_v8_m8_audit_renders_story_and_regression_status', () => {
    const result = runV8M8({ curve: M2_CURVE, recall: V7M7_RECALL, answerQualityConfirmed: false });
    const audit = renderM8Audit(result, '2026-07-15');
    // the north-star verdict
    expect(audit).toContain('NORTH_STAR_INCONCLUSIVE');
    // the M2 proxy signal (slope / r²)
    expect(audit).toContain('0.1202');
    expect(audit).toMatch(/0\.832/);
    // the v7-M7 contradicting gold recall
    expect(audit).toContain('0.3667');
    expect(audit).toContain('0.7167');
    // the M0–M7 story + production-unchanged
    expect(audit).toMatch(/production/i);
    expect(audit).toMatch(/M0|M4|M6|M7/);
    expect(audit).toContain('Reproduce:');
  });

  it('test_v8_m8_met_when_answer_quality_confirmed', () => {
    // The future GO state — flips to MET only when answer-quality confirms AND gold favors global.
    const metCurve = { ...M2_CURVE };
    const result = runV8M8({ curve: metCurve, recall: { routerGs: 0.72, vectorGs: 0.37 }, answerQualityConfirmed: true });
    expect(result.verdict).toBe('NORTH_STAR_MET');
  });
});
