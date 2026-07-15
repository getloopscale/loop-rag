import { describe, expect, it } from 'vitest';

import { isEnvFlagTrue, parseBatchSize, parseTokenCap } from './graph-token-cap.js';

describe('parseTokenCap (ROADMAP-v6 M1)', () => {
  it('test_unset_or_empty_is_undefined_no_cap', () => {
    expect(parseTokenCap(undefined, 'X')).toBeUndefined();
    expect(parseTokenCap('', 'X')).toBeUndefined();
  });

  it('test_zero_is_a_real_cap_of_zero', () => {
    expect(parseTokenCap('0', 'X')).toBe(0);
  });

  it('test_valid_positive_is_parsed', () => {
    expect(parseTokenCap('5000', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toBe(5000);
  });

  it('test_bad_value_throws_fail_fast', () => {
    // A typo must throw at boot, never silently disable the ceiling.
    expect(() => parseTokenCap('abc', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/invalid/);
    expect(() => parseTokenCap('-1', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/integer/);
  });

  it('test_fractional_value_is_rejected', () => {
    // A token count is an integer; a fractional cap is nonsensical → fail-fast.
    expect(() => parseTokenCap('1.5', 'LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP')).toThrow(/integer/);
  });
});

describe('parseBatchSize (ROADMAP-v8 M4)', () => {
  it('test_batch_size_env_defaults_to_one', () => {
    // Unset/empty → the sequential default (no behavior change).
    expect(parseBatchSize(undefined)).toBe(1);
    expect(parseBatchSize('')).toBe(1);
  });

  it('test_batch_size_env_fails_fast_on_garbage', () => {
    // 0 / negative / non-numeric / fractional must throw — a typo cannot silently change concurrency.
    expect(() => parseBatchSize('0')).toThrow(/positive integer/);
    expect(() => parseBatchSize('-1')).toThrow(/positive integer/);
    expect(() => parseBatchSize('x')).toThrow(/positive integer/);
    expect(() => parseBatchSize('1.5')).toThrow(/positive integer/);
  });

  it('test_batch_size_boundary_values', () => {
    // EC-3 — exactly 1 (default, explicit) and a large-but-valid value parse.
    expect(parseBatchSize('1')).toBe(1);
    expect(parseBatchSize('32')).toBe(32);
  });
});

describe('isEnvFlagTrue (ROADMAP-v6 M3)', () => {
  it('test_accepts_both_true_and_one', () => {
    // Operators write either — a documented LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1 must select the LLM
    // extractor, never be silently ignored (the review H1 mismatch this closes).
    expect(isEnvFlagTrue('true')).toBe(true);
    expect(isEnvFlagTrue('1')).toBe(true);
  });

  it('test_rejects_unset_empty_false_zero', () => {
    expect(isEnvFlagTrue(undefined)).toBe(false);
    expect(isEnvFlagTrue('')).toBe(false);
    expect(isEnvFlagTrue('false')).toBe(false);
    expect(isEnvFlagTrue('0')).toBe(false);
  });

  it('test_rejects_ambiguous_truthy_strings', () => {
    // Only the two documented spellings count — 'yes'/'TRUE'/'on' are NOT accepted, so the
    // contract is unambiguous rather than lenient-to-a-fault.
    expect(isEnvFlagTrue('yes')).toBe(false);
    expect(isEnvFlagTrue('TRUE')).toBe(false);
    expect(isEnvFlagTrue('on')).toBe(false);
  });
});
