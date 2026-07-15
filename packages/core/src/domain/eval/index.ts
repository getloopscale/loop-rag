/** Barrel for `@usetheo/rag/eval` (M2 eval-harness). */
export { hitRateAtK, mean, meanFaithfulness, mrr, ndcgAtK, precisionAtK, recallAtK } from './metrics.js';
export { classifierMetrics, type ClassMetrics, type ClassificationReport } from './classifier-metrics.js';
export { communityReportHitRate, isCommunityHit } from './community-hit.js';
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
export { computeGateVerdict, GLOBAL_CONFIG, HYBRID_RERANK_CONFIG, GRAPH_BOUNDED_CONFIG, type GateVerdict } from './gate-verdict.js';
export { aggregatePerStratum, type AggregatedStrata, type MeanStd, type PerStratumMetrics } from './aggregate-runs.js';
export { computeM1Verdict, type M1Verdict, type M1VerdictOptions } from './m1-verdict.js';
export { computeScaleCurve, R2_FLOOR, type ScaleCurveResult, type ScalePointAdvantage } from './scale-curve.js';
export { computeM5Verdict, renderM5Table, type M5Verdict, type M5VerdictOptions, type M5VerdictResult } from './m5-verdict.js';
export { computePostureGate, type PostureGateInput, type PostureGateResult, type PostureVerdict } from './posture-gate.js';
export { computeNorthStarVerdict, type NorthStarInputs, type NorthStarResult, type NorthStarVerdict } from './northstar-verdict.js';
