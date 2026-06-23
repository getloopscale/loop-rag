import { describe, expect, it } from 'vitest';

import { mean, meanFaithfulness, mrr, recallAtK } from './metrics.js';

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
