import { describe, expect, it } from 'vitest';

import { hitRateAtK, mean, meanFaithfulness, mrr, ndcgAtK, precisionAtK, recallAtK } from './metrics.js';

describe('recallAtK (M2)', () => {
  it('test_recall_at_k_basic', () => {
    expect(recallAtK(['a', 'b', 'c'], ['c', 'z'], 3)).toBe(0.5);
  });
  it('test_recall_at_k_empty_gold_is_zero', () => {
    expect(recallAtK(['a', 'b'], [], 3)).toBe(0);
  });
  it('test_recall_at_k_respects_k', () => {
    expect(recallAtK(['a', 'b', 'c'], ['c'], 2)).toBe(0); // c beyond top-2
  });
  it('test_recall_at_k_dedupes_and_k_floor', () => {
    expect(recallAtK(['a', 'a', 'b'], ['a', 'b'], 2)).toBe(0.5); // top-2 {a}, b not in top-2
    expect(recallAtK(['a'], ['a'], 0)).toBe(0); // k=0 → empty top-k
  });
});

describe('mrr (M2)', () => {
  it('test_mrr_first_relevant_rank', () => {
    expect(mrr(['a', 'b', 'c'], ['c'])).toBeCloseTo(1 / 3);
  });
  it('test_mrr_no_gold_retrieved_is_zero', () => {
    expect(mrr(['a', 'b'], ['z'])).toBe(0);
  });
  it('first hit wins', () => {
    expect(mrr(['x', 'a', 'a'], ['a'])).toBe(0.5);
  });
});

describe('precisionAtK (eval-harness-live-wiring)', () => {
  it('test_precision_at_k_counts_gold_in_topk', () => {
    expect(precisionAtK(['a', 'b', 'c'], ['a', 'c'], 3)).toBe(2 / 3);
  });
  it('test_precision_at_k_empty_gold_is_zero', () => {
    expect(precisionAtK(['a', 'b'], [], 3)).toBe(0);
  });
  it('test_precision_at_k_empty_retrieved_is_zero', () => {
    expect(precisionAtK([], ['a'], 3)).toBe(0);
    expect(Number.isNaN(precisionAtK([], ['a'], 3))).toBe(false);
  });
  it('test_precision_at_k_respects_k_cutoff', () => {
    // top-2 = [a,b]; only a is gold → 1/2
    expect(precisionAtK(['a', 'b', 'c'], ['a', 'c'], 2)).toBe(0.5);
  });
  it('test_precision_at_k_dedupes_retrieved', () => {
    // Set semantics (match recallAtK + llama-index): unique top {a,b}, 1 gold hit → 1/2.
    expect(precisionAtK(['a', 'a', 'b'], ['a'], 3)).toBe(0.5);
  });
});

describe('hitRateAtK (eval-harness-live-wiring)', () => {
  it('test_hit_rate_at_k_is_binary', () => {
    expect(hitRateAtK(['x', 'a'], ['a'], 2)).toBe(1);
    expect(hitRateAtK(['x', 'y'], ['a'], 2)).toBe(0);
  });
  it('test_hit_rate_at_k_respects_k_cutoff', () => {
    // gold only at rank 4, k=3 → miss
    expect(hitRateAtK(['w', 'x', 'y', 'a'], ['a'], 3)).toBe(0);
  });
  it('test_hit_rate_at_k_empty_gold_is_zero', () => {
    expect(hitRateAtK(['a'], [], 3)).toBe(0);
  });
});

describe('ndcgAtK (eval-harness-live-wiring)', () => {
  it('test_ndcg_at_k_perfect_ranking_is_one', () => {
    expect(ndcgAtK(['a'], ['a'], 5)).toBe(1);
  });
  it('test_ndcg_at_k_discounts_lower_ranks', () => {
    // gold at rank 2 (index 1): DCG = 1/log2(3); IDCG (1 gold) = 1/log2(2) = 1
    expect(ndcgAtK(['x', 'a'], ['a'], 5)).toBeCloseTo(1 / Math.log2(3));
  });
  it('test_ndcg_at_k_empty_gold_is_zero', () => {
    expect(ndcgAtK(['a'], [], 5)).toBe(0);
    expect(Number.isNaN(ndcgAtK(['a'], [], 5))).toBe(false);
  });
  it('test_ndcg_at_k_dedupes_retrieved_never_exceeds_one', () => {
    // gold={a}, retrieved=[a,a]: binary relevance counts 'a' ONCE → NDCG = 1, never > 1.
    expect(ndcgAtK(['a', 'a'], ['a'], 5)).toBe(1);
    expect(ndcgAtK(['a', 'a'], ['a'], 5)).toBeLessThanOrEqual(1);
  });
  it('test_ndcg_at_k_gold_larger_than_k', () => {
    // gold={a,b,c}, k=2, retrieved top-2=[a,b] both gold.
    // DCG = 1/log2(2) + 1/log2(3); IDCG = same (ideal top-2 also 2 gold) → 1.0
    expect(ndcgAtK(['a', 'b', 'c'], ['a', 'b', 'c'], 2)).toBe(1);
    expect(ndcgAtK(['a', 'b', 'c'], ['a', 'b', 'c'], 2)).toBeLessThanOrEqual(1);
  });
});

describe('mean / meanFaithfulness (M2)', () => {
  it('test_mean_faithfulness', () => {
    expect(meanFaithfulness([true, true, false, false])).toBe(0.5);
    expect(meanFaithfulness([])).toBe(0);
  });
  it('mean of empty is 0 not NaN (EC-1)', () => {
    expect(mean([])).toBe(0);
    expect(Number.isNaN(mean([]))).toBe(false);
    expect(mean([0.5, 1])).toBe(0.75);
  });
});
