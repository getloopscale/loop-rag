/**
 * Dogfood gate for R1.3 — exercises the slice-level Goal SMART metric
 * `embeddings_determinism_and_separation` defined in plan
 * .claude/knowledge-base/plans/r1-3-embedders-plan.md v1.1.
 *
 * The aggregate value is 1 IFF BOTH stub gates pass:
 *  - cosine_self_similarity == 1.0 for every corpus entry
 *  - pairwise_max_cosine between distinct corpus entries < 0.95
 *
 * The openai-provider tests gate on OPENAI_API_KEY presence and report
 * `openai_skipped=true` when absent — they augment the observable suite
 * but do NOT block the aggregate (the gate must hold against the
 * deterministic, offline stub for CI to ratchet).
 *
 * Each named scenario maps to one observable in scripts/dogfood-embeddings.sh.
 */

import { describe, expect, it } from 'vitest';

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createStubEmbedder } from '../../../src/domain/embedders/stub-embedder.js';
import { createOpenAIEmbedder } from '../../../src/domain/embedders/openai-embedder.js';
import { HOSTED_SELF_COSINE_FLOOR } from '../_helpers/hosted-embedding.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(HERE, 'fixtures', 'corpus.json');

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

function norm(a: number[]): number {
  return Math.sqrt(a.reduce((acc, x) => acc + x * x, 0));
}

function cosine(a: number[], b: number[]): number {
  return dot(a, b) / (norm(a) * norm(b));
}

async function loadCorpus(): Promise<string[]> {
  const raw = await readFile(CORPUS_PATH, 'utf-8');
  return JSON.parse(raw) as string[];
}

describe('dogfood gate: stub (T5.1)', () => {
  it('dogfood gate stub cosine_self_similarity == 1.0 for full corpus', async () => {
    const e = createStubEmbedder();
    const corpus = await loadCorpus();
    for (const text of corpus) {
      const v1 = await e.embed(text);
      const v2 = await e.embed(text);
      expect(cosine(v1, v2)).toBeCloseTo(1.0, 9);
    }
  });

  it('dogfood gate stub pairwise_max_cosine_between_distinct_inputs < 0.95', async () => {
    const e = createStubEmbedder();
    const corpus = await loadCorpus();
    const vectors = await Promise.all(corpus.map((t) => e.embed(t)));
    let maxCos = -Infinity;
    for (let i = 0; i < vectors.length; i++) {
      for (let j = i + 1; j < vectors.length; j++) {
        maxCos = Math.max(maxCos, cosine(vectors[i]!, vectors[j]!));
      }
    }
    expect(maxCos).toBeLessThan(0.95);
  });
});

describe('dogfood gate: openai (gated)', () => {
  it.skipIf(!process.env['OPENAI_API_KEY'])(
    'dogfood gate openai cosine_self_similarity >= hosted floor and nearest to itself for full corpus',
    async () => {
      // A hosted provider is not bitwise deterministic, so the bound is the hosted floor
      // (see _helpers/hosted-embedding.ts, #316), and each re-embedding must still be
      // closer to its own first embedding than to any other corpus entry.
      const e = createOpenAIEmbedder({ model: 'text-embedding-3-small' });
      const corpus = await loadCorpus();
      const first: number[][] = [];
      const second: number[][] = [];
      for (const text of corpus) {
        first.push(await e.embed(text));
        second.push(await e.embed(text));
      }
      for (let i = 0; i < corpus.length; i++) {
        const self = cosine(first[i]!, second[i]!);
        expect(self, `corpus[${i}]`).toBeGreaterThanOrEqual(HOSTED_SELF_COSINE_FLOOR);
        for (let j = 0; j < corpus.length; j++) {
          if (j === i) continue;
          expect(cosine(first[j]!, second[i]!), `corpus[${i}] vs corpus[${j}]`).toBeLessThan(self);
        }
      }
      e.dispose?.();
    },
    120000,
  );

  it.skipIf(!process.env['OPENAI_API_KEY'])(
    'dogfood gate openai pairwise_max_cosine_between_distinct_inputs < 0.95',
    async () => {
      const e = createOpenAIEmbedder({ model: 'text-embedding-3-small' });
      const corpus = await loadCorpus();
      const vectors = await Promise.all(corpus.map((t) => e.embed(t)));
      let maxCos = -Infinity;
      for (let i = 0; i < vectors.length; i++) {
        for (let j = i + 1; j < vectors.length; j++) {
          maxCos = Math.max(maxCos, cosine(vectors[i]!, vectors[j]!));
        }
      }
      expect(maxCos).toBeLessThan(0.95);
      e.dispose?.();
    },
    120000,
  );
});
