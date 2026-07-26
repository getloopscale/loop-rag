import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildSlice } from './build-2wiki-slice.js';

// The 2WikiMultihopQA corpus is a CLONED REFERENCE (`knowledge-base/references/hipporag`),
// not repo content — `git ls-files` returns nothing for it, and the clones are
// shallow/blob-filtered. So the file is present on a developer machine that ran the
// reference clone and absent on a fresh CI checkout, where `buildSlice` threw
// `ENOENT … 2wikimultihopqa_corpus.json` and failed `pnpm -r test`.
// Same idiom the repo already uses for the real-PDF fixture in
// `tests/integration/loaders/pdf-layout.integration.test.ts:17`.
const CORPUS_PATH = fileURLToPath(
  new URL(
    '../../../../../.claude/knowledge-base/references/hipporag/reproduce/dataset/2wikimultihopqa_corpus.json',
    import.meta.url,
  ),
);
const hasCorpus = existsSync(CORPUS_PATH);

describe.skipIf(!hasCorpus)('build-2wiki-slice (v8 M0 T1.1 — deterministic factoid slice builder)', () => {
  it('test_builder_every_gold_id_resolves_to_a_corpus_doc', () => {
    const { corpus, dataset } = buildSlice(42, 400);
    const corpusIds = new Set(corpus.documents.map((d) => d.id));
    for (const c of dataset.cases) {
      expect(c.gold_chunk_ids.length).toBeGreaterThan(0);
      for (const gid of c.gold_chunk_ids) {
        expect(corpusIds.has(gid)).toBe(true);
      }
    }
  });

  it('test_builder_labels_strata_local_fact_and_multi_hop', () => {
    const { dataset } = buildSlice(42, 400);
    expect(dataset.cases.length).toBeGreaterThan(0);
    for (const c of dataset.cases) {
      expect(['local_fact', 'multi_hop']).toContain(c.stratum);
    }
    // Both strata should appear in a slice this size (2Wiki has compositional + others).
    const strata = new Set(dataset.cases.map((c) => c.stratum));
    expect(strata.has('multi_hop')).toBe(true);
    expect(strata.has('local_fact')).toBe(true);
  });

  it('test_builder_is_deterministic_for_a_fixed_seed', () => {
    const a = buildSlice(42, 400);
    const b = buildSlice(42, 400);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('test_builder_mints_one_id_per_unique_title', () => {
    const { corpus } = buildSlice(42, 400);
    const ids = corpus.documents.map((d) => d.id);
    const titles = corpus.documents.map((d) => d.text.split('\n')[0]);
    // No duplicate ids, and one id per unique title (no ambiguous gold mapping, EC-3).
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(titles).size).toBe(titles.length);
  });
});
