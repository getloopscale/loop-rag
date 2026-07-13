import { describe, expect, it } from 'vitest';

import { classifierMetrics } from './classifier-metrics.js';

type C = 'a' | 'b' | 'c';
const CLASSES: readonly C[] = ['a', 'b', 'c'];

describe('classifierMetrics (ROADMAP-v7 M1)', () => {
  it('test_classifier_metrics_computes_per_class_precision_recall_f1', () => {
    // 3 gold 'a' — 2 predicted 'a' (TP), 1 predicted 'b' (a-miss / b false-positive).
    // 1 gold 'b' — predicted 'b' (TP). So b: TP=1, FP=1 (the a→b), FN=0.
    const pairs = [
      { gold: 'a' as C, predicted: 'a' as C },
      { gold: 'a' as C, predicted: 'a' as C },
      { gold: 'a' as C, predicted: 'b' as C },
      { gold: 'b' as C, predicted: 'b' as C },
    ];
    const r = classifierMetrics(pairs, CLASSES);
    // a: TP=2, FP=0, FN=1 → precision 1, recall 2/3
    expect(r.per_class.a.precision).toBeCloseTo(1);
    expect(r.per_class.a.recall).toBeCloseTo(2 / 3);
    expect(r.per_class.a.support).toBe(3);
    // b: TP=1, FP=1, FN=0 → precision 1/2, recall 1
    expect(r.per_class.b.precision).toBeCloseTo(1 / 2);
    expect(r.per_class.b.recall).toBeCloseTo(1);
    // f1(b) = 2·(1/2)·1 / (1/2 + 1) = 1 / 1.5 = 2/3
    expect(r.per_class.b.f1).toBeCloseTo(2 / 3);
    // c never appears → all zero, support 0
    expect(r.per_class.c).toEqual({ precision: 0, recall: 0, f1: 0, support: 0 });
    // overall accuracy: 3 of 4 correct
    expect(r.accuracy).toBeCloseTo(3 / 4);
    expect(r.total).toBe(4);
  });

  it('test_classifier_metrics_handles_empty_and_all_correct', () => {
    // Empty → accuracy 0, no divide-by-zero.
    const empty = classifierMetrics<C>([], CLASSES);
    expect(empty.accuracy).toBe(0);
    expect(empty.total).toBe(0);
    expect(empty.per_class.a).toEqual({ precision: 0, recall: 0, f1: 0, support: 0 });
    // All correct → accuracy 1, each present class recall 1.
    const allCorrect = classifierMetrics(
      [
        { gold: 'a' as C, predicted: 'a' as C },
        { gold: 'b' as C, predicted: 'b' as C },
      ],
      CLASSES,
    );
    expect(allCorrect.accuracy).toBe(1);
    expect(allCorrect.per_class.a.recall).toBe(1);
    expect(allCorrect.per_class.b.recall).toBe(1);
  });
});
