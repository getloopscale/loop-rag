/**
 * Barrel for `looprag-core/eval` (M2 eval-harness).
 *
 * v9-M2 review round (ADR 0009): nine modules were removed here — the v8 verdict
 * computations (`gate-verdict`, `m1-verdict`, `m5-verdict`, `scale-curve`,
 * `posture-gate`, `northstar-verdict`, `aggregate-runs`) plus `classifier-metrics`
 * and `community-hit`. Each had exactly ONE consumer at `13f33e61` — a
 * `packages/core/eval/run-v8-*.ts` runner deleted by T1.2 — and none afterwards.
 * They survived `/code-quality` D1 only because knip treats this declared subpath
 * as an entry point, so publication hid the death. `gate-verdict` also published
 * `GLOBAL_CONFIG = 'global'`, the literal the same milestone turned into a 422.
 *
 * Every export below is reachable from a live consumer (`eval/run-fixtures.ts`,
 * `eval/run-live.ts`, `eval/scale-bench.ts`, or a core integration test), and a
 * contract test asserts each specifier still resolves so the subpath cannot
 * re-accumulate orphans behind its entry-point status.
 */
export { hitRateAtK, mean, meanFaithfulness, mrr, ndcgAtK, precisionAtK, recallAtK } from './metrics.js';
export { runEvaluation } from './evaluator.js';
export { compareToBaseline, parseBaseline } from './baseline.js';
export { fitLogLinear, percentile, project } from './curve-fit.js';
export type { Fit, Point } from './curve-fit.js';
export type { MetricThresholds, Regression, RegressableMetric } from './baseline.js';
export type {
  ConfigReport,
  EvalCase,
  EvalConfig,
  EvalDataset,
  EvalDeps,
  EvalReport,
} from './types.js';

// M10 — contrato do golden set auto-contido e comparação por-caso.
export {
  EvalDatasetError,
  countNoHitQueries,
  validateGoldenSet,
  type EvalCorpus,
  type EvalCorpusDoc,
  type EvalGoldenSet,
  type EvalQrels,
  type EvalQueries,
  type EvalQuery,
} from './dataset.js';
export {
  comparePerCase,
  formatRegressions,
  type CaseDelta,
  type CaseMetrics,
  type PerCaseComparison,
  type PerCaseReport,
} from './per-case-baseline.js';
