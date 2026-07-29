/**
 * Evaluation harness types for `@usetheo/rag/eval` (M2 eval-harness).
 *
 * Pure-domain measurement surface: an `EvalConfig` injects a `retrieve` (and
 * optional `answer`) fn; `runEvaluation` scores each config over a gold-labeled
 * `EvalDataset` and reports recall@k / MRR / faithfulness per config (DIP — the
 * retriever/answerer/grader are injected, so CI runs deterministic stubs).
 */
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';
import type { Grader } from '../graders/types.js';

/** One gold-labeled evaluation case. */
/**
 * Query-class label (ROADMAP.md M19 — GraphRAG Stage 1). Reported per-stratum so a
 * graph win on relational strata is not masked by a local-fact tie (arXiv:2506.05690).
 */
export type EvalStratum = 'local_fact' | 'global_sensemaking' | 'multi_hop';

export interface EvalCase {
  readonly id: string;
  readonly question: string;
  /** Known-relevant ids (chunk `id` by default; `document_id` when matchOn='document_id'). */
  readonly gold_chunk_ids: readonly string[];
  /** M19: optional query-class label. Absent → the case buckets under `all` in by_stratum. */
  readonly stratum?: EvalStratum;
  /**
   * #195 — graus de relevância por id, quando o dataset é graduado (BEIR usa 1 e 2).
   *
   * OPCIONAL por necessidade: campo obrigatório quebraria todo `EvalCase` já escrito, e há
   * muitos. Ausente ⇒ o nDCG usa `gold_chunk_ids` com grau 1, que é o comportamento
   * anterior — as demais métricas nunca usaram grau e seguem indiferentes.
   */
  readonly gold_grades?: ReadonlyMap<string, number>;
}

/** Per-stratum metric block (M19). Same retrieval metrics as ConfigReport, over one stratum. */
export interface StratumMetrics {
  readonly recall_at_k: number;
  readonly mrr: number;
  readonly precision_at_k: number;
  readonly hit_rate_at_k: number;
  readonly ndcg_at_k: number;
  readonly faithfulness: number | null;
  readonly evaluated: number;
  readonly errored: number;
}

/** A committed evaluation dataset. */
export interface EvalDataset {
  /** top-k cutoff for recall@k. Default 5. */
  readonly k?: number;
  readonly cases: readonly EvalCase[];
}

/** A named pipeline variant to score (baseline / self_check / corrective). */
export interface EvalConfig {
  readonly name: string;
  /** Retrieve chunks for a question. */
  readonly retrieve: (question: string) => Promise<readonly ScoredChunk[]>;
  /** Optional: produce an answer + its supporting chunks (for faithfulness). */
  readonly answer?: (question: string) => Promise<{ answer: string; chunks: readonly ScoredChunk[] }>;
}

/** Per-config aggregate scores.
 *
 * IMPORTANT (honesty): `recall_at_k` / `mrr` / `faithfulness` are means over the
 * `evaluated` cases ONLY — cases whose `retrieve`/`answer` threw are excluded
 * (counted in `errored`, NOT imputed as 0, since an infra failure is "no
 * measurement", not "score zero"). A high `errored` therefore INVALIDATES the
 * means: e.g. a config that errors on 4 hard cases and succeeds on 1 easy one
 * reports `recall_at_k: 1.0` with `evaluated: 1, errored: 4`. Always read
 * `evaluated`/`errored` alongside the means; `error_samples` carries up to 3
 * diagnostics so live-mode failures are not silently invisible (Unbreakable
 * Rule 8 — fail with context). */
export interface ConfigReport {
  readonly recall_at_k: number;
  readonly mrr: number;
  /** Precision@k: fraction of the top-k retrieved that are gold (eval-harness-live-wiring). */
  readonly precision_at_k: number;
  /** Hit-rate@k: 1 if any gold is in the top-k, else 0 (mean over cases). */
  readonly hit_rate_at_k: number;
  /** NDCG@k with binary relevance (mean over cases). */
  readonly ndcg_at_k: number;
  /** null when the config has no `answer` fn or no grader was injected. */
  readonly faithfulness: number | null;
  /** Total cases in the dataset. */
  readonly cases: number;
  /** Cases that produced a measurement (`cases - errored`); denominator of the means. */
  readonly evaluated: number;
  /** Cases excluded because `retrieve`/`answer` threw. */
  readonly errored: number;
  /** Up to 3 error messages from errored cases, for diagnosis (empty when none). */
  readonly error_samples: readonly string[];
  readonly latency_ms: number;
  /** M19: per-query-class breakdown. Keyed by stratum, or `all` for stratum-less cases.
   * Optional so baselines persisted before M19 still parse; the evaluator always sets it. */
  readonly by_stratum?: Readonly<Record<string, StratumMetrics>>;
}

/** The full comparison report. */
export interface EvalReport {
  readonly k: number;
  readonly configs: Readonly<Record<string, ConfigReport>>;
}

/** Injectable dependencies for `runEvaluation`. */
export interface EvalDeps {
  /** Grader for faithfulness (reuses M0). When absent, faithfulness is null. */
  readonly grader?: Grader;
  /** Match gold labels on chunk `id` (default) or `document_id`. */
  readonly matchOn?: 'id' | 'document_id';
  /** Injectable clock for deterministic latency (default Date.now). */
  readonly now?: () => number;
}
