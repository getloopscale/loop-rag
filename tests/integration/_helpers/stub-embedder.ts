import { createHash } from 'node:crypto';

/**
 * Deterministic 1536-dim stub embedder. Same input → same vector.
 * SHA-256 of input is expanded across 1536 dimensions; L2-normalized for
 * stable cosine similarity. Sub-millisecond. No external dependency.
 */
const DIM = 1536;

export function stubEmbed(text: string): number[] {
  const seedBytes: number[] = [];
  let counter = 0;
  while (seedBytes.length < DIM * 4) {
    const digest = createHash('sha256').update(`${counter}:${text}`).digest();
    for (const b of digest) seedBytes.push(b);
    counter++;
  }
  const raw: number[] = new Array(DIM);
  for (let i = 0; i < DIM; i++) {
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

export const STUB_DIM = DIM;
