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

import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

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

  it('T0.3 oversized_txt_exists_and_exceeds_safety_margin', async () => {
    // R1.4.x T0.3 (EC-3): the oversized.txt fixture must exist on disk AND
    // tokenize to >= 9000 tokens (cl100k_base). The 9000-token safety margin
    // — not the literal 8191 hard limit — protects against tiktoken BPE drift
    // across versions and content variations that could otherwise produce
    // intermittent flakes near the boundary. Regenerate via
    // `node scripts/generate-oversized-fixture.mjs` if this assertion fails.
    const content = await readFile(join(HERE, 'fixtures', 'oversized.txt'), 'utf-8');
    expect(content.length).toBeGreaterThan(0);
    const tokenizer = createTiktokenTokenizer({ encoding: 'cl100k_base' });
    try {
      const tokens = tokenizer.encode(content);
      expect(tokens.length).toBeGreaterThanOrEqual(9000);
    } finally {
      tokenizer.dispose?.();
    }
    recordScenarioPass(
      SCENARIO_TITLES.T0_3_oversized_txt_exists_and_exceeds_safety_margin,
    );
  });
});
