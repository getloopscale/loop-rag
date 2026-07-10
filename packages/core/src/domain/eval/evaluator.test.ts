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
    content_type: 'text',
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

  it('test_extended_metrics_reported_precision_hitrate_ndcg', async () => {
    const hits: EvalConfig = { name: 'hits', retrieve: (q) => Promise.resolve([chunk(q === 'q1' ? 'a' : 'b')]) };
    const misses: EvalConfig = { name: 'misses', retrieve: () => Promise.resolve([chunk('z')]) };
    const report = await runEvaluation(dataset, [hits, misses], { now: fakeClock() });
    // gold at rank 1, single-chunk retrieve → precision/hit-rate/ndcg all 1 for hits.
    expect(report.configs['hits']!.precision_at_k).toBe(1);
    expect(report.configs['hits']!.hit_rate_at_k).toBe(1);
    expect(report.configs['hits']!.ndcg_at_k).toBe(1);
    // misses retrieve a non-gold chunk → all 0, never NaN.
    expect(report.configs['misses']!.precision_at_k).toBe(0);
    expect(report.configs['misses']!.hit_rate_at_k).toBe(0);
    expect(report.configs['misses']!.ndcg_at_k).toBe(0);
    expect(Number.isNaN(report.configs['misses']!.ndcg_at_k)).toBe(false);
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

  it('test_per_case_failsoft_excludes_errored_from_means (D3 fail-soft)', async () => {
    const flaky: EvalConfig = {
      name: 'flaky',
      retrieve: (q) => (q === 'q1' ? Promise.resolve([chunk('a')]) : Promise.reject(new Error('boom'))),
    };
    const report = await runEvaluation(dataset, [flaky], { now: fakeClock() });
    const r = report.configs['flaky']!;
    expect(r.errored).toBe(1);
    expect(r.cases).toBe(2);
    expect(r.evaluated).toBe(1); // means' denominator excludes the errored case
    expect(r.recall_at_k).toBe(1); // only the surviving c1 counted
    // Rule 8: the failure is captured with context, not swallowed silently.
    expect(r.error_samples).toEqual(['c2: boom']);
  });

  it('test_all_errored_reports_zero_not_nan (EC-1)', async () => {
    const dead: EvalConfig = { name: 'dead', retrieve: () => Promise.reject(new Error('boom')) };
    const report = await runEvaluation(dataset, [dead], { now: fakeClock() });
    const r = report.configs['dead']!;
    expect(r.errored).toBe(2);
    expect(r.evaluated).toBe(0);
    expect(r.recall_at_k).toBe(0);
    expect(Number.isNaN(r.recall_at_k)).toBe(false);
    expect(r.mrr).toBe(0);
    expect(r.error_samples).toEqual(['c1: boom', 'c2: boom']);
  });

  it('test_error_samples_capped_at_three', async () => {
    const bigDs: EvalDataset = {
      k: 3,
      cases: Array.from({ length: 5 }, (_v, i) => ({
        id: `e${i}`,
        question: `q${i}`,
        gold_chunk_ids: ['a'],
      })),
    };
    const dead: EvalConfig = { name: 'dead', retrieve: () => Promise.reject(new Error('boom')) };
    const report = await runEvaluation(bigDs, [dead], { now: fakeClock() });
    const r = report.configs['dead']!;
    expect(r.errored).toBe(5);
    expect(r.error_samples).toHaveLength(3); // capped — does not flood the report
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
    // fakeClock ticks +10 per call: start + end = exactly one 10ms span per config.
    expect(r1.configs['timed']!.latency_ms).toBe(10);
    expect(r1.configs['timed']!.latency_ms).toBe(r2.configs['timed']!.latency_ms);
  });
});

describe('stratified reporting (M19 T3.1)', () => {
  it('evaluator_reports_metrics_per_stratum', async () => {
    // A retriever that only ever returns chunk 'a': the local_fact case (gold 'a')
    // hits; the multi_hop case (gold 'z') misses — so per-stratum recall diverges.
    const cfg: EvalConfig = {
      name: 'baseline',
      retrieve: async () => [chunk('a')],
    };
    const strat: EvalDataset = {
      k: 3,
      cases: [
        { id: 'lf', question: 'q', gold_chunk_ids: ['a'], stratum: 'local_fact' },
        { id: 'mh', question: 'q', gold_chunk_ids: ['z'], stratum: 'multi_hop' },
      ],
    };
    const report = await runEvaluation(strat, [cfg]);
    const r = report.configs['baseline']!;
    expect(r.by_stratum!['local_fact']!.recall_at_k).toBe(1);
    expect(r.by_stratum!['multi_hop']!.recall_at_k).toBe(0);
    expect(r.by_stratum!['local_fact']!.evaluated).toBe(1);
  });

  it('stratumless_dataset_buckets_under_all', async () => {
    const cfg: EvalConfig = { name: 'baseline', retrieve: async () => [chunk('a')] };
    const report = await runEvaluation(dataset, [cfg]); // dataset has no stratum
    const r = report.configs['baseline']!;
    expect(Object.keys(r.by_stratum!)).toEqual(['all']);
    // by_stratum.all mirrors the top-level metrics (backward-compat).
    expect(r.by_stratum!['all']!.recall_at_k).toBe(r.recall_at_k);
    expect(r.by_stratum!['all']!.ndcg_at_k).toBe(r.ndcg_at_k);
  });
});
