/**
 * Self-similarity bound for embeddings returned by a hosted provider (issue #316).
 *
 * Embedding the same text twice through the OpenAI API does not return bitwise equal vectors.
 * Run 48867571026 measured a cosine of 0.99962 (1 - cos = 3.8e-4) for identical input, which
 * failed the old `toBeCloseTo(1.0, 5)` bound (|diff| < 5e-6).
 *
 * Where the number comes from:
 * - float32 is not the cause. Rounding each component of a unit vector to float32 changes it
 *   by at most 2^-24 relative (about 6e-8), which moves the cosine of two such vectors by
 *   about 1e-7. A deterministic float32 service would pass the 5-decimal bound.
 * - The drift is the provider's: the same request can run in a different batch or kernel
 *   order on the server and come back with slightly different components.
 * - The floor allows 1 - cos up to 1e-3, 2.6 times the worst drift observed so far, and stays
 *   far from the 0.95 ceiling the dogfood gate asserts for distinct inputs. A real regression
 *   (wrong text sent, truncated input, vectors mixed between requests) lands near or below
 *   that ceiling, not in the last 0.1 %.
 *
 * Deterministic embedders (stub, local) keep their exact bounds; this applies only to a
 * hosted provider.
 */
export const HOSTED_SELF_COSINE_FLOOR = 0.999;

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
