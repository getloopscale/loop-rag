import { describe, expect, it } from 'vitest';

import { isEnvFlagTrue, parseBatchSize } from './env-flags.js';

describe('parseBatchSize', () => {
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

describe('isEnvFlagTrue', () => {
  it('test_accepts_both_true_and_one', () => {
    // Operators write either, so a documented `=1` must never be silently ignored.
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
