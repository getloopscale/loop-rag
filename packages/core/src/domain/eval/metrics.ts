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

/**
 * Precision@k: fraction of the top-k retrieved that are gold.
 * Denominator is the top-k slice size (positions), so empty retrieved / empty gold → 0 (never NaN).
 */
export function precisionAtK(retrieved: readonly string[], gold: readonly string[], k: number): number {
  if (gold.length === 0) return 0;
  const top = retrieved.slice(0, Math.max(0, k));
  if (top.length === 0) return 0;
  const goldSet = new Set(gold);
  const hits = top.filter((r) => goldSet.has(r)).length;
  return hits / top.length;
}

/** Hit-rate@k (success@k): 1 if any gold id is in the top-k, else 0. Empty gold → 0. */
export function hitRateAtK(retrieved: readonly string[], gold: readonly string[], k: number): number {
  if (gold.length === 0) return 0;
  const top = new Set(retrieved.slice(0, Math.max(0, k)));
  return gold.some((g) => top.has(g)) ? 1 : 0;
}

/**
 * NDCG@k with binary relevance: DCG@k / IDCG@k, where DCG = Σ rel_i / log₂(i+2).
 * IDCG places min(k, |gold|) relevant items at the top. Empty gold → 0 (never divide by zero).
 */
export function ndcgAtK(retrieved: readonly string[], gold: readonly string[], k: number): number {
  if (gold.length === 0) return 0;
  const kk = Math.max(0, k);
  const goldSet = new Set(gold);
  const top = retrieved.slice(0, kk);
  let dcg = 0;
  for (let i = 0; i < top.length; i++) {
    if (goldSet.has(top[i]!)) dcg += 1 / Math.log2(i + 2);
  }
  const idealHits = Math.min(kk, goldSet.size);
  let idcg = 0;
  for (let i = 0; i < idealHits; i++) idcg += 1 / Math.log2(i + 2);
  return idcg === 0 ? 0 : dcg / idcg;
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
