/**
 * #195: cross-validation of graded nDCG against the official definition.
 *
 * ── Why the ground truth is arithmetic, and not our implementation ──────────────────
 * A test that compares `ndcgAtK` with a value I computed by running `ndcgAtK` proves
 * nothing: it is our expectation validating our implementation, the circle that
 * cross-validation exists to break.
 *
 * Here the expected values are **derived from the formula**, written as a literal
 * arithmetic expression in the test itself. The reader checks the math without running code:
 *
 *     DCG@k  = Σ (2^rel_i − 1) / log2(i + 2)     for i = 0..k−1, in RETRIEVED order
 *     IDCG@k = same sum, in IDEAL order (decreasing grades)
 *     nDCG@k = DCG / IDCG
 *
 * This is the definition that `pytrec_eval` implements (the library BEIR uses to
 * publish its numbers), and it is the Järvelin & Kekäläinen standard with exponential gain.
 *
 * ── Why not actually run pytrec_eval ────────────────────────────────────────────────
 * It would bring a Python sidecar into a check that is pure arithmetic, and the
 * environment variance would come with it. The formula has four terms; writing it is more
 * verifiable than installing a package to compute it.
 *
 * ── What this file does NOT cover, said before anyone assumes it ────────────────────
 * It validates the FORMULA. It does not validate that our `k`, our cutoff and our
 * deduplication match those of `pytrec_eval` in every edge case (score ties, for
 * example). A claim of full comparability would require running both
 * implementations over the same `run` file.
 */
import { describe, expect, it } from 'vitest';

import { ndcgAtK } from '../../src/domain/eval/metrics.js';

/** Exponential gain of the official definition. */
const g = (rel: number): number => 2 ** rel - 1;
/** Positional discount: position `i` (0-based) is discounted by `log2(i+2)`. */
const d = (i: number): number => Math.log2(i + 2);

describe('cross-validation of graded nDCG against the official definition (#195)', () => {
  it('test_ideal_ranking_gives_exactly_1', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    // DCG = 3/log2(2) + 1/log2(3);  IDCG identical  ⇒  1
    expect(ndcgAtK(['a', 'b'], gold, 2)).toBeCloseTo(1, 12);
  });

  it('test_reversed_order_matches_the_manual_calculation', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    const dcg = g(1) / d(0) + g(2) / d(1); // retrieved: b, a
    const idcg = g(2) / d(0) + g(1) / d(1); // ideal: a, b
    expect(ndcgAtK(['b', 'a'], gold, 2)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_cutoff_at_k_limits_the_idcg_too', () => {
    // Classic mistake: cut the DCG at k and let the IDCG sum every relevant document. That
    // artificially depresses the nDCG and is a silent divergence from the definition.
    const gold = new Map([
      ['a', 2],
      ['b', 2],
      ['c', 1],
    ]);

    const dcg = g(2) / d(0); // only 'a' fits in k=1
    const idcg = g(2) / d(0); // ideal at k=1 is ONE document of grade 2
    expect(ndcgAtK(['a'], gold, 1)).toBeCloseTo(dcg / idcg, 12);
    expect(ndcgAtK(['a'], gold, 1)).toBeCloseTo(1, 12);
  });

  it('test_three_distinct_grades_in_arbitrary_order', () => {
    const gold = new Map([
      ['x', 3],
      ['y', 2],
      ['z', 1],
    ]);

    const dcg = g(1) / d(0) + g(3) / d(1) + g(2) / d(2); // retrieved: z, x, y
    const idcg = g(3) / d(0) + g(2) / d(1) + g(1) / d(2); // ideal: x, y, z
    expect(ndcgAtK(['z', 'x', 'y'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_non_relevant_between_relevant_pushes_the_discount', () => {
    const gold = new Map([
      ['a', 2],
      ['b', 1],
    ]);

    // 'ruido' is not in the gold: it adds no gain, but takes position 1 and pushes 'b' to 2.
    const dcg = g(2) / d(0) + g(1) / d(2);
    const idcg = g(2) / d(0) + g(1) / d(1);
    expect(ndcgAtK(['a', 'ruido', 'b'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
  });

  it('test_binary_is_the_special_case_with_all_grades_1', () => {
    // With rel=1 the gain is 2^1−1 = 1, and the graded formula becomes the binary one. This
    // equivalence is what lets a single implementation serve both uses.
    const gold = new Map([
      ['a', 1],
      ['b', 1],
    ]);

    const dcg = 1 / d(0) + 1 / d(2);
    const idcg = 1 / d(0) + 1 / d(1);
    expect(ndcgAtK(['a', 'ruido', 'b'], gold, 3)).toBeCloseTo(dcg / idcg, 12);
    expect(ndcgAtK(['a', 'ruido', 'b'], ['a', 'b'], 3)).toBeCloseTo(dcg / idcg, 12);
  });
});
