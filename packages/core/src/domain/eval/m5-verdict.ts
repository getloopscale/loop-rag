/**
 * ROADMAP-v8 M5 T2.1 — the pure per-level (level-0 vs all-levels) community-report verdict.
 *
 * v7-M4 found level-0 wins on the SMALL corpus (recall_at_k). M5 re-measures at scale on the
 * gold-free community-hit proxy and decides whether to CHANGE the production `c.level = 0` policy.
 * Emits CHANGE_TO_ALL_LEVELS iff all-levels beats level-0 by a declared margin, else STAY_LEVEL_0
 * (the v7-M4 discipline default — never change production without a measured advantage).
 *
 * HONEST caveat (blueprint D2): community-hit is a COVERAGE proxy — all-levels can hit MORE reports
 * by construction (strictly ≥ level-0's report set), so a positive delta is NOT proof of answer
 * quality. The margin gate + the STAY default guard against reading coverage as quality; the true
 * answer-quality per-level question is deferred to M8. Pure + deterministic — no I/O.
 */
import type { MeanStd } from './aggregate-runs.js';

export type M5Verdict = 'CHANGE_TO_ALL_LEVELS' | 'STAY_LEVEL_0';

export interface M5VerdictResult {
  readonly verdict: M5Verdict;
  /** all-levels mean − level-0 mean (community-hit). Positive = all-levels covers more. */
  readonly delta: number;
  readonly margin: number;
  readonly l0: MeanStd;
  readonly all: MeanStd;
  /** A rendered per-level table + the coverage-not-quality caveat. */
  readonly table: string;
}

export interface M5VerdictOptions {
  /** The absolute community-hit margin all-levels must beat level-0 by to CHANGE (default 0.10, mirrors M1). */
  readonly margin?: number;
}

const DEFAULT_MARGIN = 0.1;

/** Compute the per-level verdict: CHANGE only when all-levels beats level-0 by the margin. */
export function computeM5Verdict(l0: MeanStd, all: MeanStd, opts?: M5VerdictOptions): M5VerdictResult {
  const margin = opts?.margin ?? DEFAULT_MARGIN;
  const delta = all.mean - l0.mean;
  const verdict: M5Verdict = delta >= margin ? 'CHANGE_TO_ALL_LEVELS' : 'STAY_LEVEL_0';
  return { verdict, delta, margin, l0, all, table: renderM5Table(l0, all, delta, margin, verdict) };
}

/** Render the per-level community-hit table + the honest coverage-not-quality caveat. */
export function renderM5Table(l0: MeanStd, all: MeanStd, delta: number, margin: number, verdict: M5Verdict): string {
  const f = (n: number): string => n.toFixed(4);
  return [
    '| level policy | community-hit (mean±std) |',
    '|---|---|',
    `| global_l0 (production) | ${f(l0.mean)}±${f(l0.std)} |`,
    `| global_all (all levels) | ${f(all.mean)}±${f(all.std)} |`,
    '',
    `delta (all − l0): ${f(delta)} · margin: ${f(margin)} · verdict: **${verdict}**`,
    '',
    '> Caveat (Rule 3): community-hit is a COVERAGE proxy — all-levels has strictly ≥ the reports level-0',
    '> has, so a positive delta reflects coverage, NOT proven answer quality. Production `c.level = 0` stays',
    '> unless the margin is cleared AND (M8) an answer-quality signal confirms.',
  ].join('\n');
}
