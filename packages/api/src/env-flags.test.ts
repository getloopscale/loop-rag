import { describe, expect, it } from 'vitest';

import { parseBatchSize } from './env-flags.js';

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

