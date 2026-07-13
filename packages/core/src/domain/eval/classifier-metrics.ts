/**
 * Pure per-class classification metrics for the query-router accuracy harness (ROADMAP-v7 M1).
 * No I/O, deterministic. Distinct from the IR metrics in `metrics.ts` (recall@k/mrr/ndcg score
 * RETRIEVAL; these score a CLASSIFIER's predicted label vs the gold label).
 *
 * For a class c over `(gold, predicted)` pairs:
 *   precision = TP / (TP + FP)   — of the queries predicted c, how many truly are c
 *   recall    = TP / (TP + FN)   — of the truly-c queries, how many were predicted c
 *   f1        = 2·p·r / (p + r)
 * Overall accuracy = correct / total. Empty inputs → 0 (no divide-by-zero).
 */

/** Per-class precision / recall / F1 + support (count of gold==class). */
export interface ClassMetrics {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly support: number;
}

export interface ClassificationReport<C extends string> {
  /** correct / total over all pairs; 0 when there are no pairs. */
  readonly accuracy: number;
  /** Per-class metrics, keyed by the classes passed in (deterministic order). */
  readonly per_class: Readonly<Record<C, ClassMetrics>>;
  /** Total number of pairs scored. */
  readonly total: number;
}

/** Safe ratio: 0 when the denominator is 0 (never NaN/Infinity). */
function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * Compute per-class precision/recall/F1 + overall accuracy from `(gold, predicted)` pairs.
 * `classes` is the exhaustive, ordered set of labels — every class appears in `per_class`
 * even with zero support (recall/precision 0), so a report shape is stable across runs.
 */
export function classifierMetrics<C extends string>(
  pairs: readonly { readonly gold: C; readonly predicted: C }[],
  classes: readonly C[],
): ClassificationReport<C> {
  const per_class = {} as Record<C, ClassMetrics>;
  for (const c of classes) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const { gold, predicted } of pairs) {
      if (gold === c && predicted === c) tp++;
      else if (gold !== c && predicted === c) fp++;
      else if (gold === c && predicted !== c) fn++;
    }
    const precision = ratio(tp, tp + fp);
    const recall = ratio(tp, tp + fn);
    per_class[c] = {
      precision,
      recall,
      f1: ratio(2 * precision * recall, precision + recall),
      support: tp + fn,
    };
  }
  const correct = pairs.reduce((n, p) => n + (p.gold === p.predicted ? 1 : 0), 0);
  return { accuracy: ratio(correct, pairs.length), per_class, total: pairs.length };
}
