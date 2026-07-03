import { describe, expect, it } from 'vitest';

import {
  applyRecencyBias,
  clampDecay,
} from '../../../src/domain/retrievers/_internal/recency-bias.js';

/** A fixed clock — all tests inject `NOW` so decay is deterministic. */
const NOW = Date.parse('2026-07-03T00:00:00.000Z');
const HOUR = 3_600_000;

function row(id: string, score: number, ageHours: number) {
  return { id, score, created_at: new Date(NOW - ageHours * HOUR) };
}

describe('applyRecencyBias (M10 T2.2 — additive recency decay, injected clock)', () => {
  it('test_newest_chunk_ranks_first_at_strong_decay', () => {
    // llama-index semantics: HIGH decay ⇒ fast falloff ⇒ strong recency
    // discrimination. Old chunk's term ≈ 0; newest (age 0) term === 1.
    const input = [
      row('old', 0.9, 240), // 10 days old, high similarity → 0.9 + ~0
      row('new', 0.5, 0), // just ingested, lower similarity → 0.5 + 1
    ];
    const out = applyRecencyBias(input, NOW, 1 - 1e-6);
    expect(out[0]!.id).toBe('new');
  });

  it('test_ordering_barely_changes_at_weak_decay', () => {
    // LOW decay ⇒ slow falloff ⇒ every age keeps a ~equal recency term ⇒
    // original similarity order is preserved (a's higher score wins).
    const input = [row('a', 0.9, 240), row('b', 0.5, 0)];
    const out = applyRecencyBias(input, NOW, 1e-6);
    expect(out.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('test_empty_input_returns_empty', () => {
    expect(applyRecencyBias([], NOW, 0.5)).toEqual([]);
  });

  it('test_future_created_at_is_clamped_not_negative', () => {
    // created_at in the future ⇒ hoursSince clamped to 0 ⇒ term = 1 (max), no NaN.
    const input = [{ id: 'future', score: 0.1, created_at: new Date(NOW + 5 * HOUR) }];
    const out = applyRecencyBias(input, NOW, 0.5);
    expect(out[0]!.score).toBeCloseTo(0.1 + 1, 10); // term === (1-0.5)**0 === 1
  });

  it('test_does_not_mutate_created_at_or_input_score', () => {
    const original = row('x', 0.3, 12);
    const snapshotScore = original.score;
    const snapshotTime = original.created_at.getTime();
    applyRecencyBias([original], NOW, 0.5);
    expect(original.score).toBe(snapshotScore);
    expect(original.created_at.getTime()).toBe(snapshotTime);
  });

  it('test_clampDecay_bounds_out_of_range_values', () => {
    expect(clampDecay(1.5)).toBeLessThan(1);
    expect(clampDecay(-0.2)).toBeGreaterThan(0);
    expect(clampDecay(Number.NaN)).toBeLessThan(1);
  });
});
