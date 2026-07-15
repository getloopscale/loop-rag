/**
 * ROADMAP-v8 M6 T1.1 — the pure per-collection posture gate.
 *
 * Fail-closed: `autoSelectGlobal = sizeGate ∧ advantage > 0 ∧ answerQualityConfirmed`. Any unmet
 * condition ⇒ STAY. `answerQualityConfirmed` is the M8 precondition (false until M8 runs), so today
 * every collection STAYs (production `strategy:'global'` default unchanged — ADR-M6-1).
 */
import { describe, expect, it } from 'vitest';

import { computePostureGate } from './posture-gate.js';

describe('computePostureGate (fail-closed per-collection size+advantage gate)', () => {
  it('test_posture_gate_stays_when_answer_quality_unconfirmed', () => {
    // Arrange — size ≥ T, advantage > 0, but M8 has NOT confirmed answer-quality.
    const gate = computePostureGate({ collectionSize: 16, globalAdvantage: 0.4, threshold: 8, answerQualityConfirmed: false });
    // Assert — fail-closed on the M8 precondition (ADR-M6-1).
    expect(gate.autoSelectGlobal).toBe(false);
    expect(gate.verdict).toBe('STAY');
  });

  it('test_posture_gate_relaxes_when_all_conditions_met', () => {
    // Arrange — size ≥ T, advantage > 0, and M8 CONFIRMED (the future RELAX-eligible state).
    const gate = computePostureGate({ collectionSize: 16, globalAdvantage: 0.4, threshold: 8, answerQualityConfirmed: true });
    expect(gate.autoSelectGlobal).toBe(true);
    expect(gate.verdict).toBe('RELAX');
  });

  it('test_posture_gate_stays_for_small_collection_below_threshold', () => {
    // Arrange — finite T=16, collection smaller than T → fail-closed on size even when confirmed.
    const gate = computePostureGate({ collectionSize: 4, globalAdvantage: 0.4, threshold: 16, answerQualityConfirmed: true });
    expect(gate.autoSelectGlobal).toBe(false);
    expect(gate.verdict).toBe('STAY');
  });

  it('test_posture_gate_null_threshold_means_global_already_ahead_size_gate_met_for_nonempty', () => {
    // Arrange — M2 crossover T=null ("global already ahead" at every tested size) → size gate met for any size>0.
    const gate = computePostureGate({ collectionSize: 4, globalAdvantage: 0.24, threshold: null, answerQualityConfirmed: true });
    expect(gate.autoSelectGlobal).toBe(true);
    expect(gate.verdict).toBe('RELAX');
  });

  it('test_posture_gate_stays_when_advantage_not_positive', () => {
    // Arrange — advantage ≤ 0 → fail-closed on advantage regardless of confirm.
    const gate = computePostureGate({ collectionSize: 16, globalAdvantage: 0, threshold: 8, answerQualityConfirmed: true });
    expect(gate.autoSelectGlobal).toBe(false);
    expect(gate.verdict).toBe('STAY');
  });

  it('test_posture_gate_stays_for_empty_collection_with_null_threshold', () => {
    // Negative case — an empty collection never relaxes even under a null ("already ahead") threshold.
    const gate = computePostureGate({ collectionSize: 0, globalAdvantage: 0.24, threshold: null, answerQualityConfirmed: true });
    expect(gate.autoSelectGlobal).toBe(false);
    expect(gate.verdict).toBe('STAY');
  });
});
