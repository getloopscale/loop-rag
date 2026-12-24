/**
 * M10 T1.2: tests of the golden set loader.
 *
 * They run **without Postgres and without a key**: they use `tempfile` to build golden sets
 * on disk, the same mechanism as lightrag's `test_evaluation_offline_retrieval_check.py`,
 * which the blueprint (Q2) identified as the way to cover this boundary offline.
 *
 * The boundary covered here is the one no metric test covers: **read from disk and
 * reject what is no good before measuring**.
 */
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { EvalDatasetError } from '../../src/domain/eval/dataset.js';
import {
  corpusIdFromDocumentId,
  evalDocumentId,
  loadGoldenSet,
} from '../../eval/dataset-loader.js';

const dirs: string[] = [];

function makeDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'eval-golden-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), JSON.stringify(body));
  }
  return dir;
}

const CORPUS = { 'doc-1': { id: 'doc-1', title: 'T', text: 'Uma coleção agrupa documentos.' } };
const QUERIES = [{ id: 'q-1', question: 'O que é uma coleção?' }];
const QRELS = { 'q-1': { 'doc-1': 1 } };

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('golden set loader (M10 T1.2)', () => {
  it('test_loads_valid_golden_set_from_disk', () => {
    const dir = makeDir({ 'corpus.json': CORPUS, 'queries.json': QUERIES, 'qrels.json': QRELS });

    const set = loadGoldenSet(dir);

    expect(Object.keys(set.corpus)).toEqual(['doc-1']);
    expect(set.queries).toHaveLength(1);
  });

  it('test_fails_clearly_when_one_of_the_three_files_is_missing', () => {
    // Only two of the three: the most likely failure mode of all, and the one a raw ENOENT
    // makes expensive to diagnose.
    const dir = makeDir({ 'corpus.json': CORPUS, 'queries.json': QUERIES });

    expect(() => loadGoldenSet(dir)).toThrow(EvalDatasetError);
    expect(() => loadGoldenSet(dir)).toThrow(/qrels\.json/u);
  });

  it('test_fails_clearly_when_json_is_invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-golden-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'corpus.json'), '{ isto não é json');

    expect(() => loadGoldenSet(dir)).toThrow(EvalDatasetError);
    expect(() => loadGoldenSet(dir)).toThrow(/is not valid JSON/u);
  });

  it('test_loader_validates_and_rejects_templated_gold', () => {
    // Validation cannot be separated from loading: letting it through here would push the
    // defect of #183 into the middle of the run, where it becomes a wrong recall@k.
    const dir = makeDir({
      'corpus.json': CORPUS,
      'queries.json': QUERIES,
      'qrels.json': { 'q-1': { '<replace-with-doc-id>': 1 } },
    });

    expect(() => loadGoldenSet(dir)).toThrow(/template/u);
  });

  it('test_loads_the_versioned_golden_set_of_the_repository', () => {
    // Guard against the fixture itself rotting: if someone edits `eval/fixtures/v1/`
    // and breaks the contract, this test fails on the PR and not on the day of the eval.
    const set = loadGoldenSet(join(__dirname, '..', '..', 'eval', 'fixtures', 'v1'));

    expect(Object.keys(set.corpus).length).toBeGreaterThanOrEqual(20);
    expect(set.queries.length).toBeGreaterThanOrEqual(20);
  });

  it('test_document_id_is_deterministic_and_reversible', () => {
    const a = evalDocumentId('v1', 'readme-03');
    const b = evalDocumentId('v1', 'readme-03');

    // Deterministic: this is what makes ingestion idempotent by construction (EC-3),
    // instead of idempotent by promise.
    expect(a).toBe(b);
    expect(a).toBe('eval:v1:readme-03');
    // Reversible: the retrieval result has to get back to the corpus id to be
    // scored against the qrels. It is the `metadata.doc_id` of beir.py:72.
    expect(corpusIdFromDocumentId(a)).toBe('readme-03');
  });

  it('test_document_id_of_another_namespace_is_not_mistaken_for_corpus', () => {
    // Negative case: an id that does not belong to the eval must not be read as if it did.
    expect(corpusIdFromDocumentId('doc_abc123')).toBeUndefined();
  });
});
