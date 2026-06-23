/** Barrel for `@usetheo/rag/eval` (M2 eval-harness). */
export { mean, meanFaithfulness, mrr, recallAtK } from './metrics.js';
export { runEvaluation } from './evaluator.js';
export type {
  ConfigReport,
  EvalCase,
  EvalConfig,
  EvalDataset,
  EvalDeps,
  EvalReport,
} from './types.js';
