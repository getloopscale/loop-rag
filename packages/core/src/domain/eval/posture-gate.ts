/**
 * ROADMAP-v8 M6 T1.1 — the pure per-collection posture gate.
 *
 * v7-M7 STAYed on the small corpus (gold recall_at_k: vector beat router-global). M2 measured a
 * positive global-advantage on the gold-free community-hit PROXY at scale (advantage > 0 at every
 * tested size; crossover T=null = "global already ahead"). But the proxy is COVERAGE, not answer
 * quality (M5), and it CONTRADICTS the v7-M7 gold recall — so per ADR 0006 the relax is additionally
 * gated on M8's answer-quality validation.
 *
 * This gate encodes that fail-closed rule in one pure place (DIP, `architecture.md § 2`): a collection
 * auto-selects `global` ONLY when its size clears the M2 threshold AND its measured global-advantage is
 * positive AND M8 has confirmed answer-quality does not contradict the proxy. `answerQualityConfirmed`
 * is `false` until M8 runs, so today EVERY collection STAYs — the production `strategy:'global'` default
 * is unchanged (ADR-M6-1, mirroring the M5 STAY_LEVEL_0 precedent). No I/O, deterministic, never throws.
 */
export type PostureVerdict = 'RELAX' | 'STAY';

export interface PostureGateInput {
  /** Documents in the collection. */
  readonly collectionSize: number;
  /** The measured community-hit global advantage (router-global − vector) at ~this scale (M2). */
  readonly globalAdvantage: number;
  /** The M2 crossover threshold T (docs). `null` = "global already ahead" at every tested size. */
  readonly threshold: number | null;
  /** The M8 precondition: does at-scale answer-quality NOT contradict the proxy? `false` until M8 runs. */
  readonly answerQualityConfirmed: boolean;
}

export interface PostureGateResult {
  /** Fail-closed: true ONLY when the size gate, the advantage gate, AND the M8 gate all hold. */
  readonly autoSelectGlobal: boolean;
  readonly verdict: PostureVerdict;
  /** Honest human-readable reason naming the first unmet condition (or the RELAX rationale). */
  readonly reason: string;
}

/**
 * Compute the fail-closed posture decision for ONE collection. Any unmet condition ⇒ STAY.
 * The size gate: a finite `threshold` requires `collectionSize >= threshold`; a `null` threshold
 * ("global already ahead", M2) requires only a non-empty collection (`collectionSize > 0`).
 */
export function computePostureGate(input: PostureGateInput): PostureGateResult {
  const { collectionSize, globalAdvantage, threshold, answerQualityConfirmed } = input;
  const sizeGate = threshold === null ? collectionSize > 0 : collectionSize >= threshold;

  const stay = (reason: string): PostureGateResult => ({ autoSelectGlobal: false, verdict: 'STAY', reason });

  if (!sizeGate) {
    return stay(
      threshold === null
        ? `STAY — empty collection (size ${collectionSize}); the null "global already ahead" threshold still needs a non-empty collection`
        : `STAY — collection size ${collectionSize} < threshold ${threshold} (fail-closed on size)`,
    );
  }
  if (globalAdvantage <= 0) {
    return stay(`STAY — measured global-advantage ${globalAdvantage} is not positive (fail-closed on advantage)`);
  }
  if (!answerQualityConfirmed) {
    return stay(
      'STAY — M8 answer-quality NOT yet confirmed; the community-hit proxy is coverage-not-quality and contradicts the v7-M7 gold recall (fail-closed pending M8, ADR-M6-1)',
    );
  }
  return {
    autoSelectGlobal: true,
    verdict: 'RELAX',
    reason: `RELAX — size ${collectionSize} clears the threshold, advantage ${globalAdvantage} > 0, and M8 confirmed answer-quality does not contradict the proxy`,
  };
}
