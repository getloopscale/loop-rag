/** Barrel for `@usetheo/rag/eval` (M2 eval-harness). */
export { hitRateAtK, mean, meanFaithfulness, mrr, ndcgAtK, precisionAtK, recallAtK } from './metrics.js';
export { runEvaluation } from './evaluator.js';
export type {
  ConfigReport,
  EvalCase,
  EvalConfig,
  EvalDataset,
  EvalDeps,
  EvalReport,
} from './types.js';
