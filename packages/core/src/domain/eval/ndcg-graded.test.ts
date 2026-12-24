/**
 * #195: nDCG with GRADED relevance.
 *
 * ── The defect ───────────────────────────────────────────────────────────────────────
 * `ndcgAtK` used binary gain: `dcg += 1 / log2(i+2)`, always 1, regardless of the grade.
 * nfcorpus (BEIR) is graded (11,758 judgments of grade 1 and 576 of grade 2) and the official
 * nDCG uses gain `2^rel − 1` with IDCG sorted by decreasing grade.
 *
 * It was not a calibration difference: they were **different definitions**. The resulting number was not
 * comparable with the literature, and the `nDCG@5 = 0.4143` reported for nfcorpus was
 * cited as if it were.
 *
 * ── The property the fix MUST NOT break ──────────────────────────────────────────────
 * With all grades equal to 1, `2^1 − 1 = 1`: the graded gain **degenerates exactly**
 * into the binary one. This is not a convenient coincidence: it is what lets the same function serve
 * both cases without a second code path, and it is why the existing production caller
 * (`evaluator.ts:94`) does not change behavior. The first test below locks
 * this equivalence.
 */
import { describe, expect, it } from 'vitest';

import { ndcgAtK } from './metrics.js';

describe('graded nDCG (#195)', () => {
  it('test_all_grades_1_degenerates_into_binary', () => {
    // The backward compatibility guarantee, stated as a test and not as a comment.
    const retrieved = ['a', 'b', 'c'];
    const goldArray = ['a', 'c'];
    const goldMap = new Map([
      ['a', 1],
      ['c', 1],
    ]);

    expect(ndcgAtK(retrieved, goldMap, 3)).toBeCloseTo(ndcgAtK(retrieved, goldArray, 3), 12);
  });

  it('test_higher_grade_document_is_worth_more_at_top', () => {
    // The whole point of graded relevance: putting the MOST relevant one first must
    // score higher than putting the least relevant one first. With binary gain both
    // would give the same number, which is the defect.
    const gold = new Map([
      ['strong', 2],
      ['weak', 1],
    ]);

    const better = ndcgAtK(['strong', 'weak'], gold, 2);
    const worse = ndcgAtK(['weak', 'strong'], gold, 2);

    expect(better).toBeGreaterThan(worse);
    // And the ideal order is, by definition, 1.
    expect(better).toBeCloseTo(1, 12);
  });

  it('test_gain_follows_2_to_the_rel_minus_1', () => {
    // A single document of grade 2 at the top, with k=1: DCG = (2^2−1)/log2(2) = 3.
    // IDCG the same, so nDCG = 1. The test that matters is the next one, which separates the gains.
    const gold = new Map([['x', 2]]);

    expect(ndcgAtK(['x'], gold, 1)).toBeCloseTo(1, 12);
  });

  it('test_idcg_sorts_by_decreasing_grade', () => {
    // We retrieve only the grade 1 one, in first place. The ideal would be the grade 2 one first.
    //   DCG  = (2^1−1)/log2(2) = 1
    //   IDCG = (2^2−1)/log2(2) + (2^1−1)/log2(3) = 3 + 0.6309 = 3.6309
    //   nDCG = 1 / 3.6309 = 0.2754
    // If IDCG did NOT sort by grade, it would give another number: that is the assertion.
    const gold = new Map([
      ['strong', 2],
      ['weak', 1],
    ]);

    const expected = 1 / (3 + 1 / Math.log2(3));

    expect(ndcgAtK(['weak'], gold, 2)).toBeCloseTo(expected, 12);
  });

  it('test_grade_zero_does_not_count_as_relevant', () => {
    // Negative case: grade 0 is the canonical way of saying "judged and NOT relevant" in IR
    // datasets. Treating it as relevant would inflate every metric.
    const gold = new Map([
      ['a', 0],
      ['b', 1],
    ]);

    expect(ndcgAtK(['a'], gold, 2)).toBe(0);
    expect(ndcgAtK(['b'], gold, 2)).toBeCloseTo(1, 12);
  });

  it('test_empty_gold_returns_zero', () => {
    expect(ndcgAtK(['a'], new Map(), 5)).toBe(0);
  });

  it('test_retrieved_duplicate_counts_once', () => {
    // Preserves the set semantics the binary version already had: without it DCG could
    // exceed IDCG and nDCG go above 1.
    const gold = new Map([['a', 2]]);

    expect(ndcgAtK(['a', 'a', 'a'], gold, 3)).toBeLessThanOrEqual(1);
  });
});
