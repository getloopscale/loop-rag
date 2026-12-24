/**
 * M10 T1.1: tests of the golden set contract.
 *
 * The central test here is `test_dataset_rejects_template_gold`: it is the **regression
 * test of #183**. Without it, nothing stops someone from committing a golden set
 * with `<replace-with-doc-id>` again and the eval running without measuring again, which is exactly how
 * the defect got here, crossing a milestone marked `[x]`.
 *
 * No mocks: these are pure functions over in-memory structures. Same discipline as the
 * `test_metrics.py` of llama-index, which the blueprint (Q1) confirmed to be mock-free.
 */
import { describe, expect, it } from 'vitest';

import {
  EvalDatasetError,
  countNoHitQueries,
  validateGoldenSet,
  type EvalGoldenSet,
} from './dataset.js';

/** Minimal and VALID golden set: the base each test degrades in one way. */
function makeSet(over: Partial<EvalGoldenSet> = {}): EvalGoldenSet {
  return {
    corpus: {
      'doc-1': { id: 'doc-1', title: 'Coleções', text: 'Uma coleção agrupa documentos.' },
      'doc-2': { id: 'doc-2', title: 'Ingestão', text: 'A ingestão divide o documento em chunks.' },
    },
    queries: [
      { id: 'q-1', question: 'O que é uma coleção?' },
      { id: 'q-2', question: 'Pergunta sem resposta no corpus' },
    ],
    qrels: {
      'q-1': { 'doc-1': 1 },
      // negative case declared EXPLICITLY, not by omission
      'q-2': {},
    },
    ...over,
  };
}

describe('golden set contract (M10 T1.1)', () => {
  it('test_accepts_valid_golden_set', () => {
    const set = makeSet();

    expect(validateGoldenSet(set)).toBe(set);
  });

  it('test_dataset_rejects_template_gold', () => {
    // Regression of #183: exactly the form that exists today in
    // `packages/core/eval/fixtures/labeled-corpus.json` (2 of 2 gold IDs).
    const set = makeSet({ qrels: { 'q-1': { '<replace-with-doc-id>': 1 }, 'q-2': {} } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    // The message must NAME the defect: a typed error with generic text forces
    // whoever gets it to go read the code to know what to do (`rules/error-handling.md § 2`).
    expect(() => validateGoldenSet(set)).toThrow(/template/u);
  });

  it('test_rejects_qrel_pointing_to_doc_outside_corpus', () => {
    const set = makeSet({ qrels: { 'q-1': { 'doc-inexistente': 1 }, 'q-2': {} } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    expect(() => validateGoldenSet(set)).toThrow(/doc-inexistente/u);
  });

  it('test_rejects_query_without_qrels_entry', () => {
    // A missing key is ambiguous between "I forgot to label it" and "it has no answer".
    // The contract requires the empty object for the second case.
    const set = makeSet({ qrels: { 'q-1': { 'doc-1': 1 } } });

    expect(() => validateGoldenSet(set)).toThrow(EvalDatasetError);
    expect(() => validateGoldenSet(set)).toThrow(/q-2/u);
  });

  it('test_negative_case_declared_with_empty_object_is_accepted_and_counted', () => {
    const set = makeSet();

    expect(() => validateGoldenSet(set)).not.toThrow();
    // The negative case is an EXPECTED result, not a failure (EC-6). Counting it separately is what
    // allows telling "retrieved nothing because there is nothing to retrieve" from "got it wrong".
    expect(countNoHitQueries(set)).toBe(1);
  });

  it('test_golden_set_without_negative_case_counts_zero', () => {
    const set = makeSet({
      queries: [{ id: 'q-1', question: 'O que é uma coleção?' }],
      qrels: { 'q-1': { 'doc-1': 1 } },
    });

    expect(countNoHitQueries(set)).toBe(0);
  });
});
