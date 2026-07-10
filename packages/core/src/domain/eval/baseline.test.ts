import { describe, expect, it } from 'vitest';

import { compareToBaseline, parseBaseline } from './baseline.js';
import type { ConfigReport, EvalReport } from './types.js';

/** Build a ConfigReport with the metric values under test; other fields are inert. */
function cfg(partial: Partial<ConfigReport>): ConfigReport {
  return {
    recall_at_k: 1,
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
    ...partial,
  };
}

function report(configs: Record<string, ConfigReport>): EvalReport {
  return { k: 5, configs };
}

describe('compareToBaseline (eval-harness-live-wiring)', () => {
  it('test_flags_recall_drop_beyond_threshold', () => {
    const prior = report({ vector_live: cfg({ recall_at_k: 0.9 }) });
    const current = report({ vector_live: cfg({ recall_at_k: 0.8 }) });
    const regs = compareToBaseline(current, prior, { recall_at_k: 0.05 });
    expect(regs).toHaveLength(1);
    const r = regs[0]!;
    expect(r.config).toBe('vector_live');
    expect(r.metric).toBe('recall_at_k');
    expect(r.baseline).toBe(0.9);
    expect(r.current).toBe(0.8);
    expect(r.threshold).toBe(0.05);
    expect(r.delta).toBeCloseTo(-0.1, 6);
  });

  it('test_no_regression_within_threshold', () => {
    const prior = report({ vector_live: cfg({ recall_at_k: 0.9 }) });
    const current = report({ vector_live: cfg({ recall_at_k: 0.87 }) }); // -0.03 < 0.05
    expect(compareToBaseline(current, prior, { recall_at_k: 0.05 })).toEqual([]);
  });

  it('test_improvement_is_never_a_regression', () => {
    const prior = report({ vector_live: cfg({ recall_at_k: 0.8 }) });
    const current = report({ vector_live: cfg({ recall_at_k: 0.95 }) });
    expect(compareToBaseline(current, prior, { recall_at_k: 0.05 })).toEqual([]);
  });

  it('test_new_config_absent_in_baseline_is_not_regression', () => {
    const prior = report({ vector_live: cfg({ recall_at_k: 0.9 }) });
    const current = report({ new_config: cfg({ recall_at_k: 0.1 }) });
    expect(compareToBaseline(current, prior, { recall_at_k: 0.05 })).toEqual([]);
  });

  it('test_multiple_metrics_and_configs_independent', () => {
    const prior = report({
      a: cfg({ precision_at_k: 0.9, recall_at_k: 0.9 }),
      b: cfg({ precision_at_k: 0.9 }),
    });
    const current = report({
      a: cfg({ precision_at_k: 0.5, recall_at_k: 0.9 }), // precision dropped only on A
      b: cfg({ precision_at_k: 0.9 }),
    });
    const regs = compareToBaseline(current, prior, { precision_at_k: 0.1, recall_at_k: 0.1 });
    expect(regs).toHaveLength(1);
    expect(regs[0]!.config).toBe('a');
    expect(regs[0]!.metric).toBe('precision_at_k');
  });
});

describe('parseBaseline (eval-harness-live-wiring, EC-2)', () => {
  it('test_parse_baseline_null_input_returns_null', () => {
    expect(parseBaseline(null)).toBeNull(); // absent file → no baseline (first run)
  });
  it('test_parse_baseline_valid_roundtrip', () => {
    const rep = report({ vector_live: cfg({ recall_at_k: 0.7 }) });
    expect(parseBaseline(JSON.stringify(rep))).toEqual(rep);
  });
  it('test_parse_baseline_corrupt_throws_typed', () => {
    expect(() => parseBaseline('{ not json')).toThrow(/baseline/i); // corrupt → fail-fast, never null
  });
  it('test_parse_baseline_wrong_shape_throws_typed', () => {
    expect(() => parseBaseline('{"foo": 1}')).toThrow(/baseline/i); // valid JSON, wrong shape
  });
});
