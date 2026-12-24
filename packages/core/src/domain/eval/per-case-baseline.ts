/**
 * M10 T3.2: baseline comparison **per example**, not only by aggregate.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────────────
 * `compareToBaseline` compares means. A mean answers **"did it regress?"**; it does not answer
 * **"which question regressed?"**. For a regression guard, that is the difference between an
 * alarm and a diagnosis, and an alarm without a diagnosis is turned off by the first person
 * who gets annoyed with it.
 *
 * `hipporag` returns `(pooled_eval_results, example_eval_results)` in both evaluation
 * modules (`qa_eval.py:47`, `retrieval_eval.py:74`). That is the pattern this module adopts.
 *
 * ── Why a new module instead of extending `baseline.ts` ─────────────────────────────
 * `compareToBaseline` has **2 production callers**; the `EvalReport` format it
 * consumes is public. Adding per-case data there would change the shape of a type in use.
 * This module operates on its own, optional artifact: old baselines keep
 * parsing, and whoever does not want the detail does not pay for it.
 */

/** Metrics stored per case. Deliberately the same as the aggregate ones. */
export interface CaseMetrics {
  readonly recall_at_k: number;
  readonly mrr: number;
  readonly hit_rate_at_k: number;
}

/** The `caseId → metrics` map of one run. */
export type PerCaseReport = Readonly<Record<string, CaseMetrics>>;

/** What changed in a case between the baseline and the current run. */
export interface CaseDelta {
  readonly caseId: string;
  readonly metric: keyof CaseMetrics;
  readonly baseline: number;
  readonly current: number;
  readonly delta: number;
}

/** The result of the comparison: regressions, improvements and what entered/left the golden set. */
export interface PerCaseComparison {
  readonly regressions: readonly CaseDelta[];
  readonly improvements: readonly CaseDelta[];
  /** Cases that existed in the baseline and no longer exist in the current dataset. */
  readonly removed: readonly string[];
  /** New cases, absent from the baseline. */
  readonly added: readonly string[];
}

const METRICS: readonly (keyof CaseMetrics)[] = ['recall_at_k', 'mrr', 'hit_rate_at_k'];

/**
 * Compares two runs case by case.
 *
 * ── The decision that avoids a recurring false alarm (EC-5) ─────────────────────────
 * A case present in the baseline and **absent** from the current dataset is not a regression: it is a removal.
 * Without this distinction, deleting a bad question from the golden set would show up as a quality
 * drop, and the team would learn that "the gate complains when we improve the dataset": the
 * shortest path to turning it off.
 *
 * Symmetrically, a new case is not an improvement: there was nothing to compare with.
 *
 * `tolerance` exists because exact floating point equality would produce noise at every
 * reordering of a tie in the ranking; the default 0 keeps the strict behavior for whoever
 * does not want tolerance.
 */
export function comparePerCase(
  current: PerCaseReport,
  baseline: PerCaseReport,
  tolerance = 0,
): PerCaseComparison {
  const regressions: CaseDelta[] = [];
  const improvements: CaseDelta[] = [];

  for (const [caseId, cur] of Object.entries(current)) {
    const base = baseline[caseId];
    if (base === undefined) continue; // new case: handled below, never as an improvement
    for (const metric of METRICS) {
      const delta = cur[metric] - base[metric];
      if (delta < -tolerance) {
        regressions.push({ caseId, metric, baseline: base[metric], current: cur[metric], delta });
      } else if (delta > tolerance) {
        improvements.push({ caseId, metric, baseline: base[metric], current: cur[metric], delta });
      }
    }
  }

  return {
    regressions,
    improvements,
    removed: Object.keys(baseline).filter((id) => current[id] === undefined),
    added: Object.keys(current).filter((id) => baseline[id] === undefined),
  };
}

/**
 * One line per regression, ready for the report.
 *
 * The format names the case first because that is the missing information: whoever reads a regression
 * report wants to know **where to look**, not the average magnitude.
 */
export function formatRegressions(comparison: PerCaseComparison): readonly string[] {
  return comparison.regressions.map(
    (r) =>
      `${r.caseId}: ${r.metric} ${r.baseline.toFixed(3)} → ${r.current.toFixed(3)} (${r.delta.toFixed(3)})`,
  );
}
