import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { settleBaseline } from '../../../eval/run-live.js';
import type { EvalReport } from '../../../src/domain/eval/index.js';

function reportWithRecall(recall: number): EvalReport {
  return {
    k: 10,
    configs: {
      vector_live: {
        recall_at_k: recall,
        mrr: 1,
        precision_at_k: 1,
        hit_rate_at_k: 1,
        ndcg_at_k: 1,
        faithfulness: null,
        cases: 1,
        evaluated: 1,
        errored: 0,
        error_samples: [],
        latency_ms: 0,
      },
    },
  };
}

describe('settleBaseline', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eval-baseline-'));
    path = join(dir, 'baseline.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails and keeps the baseline when a metric drops beyond its threshold', () => {
    const before = JSON.stringify(reportWithRecall(0.9));
    writeFileSync(path, before);

    const outcome = settleBaseline(path, reportWithRecall(0.5), { update: false });

    expect(outcome.passed).toBe(false);
    expect(outcome.regressions.map((r) => r.metric)).toEqual(['recall_at_k']);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('passes and keeps the baseline when the scores hold or improve', () => {
    const before = JSON.stringify(reportWithRecall(0.8));
    writeFileSync(path, before);

    const outcome = settleBaseline(path, reportWithRecall(0.95), { update: false });

    expect(outcome).toEqual({ passed: true, regressions: [], written: false });
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('accepts lower scores as the new baseline only when asked to', () => {
    writeFileSync(path, JSON.stringify(reportWithRecall(0.9)));

    const outcome = settleBaseline(path, reportWithRecall(0.5), { update: true });

    expect(outcome.passed).toBe(true);
    expect(outcome.written).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(reportWithRecall(0.5));
  });

  it('refuses to compare scores measured at a different k', () => {
    writeFileSync(path, JSON.stringify({ ...reportWithRecall(0.9), k: 5 }));

    expect(() => settleBaseline(path, reportWithRecall(0.9), { update: false })).toThrow(/k=5.*k=10/u);
  });

  it('writes the first baseline when there is none', () => {
    const outcome = settleBaseline(path, reportWithRecall(0.7), { update: false });

    expect(outcome).toEqual({ passed: true, regressions: [], written: true });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(reportWithRecall(0.7));
  });
});
