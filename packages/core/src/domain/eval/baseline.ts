/**
 * Regression baseline diff for `@usetheo/rag/eval` (eval-harness-live-wiring, ADR D2).
 *
 * Pure + deterministic: NO file I/O (the runner owns read/write). Compares a
 * current `EvalReport` to a prior one per config+metric; a metric that dropped
 * beyond its absolute threshold is a regression. All five metrics are
 * higher-is-better, so only a drop is flagged. A config absent from the prior
 * baseline is `new` (never a regression) — this keeps the FIRST run after adding
 * a metric from false-alarming (EC-5).
 */
import type { EvalReport } from './types.js';

/** The higher-is-better metrics a regression can be measured on. */
const METRICS = ['recall_at_k', 'mrr', 'precision_at_k', 'hit_rate_at_k', 'ndcg_at_k'] as const;
export type RegressableMetric = (typeof METRICS)[number];

/** Per-metric absolute-delta thresholds; an unset metric is not checked. */
export type MetricThresholds = Partial<Record<RegressableMetric, number>>;

/** One detected regression (a metric dropped from baseline beyond its threshold). */
export interface Regression {
  readonly config: string;
  readonly metric: RegressableMetric;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
  readonly threshold: number;
}

/** Compare a current report to a prior baseline; returns the metrics that regressed. */
export function compareToBaseline(
  current: EvalReport,
  prior: EvalReport,
  thresholds: MetricThresholds,
): readonly Regression[] {
  const regressions: Regression[] = [];
  for (const [config, cur] of Object.entries(current.configs)) {
    const base = prior.configs[config];
    if (!base) continue; // new config — absent in the baseline, never a regression (EC-5)
    for (const metric of METRICS) {
      const threshold = thresholds[metric];
      if (threshold === undefined) continue;
      const delta = cur[metric] - base[metric];
      if (delta < -threshold) {
        regressions.push({ config, metric, baseline: base[metric], current: cur[metric], delta, threshold });
      }
    }
  }
  return regressions;
}
