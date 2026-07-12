/**
 * ROADMAP-v5.md M3 (plan T1.1, ADR D2/D3) — pure GQSR + cost-per-1k-chunks math for the dogfood
 * evidence. GQSR (Global-Query Success Rate) is the v5 north-star: the fraction of GLOBAL/aggregative
 * queries answered with an ACCEPTED (provably-global, non-fallback) answer. cost-per-1k-chunks is the
 * satellite guardrail (flat-or-falling while GQSR rises). No I/O — unit-testable without a server.
 *
 * Honest note: given M2's NO-GO (the heuristic extractor forms no communities over the corpus),
 * `accepted` reads 0 and GQSR reads 0 today. That is the correct measurement of a not-yet-working
 * capability — a future functioning global-sensemaking moves it release-over-release.
 */

export interface Gqsr {
  /** accepted / global_queries, in [0,1]; 0 when there are no global queries (no divide-by-zero). */
  readonly gqsr: number;
  readonly gqsr_global_queries: number;
  readonly gqsr_accepted: number;
}

/** Compute GQSR from the counts a global-sensemaking scenario reports. */
export function computeGqsr(globalQueries: number, accepted: number): Gqsr {
  const g = Math.max(0, Math.trunc(globalQueries));
  const a = Math.max(0, Math.min(Math.trunc(accepted), g));
  return { gqsr: g === 0 ? 0 : a / g, gqsr_global_queries: g, gqsr_accepted: a };
}

/**
 * Cost per 1000 ingested chunks (the north-star satellite). `null` when nothing was ingested
 * (avoids a divide-by-zero + honestly signals "no denominator").
 */
export function costPer1kChunks(costUsd: number, chunksIngested: number): number | null {
  if (chunksIngested <= 0) return null;
  return costUsd / (chunksIngested / 1000);
}
