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
 * Precision@k: fraction of the UNIQUE top-k retrieved that are gold. Set
 * semantics (matches `recallAtK` + llama-index `retrieval/metrics.py` Precision)
 * — duplicate retrieved ids do not inflate the score. Empty retrieved / empty
 * gold → 0 (never NaN).
 */
export function precisionAtK(retrieved: readonly string[], gold: readonly string[], k: number): number {
  if (gold.length === 0) return 0;
  const top = new Set(retrieved.slice(0, Math.max(0, k)));
  if (top.size === 0) return 0;
  const goldSet = new Set(gold);
  let hits = 0;
  for (const r of top) if (goldSet.has(r)) hits += 1;
  return hits / top.size;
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
/**
 * nDCG@k with **graded** or binary relevance (#195).
 *
 * ── Why a type union, and not a second function ─────────────────────────────────────
 * `gold` accepts `string[]` (binary, the original use) or `Map<id, grade>` (graded). With
 * all grades equal to 1, the gain `2^1 − 1 = 1` **degenerates exactly** into the binary one,
 * so one implementation serves both, and the existing production caller
 * (`evaluator.ts:94`) does not change behavior. Two functions would mean two DCG
 * formulas that would diverge at the first adjustment made to only one of them.
 *
 * ── Why graded matters ──────────────────────────────────────────────────────────────
 * nfcorpus (BEIR) has 11,758 judgments of grade 1 and 576 of grade 2. With binary gain,
 * putting the MOST relevant document first scores the same as putting the least relevant one there,
 * which cancels the information the grade carries, and is what made our nDCG not comparable
 * with the literature.
 *
 * Gain `2^rel − 1` with IDCG sorted by decreasing grade is the definition that
 * `pytrec_eval` implements and that BEIR uses to publish its numbers.
 *
 * Grade `0` means **judged and not relevant**: the canonical convention in IR. Treating it as
 * relevant would inflate every metric.
 */
export function ndcgAtK(
  retrieved: readonly string[],
  gold: readonly string[] | ReadonlyMap<string, number>,
  k: number,
): number {
  const grades: ReadonlyMap<string, number> =
    gold instanceof Map ? gold : new Map((gold as readonly string[]).map((id) => [id, 1]));

  const relevantes = [...grades.entries()].filter(([, g]) => g > 0);
  if (relevantes.length === 0) return 0;

  const kk = Math.max(0, k);
  const gain = (rel: number): number => 2 ** rel - 1;

  // SET semantics on the retrieved: a duplicate counts once, otherwise DCG could
  // exceed IDCG and nDCG go above 1.
  const top = [...new Set(retrieved.slice(0, kk))];
  let dcg = 0;
  for (let i = 0; i < top.length; i++) {
    const rel = grades.get(top[i]!) ?? 0;
    if (rel > 0) dcg += gain(rel) / Math.log2(i + 2);
  }

  // IDCG: the ideal ranking puts the HIGHEST grades first.
  const ideais = relevantes
    .map(([, g]) => g)
    .sort((a, b) => b - a)
    .slice(0, kk);
  let idcg = 0;
  for (let i = 0; i < ideais.length; i++) idcg += gain(ideais[i]!) / Math.log2(i + 2);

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
