/**
 * M10 (ADR D1) — recency bias. Ports llama-index's `TimeWeightedPostprocessor`
 * exponential decay (`references/llama-index/.../postprocessor/node_recency.py:205`
 * `time_similarity = (1 - time_decay) ** hours_passed`) with two deliberate
 * deviations recorded in
 * `.claude/knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md`:
 *   1. Keyed on ingestion time (`chunks.created_at`), NOT llama-index's
 *      `__last_accessed__` (recency-of-access is an app concern we don't own).
 *   2. NO mutate-on-read: llama-index writes the access time back on the node;
 *      looprag never mutates timestamps during retrieval.
 *
 * The bias is ADDITIVE (`score + recencyTerm`) so that when it is OFF the result
 * is byte-identical to today. It re-weights the retrieved candidate set only
 * (llama-index node-postprocessor semantics) — it does not re-query.
 *
 * Pure + deterministic: the caller injects `nowMs` (no wall-clock read here), so
 * unit tests pin the ordering with a fixed clock (`rules/testing.md § 6`).
 */

/** Minimal row shape the re-weighter needs: a mutable score + an ingestion time. */
export interface RecencyBiasable {
  readonly score: number;
  readonly created_at: Date | string | number;
}

/** The bias of a passage halves about every 7 days. */
export const RECENCY_DECAY_DEFAULT = 0.004;

const MS_PER_HOUR = 3_600_000;
/** Clamp bounds for the decay knob (EC-5): keep the term in (0, 1]. */
const MIN_DECAY = 1e-9;
const MAX_DECAY = 1 - 1e-9;

function toEpochMs(value: Date | string | number): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return Date.parse(value);
}

/** Clamp an operator-supplied decay into the open interval (0, 1). */
export function clampDecay(decay: number): number {
  if (!Number.isFinite(decay)) return MAX_DECAY;
  return Math.min(MAX_DECAY, Math.max(MIN_DECAY, decay));
}

/**
 * Re-weight scores by ingestion recency and return a NEW, score-descending array.
 *
 * @param rows   candidate rows carrying `score` + `created_at` (not mutated)
 * @param nowMs  injected current time in epoch ms (deterministic in tests)
 * @param decay  recency decay in (0, 1); clamped. Larger (→1) ⇒ faster falloff ⇒
 *               recency dominates; smaller (→0) ⇒ slow falloff ⇒ recency weak
 *               (every age keeps a ~equal term, so original score order holds).
 * @returns new rows with `score = score + (1 - decay) ** hoursSinceIngestion`,
 *          sorted by descending score (stable for ties).
 */
export function applyRecencyBias<T extends RecencyBiasable>(
  rows: readonly T[],
  nowMs: number,
  decay: number,
): T[] {
  const d = clampDecay(decay);
  const reweighted = rows.map((row) => {
    const hours = Math.max(0, (nowMs - toEpochMs(row.created_at)) / MS_PER_HOUR);
    const recencyTerm = (1 - d) ** hours;
    return { ...row, score: row.score + recencyTerm };
  });
  // Stable descending sort: keep original relative order for equal scores.
  return reweighted
    .map((row, i) => ({ row, i }))
    .sort((a, b) => b.row.score - a.row.score || a.i - b.i)
    .map(({ row }) => row);
}
