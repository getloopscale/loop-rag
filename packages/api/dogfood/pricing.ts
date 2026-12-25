/**
 * r4-api-dogfood-live-foundation T1.1 — OpenAI pricing table + cost/percentile
 * helpers for the dogfood metrics ledger. Pure; no I/O.
 *
 * Pricing is USD per 1K tokens. SOURCE: openai.com/pricing, captured 2026-06-22 (gpt-6-luna: 2026-12-25).
 * These are ESTIMATES for the dogfood cost ledger — refresh when OpenAI prices
 * change. An unknown/stub model returns 0 cost (EC-2 — never NaN/throw).
 */
interface ModelPricing {
  readonly inPer1k: number;
  readonly outPer1k: number;
}

// Intra-module (F-wire-1): consumed only by `costUsd` below; not part of the
// public surface (drop-export keeps the module's API minimal).
const PRICING: Readonly<Record<string, ModelPricing>> = Object.freeze({
  'text-embedding-3-small': { inPer1k: 0.00002, outPer1k: 0 },
  'text-embedding-3-large': { inPer1k: 0.00013, outPer1k: 0 },
  'gpt-6-luna': { inPer1k: 0.0001, outPer1k: 0.0005 },
  'gpt-4o-mini': { inPer1k: 0.00015, outPer1k: 0.0006 },
  'gpt-4o': { inPer1k: 0.0025, outPer1k: 0.01 },
});

/** USD cost for the given token counts under `model`. Unknown model → 0 (EC-2). */
export function costUsd(tokensIn: number, tokensOut: number, model: string): number {
  const p = PRICING[model];
  if (p === undefined) return 0;
  return (tokensIn / 1000) * p.inPer1k + (tokensOut / 1000) * p.outPer1k;
}

/** Nearest-rank percentile. Empty → 0; single → that value. `p` in [0,100]. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[idx]!;
}
