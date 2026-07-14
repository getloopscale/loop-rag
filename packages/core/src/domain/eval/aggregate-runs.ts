/**
 * ROADMAP-v8 M1 T1.1 — pure mean +/- std aggregation of per-run per-stratum metrics.
 *
 * The >=3-run statistical-rigor requirement (ROADMAP-v8, plan D2): the LLM graph
 * extractor has real run-to-run variance (v7-M8 saw 0.32-0.60), so the verdict is
 * over the MEAN +/- STD of >=3 runs, never a single run. This module is PURE +
 * deterministic (no I/O) — the impure driver collects the per-run numbers and
 * feeds them here, keeping the stat logic unit-testable.
 *
 * A run is `{ [stratum]: { [metric]: number } }`; the result carries
 * `{ mean, std }` per metric per stratum, aggregated ONLY over runs that reported
 * a FINITE value for that metric (partial presence never produces NaN).
 */
import { mean } from './metrics.js';

/** One run's per-stratum per-metric numbers (e.g. `{ global_sensemaking: { global_hit_rate_router: 0.5 } }`). */
export type PerStratumMetrics = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Mean + population std dev of one metric over the runs that reported it. */
export interface MeanStd {
  readonly mean: number;
  readonly std: number;
}

/** Aggregated stats: `{ [stratum]: { [metric]: { mean, std } } }`. */
export type AggregatedStrata = Readonly<Record<string, Readonly<Record<string, MeanStd>>>>;

/** Population std dev: sqrt(mean((x-mean)^2)). Empty/single value → 0 (never NaN). */
function populationStd(xs: readonly number[], m: number): number {
  if (xs.length === 0) return 0;
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/**
 * Aggregate per-run per-stratum metrics into mean +/- population-std per metric.
 * For each (stratum, metric), the stats are computed only over the runs that
 * reported a FINITE number — a metric present in some runs only is aggregated
 * over the present values (no NaN, no imputation). A metric absent from every run
 * does not appear in the output.
 */
export function aggregatePerStratum(runs: readonly PerStratumMetrics[]): AggregatedStrata {
  const out: Record<string, Record<string, MeanStd>> = {};
  const strata = new Set<string>();
  for (const run of runs) for (const stratum of Object.keys(run)) strata.add(stratum);

  for (const stratum of strata) {
    const metrics = new Set<string>();
    for (const run of runs) for (const metric of Object.keys(run[stratum] ?? {})) metrics.add(metric);

    const perMetric: Record<string, MeanStd> = {};
    for (const metric of metrics) {
      const xs = runs
        .map((run) => run[stratum]?.[metric])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (xs.length === 0) continue;
      const m = mean(xs);
      perMetric[metric] = { mean: m, std: populationStd(xs, m) };
    }
    out[stratum] = perMetric;
  }
  return out;
}
