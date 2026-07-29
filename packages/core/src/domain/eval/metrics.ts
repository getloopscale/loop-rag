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
 * nDCG@k com relevância **graduada** ou binária (#195).
 *
 * ── Por que a união de tipos, e não uma segunda função ───────────────────────────────
 * `gold` aceita `string[]` (binário, o uso original) ou `Map<id, grau>` (graduado). Com
 * todos os graus iguais a 1, o ganho `2^1 − 1 = 1` **degenera exatamente** no binário —
 * então uma implementação serve aos dois, e o chamador de produção existente
 * (`evaluator.ts:94`) não muda de comportamento. Duas funções significariam duas fórmulas
 * de DCG que divergiriam no primeiro ajuste feito em só uma delas.
 *
 * ── Por que graduado importa ─────────────────────────────────────────────────────────
 * O nfcorpus (BEIR) tem 11.758 julgamentos de grau 1 e 576 de grau 2. Com ganho binário,
 * pôr o documento MAIS relevante em primeiro lugar pontua igual a pôr o menos relevante —
 * o que anula a informação que o grau carrega, e é o que tornava o nosso nDCG incomparável
 * com a literatura.
 *
 * Ganho `2^rel − 1` com IDCG ordenado por grau decrescente é a definição que o
 * `pytrec_eval` implementa e que o BEIR usa para publicar seus números.
 *
 * Grau `0` significa **julgado e não relevante** — convenção canônica em IR. Tratá-lo como
 * relevante inflaria toda métrica.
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

  // Semântica de CONJUNTO nos recuperados: duplicata conta uma vez, senão o DCG poderia
  // ultrapassar o IDCG e o nDCG passar de 1.
  const top = [...new Set(retrieved.slice(0, kk))];
  let dcg = 0;
  for (let i = 0; i < top.length; i++) {
    const rel = grades.get(top[i]!) ?? 0;
    if (rel > 0) dcg += gain(rel) / Math.log2(i + 2);
  }

  // IDCG: o ranking ideal poe os graus MAIS ALTOS primeiro.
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
