import { describe, expect, it } from 'vitest';

import { createStubGrader } from '../graders/stub-grader.js';
import { runEvaluation } from './evaluator.js';
import type { EvalConfig, EvalDataset } from './types.js';
import type { ScoredChunk } from '../../contract/chunk/scored-chunk.js';

function chunk(id: string, document_id = `doc_${id}`): ScoredChunk {
  return {
    id,
    text: `text of ${id}`,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id,
    document_name: 'sample.txt',
    document_metadata: {},
    links: {},
  };
}

const dataset: EvalDataset = {
  k: 3,
  cases: [
    { id: 'c1', question: 'q1', gold_chunk_ids: ['a'] },
    { id: 'c2', question: 'q2', gold_chunk_ids: ['b'] },
  ],
};

/** A clock that ticks +10ms per call, for deterministic latency. */
function fakeClock(): () => number {
  let t = 1000;
  return () => {
    const v = t;
    t += 10;
    return v;
  };
}

describe('runEvaluation (M2)', () => {
  it('test_recall_and_mrr_per_config', async () => {
    const hits: EvalConfig = { name: 'hits', retrieve: (q) => Promise.resolve([chunk(q === 'q1' ? 'a' : 'b')]) };
    const misses: EvalConfig = { name: 'misses', retrieve: () => Promise.resolve([chunk('z')]) };

    const report = await runEvaluation(dataset, [hits, misses], { now: fakeClock() });

    expect(report.k).toBe(3);
    expect(report.configs['hits']!.recall_at_k).toBe(1); // both cases hit gold
    expect(report.configs['hits']!.mrr).toBe(1); // gold at rank 1
    expect(report.configs['misses']!.recall_at_k).toBe(0);
    expect(report.configs['misses']!.mrr).toBe(0);
    expect(report.configs['hits']!.faithfulness).toBeNull(); // no answer fn
  });

  it('test_faithfulness_when_answer_and_grader_present', async () => {
    const cfg: EvalConfig = {
      name: 'answered',
      retrieve: (q) => Promise.resolve([chunk(q === 'q1' ? 'a' : 'b')]),
      answer: (q) => Promise.resolve({ answer: `ans ${q}`, chunks: [chunk('a')] }),
    };
    const report = await runEvaluation(dataset, [cfg], {
      grader: createStubGrader({ grounded: true }),
      now: fakeClock(),
    });
    expect(report.configs['answered']!.faithfulness).toBe(1);
  });

  it('test_per_case_failsoft_excludes_errored_from_means (EC-1)', async () => {
    const flaky: EvalConfig = {
      name: 'flaky',
      retrieve: (q) => (q === 'q1' ? Promise.resolve([chunk('a')]) : Promise.reject(new Error('boom'))),
    };
    const report = await runEvaluation(dataset, [flaky], { now: fakeClock() });
    expect(report.configs['flaky']!.errored).toBe(1);
    expect(report.configs['flaky']!.cases).toBe(2);
    expect(report.configs['flaky']!.recall_at_k).toBe(1); // only the surviving c1 counted
  });

  it('test_all_errored_reports_zero_not_nan (EC-1)', async () => {
    const dead: EvalConfig = { name: 'dead', retrieve: () => Promise.reject(new Error('boom')) };
    const report = await runEvaluation(dataset, [dead], { now: fakeClock() });
    expect(report.configs['dead']!.errored).toBe(2);
    expect(report.configs['dead']!.recall_at_k).toBe(0);
    expect(Number.isNaN(report.configs['dead']!.recall_at_k)).toBe(false);
    expect(report.configs['dead']!.mrr).toBe(0);
  });

  it('test_matchOn_document_id', async () => {
    const ds: EvalDataset = { k: 3, cases: [{ id: 'c1', question: 'q1', gold_chunk_ids: ['doc_gold'] }] };
    const cfg: EvalConfig = { name: 'docmatch', retrieve: () => Promise.resolve([chunk('x', 'doc_gold')]) };
    const report = await runEvaluation(ds, [cfg], { matchOn: 'document_id', now: fakeClock() });
    expect(report.configs['docmatch']!.recall_at_k).toBe(1);
  });

  it('test_deterministic_latency_via_injected_clock', async () => {
    const cfg: EvalConfig = { name: 'timed', retrieve: () => Promise.resolve([chunk('a')]) };
    const r1 = await runEvaluation(dataset, [cfg], { now: fakeClock() });
    const r2 = await runEvaluation(dataset, [cfg], { now: fakeClock() });
    expect(r1.configs['timed']!.latency_ms).toBe(r2.configs['timed']!.latency_ms);
  });
});
