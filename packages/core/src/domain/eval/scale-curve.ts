/**
 * ROADMAP-v8 M2 T1.1 — the pure scale-law curve.
 *
 * Turns the v7 reopen trigger ("a larger corpus") into a measured threshold:
 * given >=2 (corpus-size, global-advantage) points — advantage = router-global
 * community-hit minus vector community-hit (the M1 metric, per the M2 plan D3) —
 * fit the advantage-vs-size trend with the shipped `fitLogLinear` (log-linear in
 * ln(size), Rule 9 — do not reinvent the regression), report its r², and solve the
 * crossover threshold T: the size where the fitted advantage crosses 0 (global
 * overtakes vector).
 *
 * With `advantage = slope·ln(N) + intercept`, the crossover is the closed-form
 * inverse `N = exp(-intercept / slope)` — never a new numeric solver (D2).
 *
 * Honesty (Rule 3): the threshold is null with an explicit note for every
 * degenerate case — <2 points / degenerate x-spread (`fitLogLinear` → null), a
 * flat/declining trend (advantage never rises through 0), advantage already
 * positive across the whole tested range ("global already ahead"), a solved N
 * outside the tested range (reported but flagged "directional"), and a low-r² fit
 * (flagged "directional, not definitive"). Pure — a deterministic function of the
 * input points, never NaN.
 */
import { fitLogLinear, type Fit, type Point } from './curve-fit.js';

/** Below this r², the log-linear model poorly explains the points → T is directional. Mirrors `scale-bench.ts:171`. */
export const R2_FLOOR = 0.5;

/** One measured point: the global advantage (router − vector community-hit) at a corpus size, mean±std over runs. */
export interface ScalePointAdvantage {
  readonly size: number;
  readonly advantageMean: number;
  readonly advantageStd: number;
}

/** The fitted advantage-vs-size curve + the crossover threshold T (or an honest null + note). */
export interface ScaleCurveResult {
  /** The log-linear fit over (size, advantageMean); null for <2 points or a degenerate x-spread. */
  readonly fit: Fit | null;
  /** The fit's coefficient of determination [0,1]; 0 when the fit is null. */
  readonly rSquared: number;
  /** The corpus size where the fitted advantage crosses 0 (global overtakes vector); null when none in a valid direction. */
  readonly crossoverThreshold: number | null;
  /** Honest human-readable note explaining the threshold (or why it is null / directional). */
  readonly note: string;
  /** Rendered (size, advantage) table + fit + r² + threshold, for the audit. */
  readonly body: string;
}

/** Render the (size, advantage) table + fit + r² + threshold as a human-readable audit body. */
function renderBody(
  points: readonly ScalePointAdvantage[],
  fit: Fit | null,
  rSquared: number,
  threshold: number | null,
  note: string,
): string {
  const rows = points.map(
    (p) => `| ${p.size} | ${p.advantageMean.toFixed(3)}±${p.advantageStd.toFixed(3)} |`,
  );
  const fitLine =
    fit === null
      ? 'fit: none (insufficient/degenerate points)'
      : `fit: advantage = ${fit.slope.toFixed(4)}·ln(size) + ${fit.intercept.toFixed(4)}  (r²=${rSquared.toFixed(3)})`;
  const thrLine =
    threshold === null
      ? `crossover threshold T: none — ${note}`
      : `crossover threshold T ≈ ${threshold.toFixed(1)} docs — ${note}`;
  return [
    '| corpus size | advantage (router − vector, mean±std) |',
    '|---|---|',
    ...rows,
    '',
    fitLine,
    thrLine,
    '',
  ].join('\n');
}

/**
 * Fit the advantage-vs-size trend and solve the crossover threshold T. Pure, no I/O.
 * See the module doc for the honest-null cases (degenerate / flat / already-ahead /
 * out-of-range / low-r²).
 */
export function computeScaleCurve(
  points: readonly ScalePointAdvantage[],
  opts: { readonly r2Floor?: number } = {},
): ScaleCurveResult {
  const r2Floor = opts.r2Floor ?? R2_FLOOR;

  const fitPoints: Point[] = points.map((p) => ({ n: p.size, value: p.advantageMean }));
  const fit = fitLogLinear(fitPoints);
  if (fit === null) {
    const note = 'insufficient/degenerate points (need ≥2 distinct sizes to fit a trend)';
    return { fit: null, rSquared: 0, crossoverThreshold: null, note, body: renderBody(points, null, 0, null, note) };
  }

  const rSquared = fit.r2;
  const minSize = Math.min(...points.map((p) => p.size));
  const maxSize = Math.max(...points.map((p) => p.size));
  const alreadyAhead = points.every((p) => p.advantageMean > 0);

  let crossoverThreshold: number | null;
  let note: string;

  if (alreadyAhead) {
    // Global is ahead at every tested size — no crossover is needed.
    crossoverThreshold = null;
    note = 'global already ahead (advantage positive across the whole tested range)';
  } else if (fit.slope <= 0) {
    // A flat/declining trend never rises through 0 — no crossover in a valid direction.
    crossoverThreshold = null;
    note = 'no crossover (advantage flat or declining with size)';
  } else {
    // Rising trend: solve advantage = slope·ln(N) + intercept = 0 → N = exp(-intercept/slope).
    const solved = Math.exp(-fit.intercept / fit.slope);
    crossoverThreshold = solved;
    const inRange = solved >= minSize && solved <= maxSize;
    note = inRange
      ? 'crossover within tested range'
      : 'crossover outside tested range — directional (extrapolated beyond the measured sizes)';
  }

  if (rSquared < r2Floor && crossoverThreshold !== null) {
    note += ` (low r² < ${r2Floor} — directional, not definitive)`;
  }

  const body = renderBody(points, fit, rSquared, crossoverThreshold, note);
  return { fit, rSquared, crossoverThreshold, note, body };
}
