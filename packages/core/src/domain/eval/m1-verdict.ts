/**
 * ROADMAP-v8 M1 T1.2 (plan D1) — the pure per-stratum GO/NO-GO verdict for the
 * corpus-scale hypothesis test.
 *
 * Mirrors the SHAPE of `gate-verdict.ts` (`globalGS > best && localFactOk &&
 * multiHopOk`) but on the CORRECT global metric: the gold-free community-report
 * hit-rate (`communityReportHitRate`, M0), NOT recall — the M0 blueprint (D1)
 * established recall is unmeasurable for open-ended global. Rule 9: reuse the
 * shape, not force `computeGateVerdict` (recall-based over different configs).
 *
 * GO iff:
 *   1. router-auto-selected global hit-rate exceeds always-vector hit-rate by at
 *      least `hitMargin` (default 0.10 absolute — Q1 resolved in the plan), AND
 *   2. neither factoid stratum (local_fact, multi_hop) regresses: router recall is
 *      not below vector recall by more than `recallTolerance` (default 0.05).
 *
 * Pure — the verdict is a deterministic function of the aggregated MEANS (std is
 * reported in the audit body, never gating). A missing stratum makes its guard
 * pass vacuously: an absent `local_fact` block cannot regress, so `localFactOk`
 * is true (mean defaults to 0 on both sides → 0 >= 0 - tolerance). Documented so
 * the honest reader knows a missing factoid stratum is treated as "no regression
 * observed", not "regression proven absent".
 */
import type { AggregatedStrata } from './aggregate-runs.js';

export interface M1Verdict {
  readonly verdict: 'GO' | 'NO-GO';
  readonly globalHitRouter: number;
  readonly globalHitVector: number;
  readonly localFactOk: boolean;
  readonly multiHopOk: boolean;
  readonly body: string;
}

export interface M1VerdictOptions {
  /** How much router-global hit-rate must exceed vector hit-rate for a GO (default 0.10 absolute). */
  readonly hitMargin?: number;
  /** How far router factoid recall may fall below vector before it counts as a regression (default 0.05). */
  readonly recallTolerance?: number;
}

/** Read a metric's aggregated mean; absent → 0 (mirrors the metric helpers' empty → 0, never NaN). */
function metricMean(agg: AggregatedStrata, stratum: string, metric: string): number {
  return agg[stratum]?.[metric]?.mean ?? 0;
}

/** Render one metric as `mean±std` (2 dp) for the audit body; absent → `n/a`. */
function fmt(agg: AggregatedStrata, stratum: string, metric: string): string {
  const ms = agg[stratum]?.[metric];
  return ms === undefined ? 'n/a' : `${ms.mean.toFixed(2)}±${ms.std.toFixed(2)}`;
}

/** Render the per-stratum mean±std table + the verdict line. */
function renderBody(agg: AggregatedStrata, verdict: 'GO' | 'NO-GO', margin: number): string {
  return [
    '# ROADMAP-v8 M1 hypothesis test — router-global vs always-vector (mean±std over runs)',
    '',
    '| stratum | metric | router | vector |',
    '|---|---|---|---|',
    `| global_sensemaking | community-hit | ${fmt(agg, 'global_sensemaking', 'global_hit_rate_router')} | ${fmt(agg, 'global_sensemaking', 'vector_hit_rate')} |`,
    `| local_fact | recall@k | ${fmt(agg, 'local_fact', 'recall_router')} | ${fmt(agg, 'local_fact', 'recall_vector')} |`,
    `| multi_hop | recall@k | ${fmt(agg, 'multi_hop', 'recall_router')} | ${fmt(agg, 'multi_hop', 'recall_vector')} |`,
    '',
    `GO rule: router-global community-hit − vector community-hit ≥ ${margin.toFixed(2)} AND no factoid regression.`,
    '',
    `VERDICT: ${verdict}`,
    '',
  ].join('\n');
}

/**
 * Compute the per-stratum GO/NO-GO verdict + a human-readable audit body from the
 * aggregated >=3-run stats. See the module doc for the GO rule + the missing-stratum
 * (vacuous-pass) semantics.
 */
export function computeM1Verdict(agg: AggregatedStrata, opts: M1VerdictOptions = {}): M1Verdict {
  const hitMargin = opts.hitMargin ?? 0.1;
  const recallTolerance = opts.recallTolerance ?? 0.05;

  const globalHitRouter = metricMean(agg, 'global_sensemaking', 'global_hit_rate_router');
  const globalHitVector = metricMean(agg, 'global_sensemaking', 'vector_hit_rate');

  const localFactOk =
    metricMean(agg, 'local_fact', 'recall_router') >=
    metricMean(agg, 'local_fact', 'recall_vector') - recallTolerance;
  const multiHopOk =
    metricMean(agg, 'multi_hop', 'recall_router') >=
    metricMean(agg, 'multi_hop', 'recall_vector') - recallTolerance;

  const verdict: 'GO' | 'NO-GO' =
    globalHitRouter - globalHitVector >= hitMargin && localFactOk && multiHopOk ? 'GO' : 'NO-GO';

  return {
    verdict,
    globalHitRouter,
    globalHitVector,
    localFactOk,
    multiHopOk,
    body: renderBody(agg, verdict, hitMargin),
  };
}
