import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { chunkDulce } from './build-dulce-corpus.js';

interface Corpus {
  documents: { id: string; text: string }[];
}
interface GlobalCase {
  id: string;
  question: string;
  stratum: string;
  gold_chunk_ids: string[];
}
interface GlobalDataset {
  k: number;
  corpus: string;
  cases: GlobalCase[];
}

const read = <T>(file: string): T =>
  JSON.parse(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')) as T;

describe('Operation Dulce global corpus + questions (v8 M0 T1.2)', () => {
  it('test_global_dataset_has_at_least_15_global_cases', () => {
    const ds = read<GlobalDataset>('./global-questions.json');
    expect(ds.cases.length).toBeGreaterThanOrEqual(15);
    for (const c of ds.cases) expect(c.stratum).toBe('global_sensemaking');
  });

  it('test_global_cases_have_no_gold', () => {
    const ds = read<GlobalDataset>('./global-questions.json');
    for (const c of ds.cases) expect(c.gold_chunk_ids.length).toBe(0);
  });

  it('test_dulce_corpus_docs_have_stable_unique_ids', () => {
    const corpus = read<Corpus>('./operation-dulce-corpus.json');
    expect(corpus.documents.length).toBeGreaterThan(0);
    const ids = corpus.documents.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of corpus.documents) {
      expect(d.id.length).toBeGreaterThan(0);
      expect(d.text.trim().length).toBeGreaterThan(0);
    }
  });

  it('test_chunker_is_deterministic_and_never_empty', () => {
    // The chunker over the read-only source yields the same coherent chunks each run.
    const a = chunkDulce();
    const b = chunkDulce();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.length).toBeGreaterThan(0);
    for (const d of a) expect(d.text.trim().length).toBeGreaterThan(0);
  });
});
