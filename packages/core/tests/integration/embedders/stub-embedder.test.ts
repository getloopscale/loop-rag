import { describe, expect, it } from 'vitest';

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STUB_DIM,
  createStubEmbedder,
  stubEmbed,
} from '../../../src/domain/embedders/stub-embedder.js';
import { EmbedderError } from '../../../src/domain/embedders/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(HERE, 'fixtures', 'corpus.json');

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function cosine(a: number[], b: number[]): number {
  // Vectors are L2-normalized in the stub impl, so cosine === dot.
  return dot(a, b);
}

describe('createStubEmbedder (T2.1)', () => {
  it('is deterministic — same text returns identical vector (cosine == 1.0)', async () => {
    const e = createStubEmbedder();
    const v1 = await e.embed('hello world');
    const v2 = await e.embed('hello world');
    expect(v1).toEqual(v2);
    expect(cosine(v1, v2)).toBeCloseTo(1.0, 9);
  });

  it('separates distinct inputs — pairwise max cosine < 0.95 on 10-string corpus', async () => {
    const raw = await readFile(CORPUS_PATH, 'utf-8');
    const corpus = JSON.parse(raw) as string[];
    const e = createStubEmbedder();
    const vectors = await Promise.all(corpus.map((t) => e.embed(t)));
    let maxCos = -Infinity;
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        maxCos = Math.max(maxCos, cosine(vectors[i]!, vectors[j]!));
      }
    }
    expect(maxCos).toBeLessThan(0.95);
  });

  it('exposes provider="stub" + model="stub" per R1.5.x F-arch-1 contract', () => {
    const e = createStubEmbedder();
    expect(e.provider).toBe('stub');
    expect(e.model).toBe('stub');
  });

  it('default dimension is 1536 (R0.2 schema match)', async () => {
    const e = createStubEmbedder();
    const v = await e.embed('x');
    expect(v).toHaveLength(1536);
    expect(STUB_DIM).toBe(1536);
  });

  it('dimension override supported (384)', async () => {
    const e = createStubEmbedder({ dimensions: 384 });
    const v = await e.embed('x');
    expect(v).toHaveLength(384);
  });

  it('L2-normalized: ||v|| ≈ 1.0', async () => {
    const e = createStubEmbedder();
    const v = await e.embed('any text');
    const norm = Math.sqrt(v.reduce((acc, x) => acc + x * x, 0));
    expect(Math.abs(norm - 1.0)).toBeLessThan(1e-9);
  });

  it('embedBatch returns an array of vectors (one per input)', async () => {
    const e = createStubEmbedder();
    const vs = await e.embedBatch(['a', 'b', 'c']);
    expect(vs).toHaveLength(3);
    for (const v of vs) expect(v).toHaveLength(1536);
  });

  it('embedBatch on empty input returns empty array', async () => {
    const e = createStubEmbedder();
    const vs = await e.embedBatch([]);
    expect(vs).toEqual([]);
  });

  it('rejects dim = 0 with EmbedderError', () => {
    expect(() => createStubEmbedder({ dimensions: 0 })).toThrow(EmbedderError);
  });

  it('EC-3: rejects NaN dim with EmbedderError (not RangeError)', () => {
    try {
      createStubEmbedder({ dimensions: Number.NaN });
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(EmbedderError);
      expect((err as EmbedderError).context).toEqual({ dimensions: Number.NaN });
    }
  });

  it('EC-3: rejects Infinity dim with EmbedderError (not RangeError)', () => {
    expect(() =>
      createStubEmbedder({ dimensions: Number.POSITIVE_INFINITY }),
    ).toThrow(EmbedderError);
  });

  it('EC-3: rejects non-integer (0.5) dim with EmbedderError', () => {
    expect(() => createStubEmbedder({ dimensions: 0.5 })).toThrow(EmbedderError);
  });

  it('backward compat: stubEmbed named export remains importable + 1536-dim', () => {
    const v = stubEmbed('legacy caller');
    expect(v).toHaveLength(1536);
  });

  it('backward compat: helper re-export at tests/integration/_helpers preserves stubEmbed', async () => {
    const helper = await import('../_helpers/stub-embedder.js');
    expect(typeof helper.stubEmbed).toBe('function');
    expect(helper.STUB_DIM).toBe(1536);
    expect(helper.stubEmbed('same input')).toEqual(stubEmbed('same input'));
  });
});
