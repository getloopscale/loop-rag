/**
 * Pure IR metrics for the evaluation harness (M2). No I/O, deterministic.
 * recall@k + MRR are textbook (Manning et al.); faithfulness is a simple rate.
 */

/** Fraction of gold ids present in the top-k retrieved ids. Empty gold → 0. */
export function recallAtK(retrieved: readonly string[], gold: readonly string[], k: number): number {
  if (gold.length === 0) return 0;
  const top = new Set(retrieved.slice(0, Math.max(0, k)));
  const hits = new Set(gold.filter((g) => top.has(g)));
  return hits.size / new Set(gold).size;
}

/** Reciprocal rank of the FIRST retrieved gold id (1-based). None → 0. */
export function mrr(retrieved: readonly string[], gold: readonly string[]): number {
  const goldSet = new Set(gold);
  for (let i = 0; i < retrieved.length; i++) {
    if (goldSet.has(retrieved[i]!)) return 1 / (i + 1);
  }
  return 0;
}

/** Mean of a number array; empty → 0 (EC-1: never NaN). */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Fraction of `true` judgements. Empty → 0. */
export function meanFaithfulness(judgements: readonly boolean[]): number {
  if (judgements.length === 0) return 0;
  return judgements.filter(Boolean).length / judgements.length;
}
