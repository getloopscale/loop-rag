/**
 * Curve-fit + projection for the HNSW scale benchmark (ROADMAP-v3 M2). Pure,
 * deterministic, no I/O. A log-linear least-squares fit (`value = slope·ln(n) +
 * intercept`) models how recall / latency trend with corpus size N, so a run at
 * feasible scale can project to larger N — with the fit's r² reported so the
 * projection carries its own confidence (never a fabricated number).
 */

export interface Point {
  readonly n: number;
  readonly value: number;
}

export interface Fit {
  readonly slope: number;
  readonly intercept: number;
  /** Coefficient of determination [0,1]; low r² ⇒ the log-linear model is a poor fit. */
  readonly r2: number;
}

/** Least-squares fit of `value` against `ln(n)`. Returns null for < 2 points or a degenerate x-spread. */
export function fitLogLinear(points: readonly Point[]): Fit | null {
  if (points.length < 2) return null;
  const xs = points.map((p) => Math.log(p.n));
  const ys = points.map((p) => p.value);
  const n = points.length;
  const xBar = xs.reduce((a, b) => a + b, 0) / n;
  const yBar = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - xBar) ** 2;
    sxy += (xs[i]! - xBar) * (ys[i]! - yBar);
  }
  if (sxx === 0) return null; // all n equal — cannot fit a trend
  const slope = sxy / sxx;
  const intercept = yBar - slope * xBar;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    const pred = slope * xs[i]! + intercept;
    ssRes += (ys[i]! - pred) ** 2;
    ssTot += (ys[i]! - yBar) ** 2;
  }
  const r2 = ssTot === 0 ? 1 : 1 - ssRes / ssTot;
  return { slope, intercept, r2 };
}

/** Project the fitted trend to a target corpus size N. */
export function project(fit: Fit, targetN: number): number {
  return fit.slope * Math.log(targetN) + fit.intercept;
}

/** Nearest-rank percentile of a pre-sorted ascending array. `p` in [0,100]; empty → 0. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(100, Math.max(0, p));
  const rank = Math.ceil((clamped / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index]!;
}
