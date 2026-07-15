/**
 * ROADMAP-v8 M6 T2.1 + T2.2 — the posture driver + the handler-boundary routing-mechanics test.
 *
 * Deterministic — NO OpenAI/Postgres. The driver's pure core (`runV8M6`) takes an INJECTED M2 curve +
 * v7-M7 recall + the M8 confirm flag (mirrors the runV8M2/runV8M5 seams). The boundary test proves the
 * RELAX wiring WITHOUT touching production src (STAY = no default diff, ADR-M6-3): it reuses
 * `computePostureGate` + `routerPolicy` in a router-shaped harness.
 */
import { describe, expect, it } from 'vitest';

import { computePostureGate } from '../../../src/domain/eval/index.js';
import { routerPolicy } from '../../../src/domain/query-classifier/index.js';
import { renderM6Audit, runV8M6 } from '../../../eval/run-v8-m6-posture.js';

// The M2 committed curve shape (per-size advantages + crossover threshold), positive at every size.
const M2_CURVE = {
  points: [
    { size: 4, advantageMean: 0.2407, advantageStd: 0.2045 },
    { size: 8, advantageMean: 0.2593, advantageStd: 0.0944 },
    { size: 16, advantageMean: 0.4074, advantageStd: 0.0944 },
  ],
  crossoverThreshold: null, // "global already ahead" — M2
  note: 'global already ahead (advantage positive across the whole tested range)',
} as const;

// v7-M7 gold recall_at_k on global_sensemaking (the CONTRADICTING signal: vector beat router-global).
const V7M7_RECALL = { routerGs: 0.3667, vectorGs: 0.7167 } as const;

describe('v8-m6 posture driver (injected M2 curve + v7-M7 recall)', () => {
  it('test_v8_m6_stays_with_unconfirmed_answer_quality', () => {
    // Arrange — positive-advantage curve, but M8 has NOT confirmed answer-quality.
    const result = runV8M6({ curve: M2_CURVE, recall: V7M7_RECALL, answerQualityConfirmed: false });
    // Assert — STAY (Rule 3/4: never RELAX on the proxy alone).
    expect(result.verdict).toBe('STAY');
    expect(result.gate.autoSelectGlobal).toBe(false);
  });

  it('test_v8_m6_audit_renders_per_size_table_and_reconciliation', () => {
    const result = runV8M6({ curve: M2_CURVE, recall: V7M7_RECALL, answerQualityConfirmed: false });
    const audit = renderM6Audit(result, '2026-07-15');
    // per-size advantage rows
    expect(audit).toContain('| 16 |');
    expect(audit).toContain('0.407');
    // the contradicting v7-M7 gold recall line
    expect(audit).toContain('0.3667');
    expect(audit).toContain('0.7167');
    // the STAY verdict + the honest coverage-not-quality reconciliation
    expect(audit).toContain('STAY');
    expect(audit).toMatch(/coverage/i);
    expect(audit).toContain('Reproduce:');
    // review F1 (HIGH): the N≤16 generalization caveat MUST be present (not-true-scale honesty, ADR 0006 Disconfirming #3)
    expect(audit).toMatch(/NOT true scale/i);
    expect(audit).toContain('4/8/16 docs');
    // review double-print fix: the verdict token must not appear twice adjacent ("STAY — STAY —")
    expect(audit).not.toMatch(/STAY\s+—\s+STAY\s+—/u);
  });

  it('test_v8_m6_audit_names_reopen_trigger_m8', () => {
    const result = runV8M6({ curve: M2_CURVE, recall: V7M7_RECALL, answerQualityConfirmed: false });
    const audit = renderM6Audit(result, '2026-07-15');
    expect(audit).toMatch(/M8/);
    expect(audit).toMatch(/answer.quality/i);
  });
});

// ---------------------------------------------------------------------------
// T2.2 — handler-boundary routing-mechanics test. Proves the RELAX wiring without production diff.
// ---------------------------------------------------------------------------

type QueryClass = Parameters<typeof routerPolicy>[0];
type Strategy = 'global' | 'vector' | 'hybrid' | 'graph';

/**
 * Router-shaped harness: consult the posture gate for global_sensemaking; STAY routes to vector
 * (opt-in NOT auto-selected), RELAX routes to global. Non-global classes are UNCHANGED (regression
 * guard). The decision is metered via an injected observer. Reuses `computePostureGate` (no reimpl).
 */
function routeWithPostureGate(
  cls: QueryClass,
  collectionSize: number,
  advantage: number,
  threshold: number | null,
  answerQualityConfirmed: boolean,
  meter: (gate: ReturnType<typeof computePostureGate>) => void,
): Strategy {
  const gate = computePostureGate({ collectionSize, globalAdvantage: advantage, threshold, answerQualityConfirmed });
  meter(gate);
  if (cls === 'global_sensemaking') return gate.autoSelectGlobal ? 'global' : 'vector';
  return routerPolicy(cls) as Strategy;
}

describe('v8-m6 handler-boundary routing mechanics (no production diff)', () => {
  it('test_v8_m6_boundary_confirmed_ge_threshold_routes_global', () => {
    // Arrange — confirmed answer-quality, collection ≥ finite T=8.
    const meter: ReturnType<typeof computePostureGate>[] = [];
    const strategy = routeWithPostureGate('global_sensemaking', 16, 0.4, 8, true, (g) => meter.push(g));
    // Assert — RELAX mechanics: auto-selects global; metered once.
    expect(strategy).toBe('global');
    expect(meter).toHaveLength(1);
    expect(meter[0]?.autoSelectGlobal).toBe(true);
  });

  it('test_v8_m6_boundary_small_collection_does_not_route_global', () => {
    // Arrange — confirmed, but collection < finite T=16 → fail-closed on size.
    const strategy = routeWithPostureGate('global_sensemaking', 4, 0.4, 16, true, () => {});
    expect(strategy).toBe('vector');
  });

  it('test_v8_m6_boundary_unconfirmed_never_routes_global', () => {
    // Arrange — ≥T collection, positive advantage, but M8 unconfirmed → STAY (production-identical).
    const strategy = routeWithPostureGate('global_sensemaking', 16, 0.4, 8, false, () => {});
    expect(strategy).toBe('vector');
  });

  it('test_v8_m6_boundary_non_global_class_unchanged_regression_guard', () => {
    // Regression guard — local_fact / multi_hop routing is UNAFFECTED by the posture gate.
    expect(routeWithPostureGate('local_fact', 16, 0.4, 8, true, () => {})).toBe(routerPolicy('local_fact'));
    expect(routeWithPostureGate('multi_hop', 16, 0.4, 8, true, () => {})).toBe(routerPolicy('multi_hop'));
  });

  it('test_v8_m6_decision_is_metered', () => {
    // The injected meter observer is invoked exactly once per routing decision, with the gate result.
    let calls = 0;
    let lastGate: ReturnType<typeof computePostureGate> | null = null;
    routeWithPostureGate('global_sensemaking', 16, 0.4, 8, true, (g) => {
      calls += 1;
      lastGate = g;
    });
    expect(calls).toBe(1);
    expect(lastGate).not.toBeNull();
    expect(lastGate!.verdict).toBe('RELAX');
  });
});
