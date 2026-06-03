/**
 * EC-7 absorption: corpus fixture meta-test. Mirrors R1.1 F-tests-2
 * (dogfood-title-regex) protective pattern — defects in the fixture
 * (accidental duplicate string) would cause downstream separation gate
 * failures that LOOK like embedder defects but are actually fixture
 * defects. This test fails loudly upstream so the diagnosis is obvious.
 */

import { describe, expect, it } from 'vitest';

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('embedders fixtures (T2.1 EC-7)', () => {
  it('corpus.json has exactly 10 entries AND all are distinct', async () => {
    const raw = await readFile(join(HERE, 'fixtures', 'corpus.json'), 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    expect(Array.isArray(parsed)).toBe(true);
    const arr = parsed as string[];
    expect(arr).toHaveLength(10);
    expect(arr.every((s) => typeof s === 'string')).toBe(true);
    expect(new Set(arr).size).toBe(10);
  });

  it('corpus.json strings are all non-empty (defensive)', async () => {
    const raw = await readFile(join(HERE, 'fixtures', 'corpus.json'), 'utf-8');
    const arr = JSON.parse(raw) as string[];
    for (const s of arr) {
      expect(s.trim().length).toBeGreaterThan(0);
    }
  });
});
