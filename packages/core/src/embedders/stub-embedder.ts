/**
 * Deterministic SHA-256-seeded stub embedder for CI / tests / R1.4 retrieval
 * gate validation without external dependencies.
 *
 * Per plan r1-3-embedders v1.1 ADR D1. Promotes R0.3 `tests/integration/
 * _helpers/stub-embedder.ts` helper to a public factory returning the
 * `Embedder` interface. The legacy 1536-dim `stubEmbed(text)` and
 * `STUB_DIM` constant are preserved as named exports so existing R0.3
 * consumers (factories.ts + retrieval.test.ts) work unchanged.
 *
 * Algorithm: counter-prefixed SHA-256 of input is expanded across `dim * 4`
 * bytes, packed into uint32, normalized to [-0.5, 0.5), then L2-normalized
 * so cosine similarity is well-defined and self-similarity == 1.0 exactly.
 */

import { createHash } from 'node:crypto';

import type { Embedder } from './types.js';
import { EmbedderError } from './types.js';

/** Default dimensionality — matches R0.2 schema `vector(1536)`. */
export const STUB_DIM = 1536;

export interface StubEmbedderOptions {
  /** Vector length. Default 1536 (R0.2 schema match). Must be a positive
   * integer (EC-3 absorbed: NaN, Infinity, and non-integer fractions like
   * 0.5 all bypassed the prior `<= 0` guard — `Number.isInteger` excludes
   * them, and the explicit positivity check covers `0` and negatives). */
  dimensions?: number;
}

/** Internal: build a deterministic vector of arbitrary dimensionality. */
function seededVector(text: string, dim: number): number[] {
  const seedBytes: number[] = [];
  let counter = 0;
  while (seedBytes.length < dim * 4) {
    const digest = createHash('sha256').update(`${counter}:${text}`).digest();
    for (const b of digest) seedBytes.push(b);
    counter++;
  }
  const raw: number[] = new Array<number>(dim);
  for (let i = 0; i < dim; i++) {
    const offset = i * 4;
    const u32 =
      (seedBytes[offset]! << 24) |
      (seedBytes[offset + 1]! << 16) |
      (seedBytes[offset + 2]! << 8) |
      seedBytes[offset + 3]!;
    raw[i] = ((u32 >>> 0) / 0xffffffff) - 0.5;
  }
  let normSq = 0;
  for (const v of raw) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  return raw.map((v) => v / norm);
}

/** Public 1536-dim helper preserved for R0.3 backward compat. New code
 * SHOULD use `createStubEmbedder()` returning the `Embedder` interface. */
export function stubEmbed(text: string): number[] {
  return seededVector(text, STUB_DIM);
}

/** Build a deterministic `Embedder` that emits SHA-256-seeded vectors.
 * Same text → same vector. Cosine self-similarity is exactly 1.0. */
export function createStubEmbedder(opts: StubEmbedderOptions = {}): Embedder {
  const dimensions = opts.dimensions ?? STUB_DIM;
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new EmbedderError(
      'dimensions must be a positive integer',
      null,
      { dimensions },
    );
  }
  return {
    // R1.5.x F-arch-1 fix (ADR D1): expose provider + model identity at
    // the interface boundary so the R1.5 pipeline can persist real labels
    // into embeddings.provider + embeddings.model. Stub has no underlying
    // model — both values are the literal 'stub' (honest tag).
    provider: 'stub' as const,
    model: 'stub',
    embed(text) {
      // Interface returns `Promise<number[]>`; this impl is synchronous
      // (pure hash + arithmetic) so we lift the result into a resolved
      // Promise rather than declare an `async` body without `await`.
      return Promise.resolve(seededVector(text, dimensions));
    },
    embedBatch(texts) {
      return Promise.resolve(texts.map((t) => seededVector(t, dimensions)));
    },
  };
}
