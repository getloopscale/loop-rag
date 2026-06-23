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
export interface EvalCase {
  readonly id: string;
  readonly question: string;
  /** Known-relevant ids (chunk `id` by default; `document_id` when matchOn='document_id'). */
  readonly gold_chunk_ids: readonly string[];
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

/** Per-config aggregate scores. */
export interface ConfigReport {
  readonly recall_at_k: number;
  readonly mrr: number;
  /** null when the config has no `answer` fn or no grader was injected. */
  readonly faithfulness: number | null;
  readonly cases: number;
  readonly errored: number;
  readonly latency_ms: number;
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
