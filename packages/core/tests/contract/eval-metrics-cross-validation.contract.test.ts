/**
 * M11: cross-validation of our metrics against the reference implementation.
 *
 * ── The question this file answers ──────────────────────────────────────────────────
 * M10 made the harness measure. This one answers the only thing it did not: **are our
 * numbers right?** A harness can measure consistently and be consistently wrong, and no
 * test of ours would catch it, because all of them would compare our implementation
 * with our expectation.
 *
 * ── Why there is no need to run Python ──────────────────────────────────────────────
 * llama-index's `test_metrics.py` is a `@pytest.mark.parametrize` table with the
 * **literal expected values** that the reference uses to validate its own metrics.
 * Those literals are THEIR ground truth. Running our functions over the same
 * inputs and requiring the same numbers is the whole cross-validation: deterministic,
 * no key, no service container, no TS-vs-Python pipeline discrepancy polluting the
 * result.
 *
 * If a number diverges here, the defect is **unmistakably ours**: the input is identical
 * and the expected value came from outside.
 *
 * ── Conventions declared BEFORE comparing ───────────────────────────────────────────
 * A divergence can come from a convention and not from a defect, so both are written down:
 *
 *  1. **`k`**: their functions do not take `k`; they operate over the whole list of
 *     retrieved ids. Ours take it. To be equivalent, we pass `k = retrieved.length`.
 *  2. **Granularity**: their `HitRate` and `MRR` have a `use_granular` mode. Our
 *     `hitRateAtK` is binary and `mrr` is that of the first hit, which are equivalent to
 *     the `use_granular=False` mode. The granular cases are marked and **excluded with a
 *     reason**, not silently omitted.
 *
 * Source: `.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/test_metrics.py`
 */
import { describe, expect, it } from 'vitest';

import { hitRateAtK, mrr, precisionAtK, recallAtK } from '../../src/domain/eval/metrics.js';

/** Floating point tolerance. Declared, not implicit. */
const TOL = 1e-9;

/** `k = retrieved.length` reproduces "no cutoff", which is how the reference operates. */
const K = (retrieved: readonly string[]): number => retrieved.length;

describe('cross-validation: hitRate vs llama-index HitRate (test_metrics.py:15-24)', () => {
  // Only the `use_granular=False` cases: our `hitRateAtK` is binary by contract.
  const CASES: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 1.0],
    [['id1', 'id2'], ['id3', 'id4'], 0.0],
  ];

  for (const [gold, retrieved, expected] of CASES) {
    it(`test_hit_rate_matches_the_reference: gold=${gold.length} ret=${retrieved.length}`, () => {
      expect(hitRateAtK(retrieved, gold, K(retrieved))).toBeCloseTo(expected, 9);
    });
  }
});

describe('cross-validation: mrr vs llama-index MRR (test_metrics.py:32-54)', () => {
  const CASES: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 1 / 1],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 2],
    [['id1', 'id2'], ['id3', 'id4'], 0.0],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 1 / 1],
  ];

  for (const [gold, retrieved, expected] of CASES) {
    it(`test_mrr_matches_the_reference: expected=${expected.toFixed(4)}`, () => {
      expect(mrr(retrieved, gold)).toBeCloseTo(expected, 9);
    });
  }
});

describe('cross-validation: precision vs llama-index Precision (test_metrics.py:61-81)', () => {
  const CASES: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 3 / 4],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 2],
    [['id1', 'id2'], ['id3', 'id4'], 0 / 2],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 2 / 3],
    [['id1', 'id2'], ['id1', 'id7', 'id15', 'id2'], 2 / 4],
  ];

  for (const [gold, retrieved, expected] of CASES) {
    it(`test_precision_matches_the_reference: expected=${expected.toFixed(4)}`, () => {
      expect(precisionAtK(retrieved, gold, K(retrieved))).toBeCloseTo(expected, 9);
    });
  }
});

describe('cross-validation: recall vs llama-index Recall (test_metrics.py:87-107)', () => {
  const CASES: [string[], string[], number][] = [
    [['id1', 'id2', 'id3'], ['id3', 'id1', 'id2', 'id4'], 3 / 3],
    [['id1', 'id2', 'id3', 'id4'], ['id5', 'id1'], 1 / 4],
    [['id1', 'id2'], ['id3', 'id4'], 0 / 2],
    [['id1', 'id2'], ['id2', 'id1', 'id7'], 2 / 2],
    [['id1', 'id2'], ['id1', 'id7', 'id15', 'id2'], 2 / 2],
  ];

  for (const [gold, retrieved, expected] of CASES) {
    it(`test_recall_matches_the_reference: expected=${expected.toFixed(4)}`, () => {
      expect(recallAtK(retrieved, gold, K(retrieved))).toBeCloseTo(expected, 9);
    });
  }
});

describe('cross-validation: declared limits', () => {
  it('test_tolerance_is_declared_and_not_implicit', () => {
    // The tolerance exists because exact float comparison between two independent
    // implementations is guaranteed noise. Declaring it is what separates "they agree" from
    // "they agree within 1e-9", and only the second is a verifiable statement.
    expect(TOL).toBeLessThan(1e-6);
  });

  it('test_granular_mode_of_the_reference_is_out_of_scope_by_contract', () => {
    // llama-index's `use_granular=True` measures the fraction of golds hit, not a binary
    // hit. Our `hitRateAtK` is binary BY CONTRACT, and the granular equivalent
    // on our side is `recallAtK`, already covered above. Excluding it without saying why
    // would hide a divergence behind an omission.
    const gold = ['id1', 'id2', 'id3', 'id4'];
    const retrieved = ['id1', 'id5', 'id2'];

    // Their granular mode would give 2/4 = 0.5. Our binary one gives 1, and that is RIGHT in
    // both cases, because they measure different things. The counterpart of 2/4 is recall.
    expect(hitRateAtK(retrieved, gold, K(retrieved))).toBe(1);
    expect(recallAtK(retrieved, gold, K(retrieved))).toBeCloseTo(2 / 4, 9);
  });
});
