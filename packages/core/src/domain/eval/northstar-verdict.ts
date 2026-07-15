/**
 * ROADMAP-v8 M8 T1.1 — the pure north-star verdict.
 *
 * The v8 root question: does router-auto-selected `global_sensemaking` beat vector AT SCALE? The evidence
 * disagrees across metrics — on the gold-free community-hit PROXY global's advantage GROWS with corpus size
 * (M2: slope>0, positive at every tested size), but the only gold-based signal (v7-M7 recall_at_k) FAVORS
 * vector, the proxy is coverage-not-quality (M5), and the decisive answer-quality-at-scale measurement has
 * not produced a definitive result. Per ADR 0006 (CONDITIONAL GO) the honest verdict is THREE-way:
 *
 *   - MET          — answer-quality confirmed AND the proxy is positive AND gold favors global.
 *   - FALSIFIED    — the proxy declines with scale AND is not positive AND gold favors vector (clear NO-GO).
 *   - INCONCLUSIVE — the proxy supports global at scale but the gold/answer-quality signal does NOT confirm
 *                    it → production stays vector/opt-in (the ADR 0006 CONDITIONAL-GO outcome, the v8 case).
 *
 * Pure, deterministic, never throws. Production changes ONLY on MET (never on the proxy alone — Rule 4).
 */
export type NorthStarVerdict = 'NORTH_STAR_MET' | 'NORTH_STAR_FALSIFIED' | 'NORTH_STAR_INCONCLUSIVE';

export interface NorthStarInputs {
  /** M2 scale-law fitted slope of advantage-vs-ln(size). > 0 = advantage grows with corpus size. */
  readonly scaleSlope: number;
  /** M2: is the measured community-hit advantage positive across the tested range? */
  readonly scaleAdvantagePositive: boolean;
  /** v7-M7 gold recall_at_k on global_sensemaking — router-auto-selected global. */
  readonly goldRouterGs: number;
  /** v7-M7 gold recall_at_k on global_sensemaking — always-vector. */
  readonly goldVectorGs: number;
  /** The decisive gate: has an at-scale answer-quality eval confirmed (not contradicted) the proxy? */
  readonly answerQualityConfirmed: boolean;
}

export interface NorthStarResult {
  readonly verdict: NorthStarVerdict;
  /** M2 proxy signal: advantage grows with scale (slope > 0). */
  readonly proxyGrowsWithScale: boolean;
  /** v7-M7 gold signal: vector out-recalls router-global. */
  readonly goldFavorsVector: boolean;
  /** Does this verdict change the production `strategy:'global'` default? Only MET does. */
  readonly productionChanged: boolean;
  readonly reason: string;
}

/** Compute the three-way north-star verdict from the committed v8 evidence. */
export function computeNorthStarVerdict(input: NorthStarInputs): NorthStarResult {
  const proxyGrowsWithScale = input.scaleSlope > 0;
  const goldFavorsVector = input.goldVectorGs > input.goldRouterGs;

  // MET: the decisive answer-quality gate confirms AND the proxy is positive AND gold favors global.
  if (input.answerQualityConfirmed && input.scaleAdvantagePositive && !goldFavorsVector) {
    return {
      verdict: 'NORTH_STAR_MET',
      proxyGrowsWithScale,
      goldFavorsVector,
      productionChanged: true,
      reason:
        'MET — at-scale answer-quality confirmed, the community-hit advantage is positive, and gold recall favors global. Production may relax per-collection (M6 gate).',
    };
  }

  // FALSIFIED: a clear NO-GO — the proxy declines AND is not positive AND gold favors vector.
  if (input.scaleSlope <= 0 && !input.scaleAdvantagePositive && goldFavorsVector) {
    return {
      verdict: 'NORTH_STAR_FALSIFIED',
      proxyGrowsWithScale,
      goldFavorsVector,
      productionChanged: false,
      reason:
        'FALSIFIED — the community-hit advantage does not grow with scale AND gold recall favors vector: global does not beat vector at scale. Production unchanged; recommend the v9 pivot (FUNDAMENTAL_RETHINK).',
    };
  }

  // INCONCLUSIVE: the honest CONDITIONAL-GO outcome — the proxy supports global at scale (advantage grows /
  // is positive) but the gold / answer-quality signal does NOT confirm it. Production stays vector/opt-in.
  // The reason branches on the ACTUAL state so it never asserts "answer-quality not yet confirmed" when it
  // WAS confirmed but gold still favors vector (narrative-vs-state faithfulness — the M5 DEBT-2 lesson).
  const unresolvedClause = input.answerQualityConfirmed
    ? 'at-scale answer-quality was confirmed but the gold recall_at_k still favors vector (v7-M7), so global is not shown to beat vector'
    : 'the gold recall_at_k favors vector (v7-M7) AND at-scale answer-quality is not yet confirmed';
  return {
    verdict: 'NORTH_STAR_INCONCLUSIVE',
    proxyGrowsWithScale,
    goldFavorsVector,
    productionChanged: false,
    reason:
      `INCONCLUSIVE — the gold-free community-hit proxy supports global at scale (advantage grows with corpus size) but it is coverage-not-quality (M5) AND ${unresolvedClause}: the core "global beats vector on answer quality at true scale" question is unresolved. Production \`strategy:'global'\` stays UNCHANGED (STAY); the shipped v8 capability is scale observability + the fail-closed per-collection relax gate, ready to relax once answer-quality confirms. A definitive answer-quality-at-scale eval is the v9 follow-up.`,
  };
}
