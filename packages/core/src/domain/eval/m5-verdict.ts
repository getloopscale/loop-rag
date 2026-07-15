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

export type M5Verdict = 'CHANGE_TO_ALL_LEVELS' | 'STAY_LEVEL_0' | 'INSUFFICIENT_RUNS';

/** Float tolerance so `delta === margin` at the boundary is honored despite IEEE-754 error
 * (e.g. 0.5 − 0.4 = 0.09999999999999998, which would spuriously fail a naive `>= 0.10`). */
const MARGIN_EPSILON = 1e-9;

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
  // Epsilon-tolerant so an exact `delta === margin` boundary CHANGEs (float error otherwise fails it).
  const verdict: M5Verdict = delta - margin >= -MARGIN_EPSILON ? 'CHANGE_TO_ALL_LEVELS' : 'STAY_LEVEL_0';
  return { verdict, delta, margin, l0, all, table: renderM5Table(l0, all, delta, margin, verdict) };
}

/** Render the per-level community-hit table + the honest coverage-not-quality caveat. */
export function renderM5Table(l0: MeanStd, all: MeanStd, delta: number, margin: number, verdict: M5Verdict): string {
  const f = (n: number): string => n.toFixed(4);
  // The community-hit metric is a coverage SUPERSET (all-levels retrieves ≥ level-0's reports), so the
  // metric can only INFLATE all-levels — a POSITIVE delta risks reading coverage as quality (the
  // classic caveat below). A NEGATIVE delta is the opposite anomaly: on a superset metric all-levels
  // CANNOT legitimately score below level-0 unless the retrieval path is DROPPING results. That is a
  // retrieval ARTIFACT (finer L1/L2 communities out-rank level-0 by cosine but resolve to a source
  // document far less often — measured L2≈36% vs L0≈96% — so they fill the top-K then get skipped),
  // NOT a report-quality signal. STAY still holds (all-levels shows no advantage AND is lossy as
  // implemented), but the number must NOT be cited as "all-levels is worse by coverage".
  const caveat =
    delta < 0
      ? [
          '> Caveat (Rule 3): the NEGATIVE delta is a RETRIEVAL ARTIFACT, NOT a quality signal — on this',
          '> coverage-SUPERSET metric all-levels cannot legitimately score below level-0 unless finer',
          '> (L1/L2) communities out-rank level-0 yet resolve to a source document far less often',
          '> (≈36% vs ≈96%), filling the top-K then being skipped. STAY holds (no measured advantage +',
          '> lossy as implemented); do NOT cite this as "all-levels worse by coverage". Fairness fix + an',
          '> answer-quality signal are deferred (M8 / all-levels retrieval hardening).',
        ]
      : [
          '> Caveat (Rule 3): community-hit is a COVERAGE proxy — all-levels has strictly ≥ the reports',
          '> level-0 has, so a POSITIVE delta reflects coverage, NOT proven answer quality. Production',
          '> `c.level = 0` stays unless the margin is cleared AND (M8) an answer-quality signal confirms.',
        ];
  return [
    '| level policy | community-hit (mean±std) |',
    '|---|---|',
    `| global_l0 (production) | ${f(l0.mean)}±${f(l0.std)} |`,
    `| global_all (all levels) | ${f(all.mean)}±${f(all.std)} |`,
    '',
    `delta (all − l0): ${f(delta)} · margin: ${f(margin)} · verdict: **${verdict}**`,
    '',
    ...caveat,
  ].join('\n');
}
