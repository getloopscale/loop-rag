/**
 * EC-7 absorption pattern carried over from R1.3: meta-test that the
 * seed-corpus fixture stays well-formed. R1.1 F-tests-2 protective
 * pattern — a fixture defect (accidental duplicate fact, missing
 * expected_query field) would cause downstream gate failures that
 * LOOK like retriever defects but are actually fixture defects.
 * This test fails loudly upstream so the diagnosis is obvious.
 */

import { describe, expect, it } from 'vitest';

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

interface CorpusEntry {
  fact: string;
  metadata: Record<string, unknown>;
  expected_query: string;
}

describe('retrievers fixtures (T4.1)', () => {
  it('seed-corpus.json has exactly 10 entries AND all facts distinct', async () => {
    const raw = await readFile(join(HERE, 'fixtures', 'seed-corpus.json'), 'utf-8');
    const parsed = JSON.parse(raw) as CorpusEntry[];
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(10);
    const facts = parsed.map((e) => e.fact);
    expect(new Set(facts).size).toBe(10);
  });

  it('each seed-corpus entry has fact + metadata + expected_query', async () => {
    const raw = await readFile(join(HERE, 'fixtures', 'seed-corpus.json'), 'utf-8');
    const parsed = JSON.parse(raw) as CorpusEntry[];
    for (const entry of parsed) {
      expect(typeof entry.fact).toBe('string');
      expect(entry.fact.trim().length).toBeGreaterThan(0);
      expect(typeof entry.metadata).toBe('object');
      expect(entry.metadata).not.toBeNull();
      expect(typeof entry.expected_query).toBe('string');
      expect(entry.expected_query.trim().length).toBeGreaterThan(0);
      expect(entry.expected_query).not.toBe(entry.fact);
    }
  });

  it('expected_query values are distinct (no collisions)', async () => {
    const raw = await readFile(join(HERE, 'fixtures', 'seed-corpus.json'), 'utf-8');
    const parsed = JSON.parse(raw) as CorpusEntry[];
    const queries = parsed.map((e) => e.expected_query);
    expect(new Set(queries).size).toBe(parsed.length);
  });
});
