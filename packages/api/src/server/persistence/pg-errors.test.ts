/**
 * Unit tests for pg-error introspection helpers. F-db-4 fix: pin the
 * unwrapPgError chain-walker contract so future Drizzle version bumps
 * that deepen wrapping don't silently break EC-2 race recovery or
 * FK → 404 mapping.
 */
import { describe, expect, it } from 'vitest';

import { isForeignKeyViolation, isUniqueViolation } from './pg-errors.js';

describe('isUniqueViolation', () => {
  it('matches raw pg error code 23505 with constraint name', () => {
    const err = { code: '23505', constraint: 'idx_x' };
    expect(isUniqueViolation(err, 'idx_x')).toBe(true);
  });

  it('rejects different constraint name', () => {
    const err = { code: '23505', constraint: 'other_idx' };
    expect(isUniqueViolation(err, 'idx_x')).toBe(false);
  });

  it('rejects different code', () => {
    const err = { code: '23503', constraint: 'idx_x' };
    expect(isUniqueViolation(err, 'idx_x')).toBe(false);
  });

  it('unwraps DrizzleQueryError.cause (1 level)', () => {
    const inner = { code: '23505', constraint: 'idx_x' };
    const wrapped = { cause: inner };
    expect(isUniqueViolation(wrapped, 'idx_x')).toBe(true);
  });

  it('unwraps deeply nested .cause chain (4 levels)', () => {
    const inner = { code: '23505', constraint: 'idx_x' };
    const w1 = { cause: inner };
    const w2 = { cause: w1 };
    const w3 = { cause: w2 };
    const w4 = { cause: w3 };
    expect(isUniqueViolation(w4, 'idx_x')).toBe(true);
  });

  it('F-arch-13: matches at the cap boundary (9 wrappers, depth-cap=10 allows last descent)', () => {
    const inner = { code: '23505', constraint: 'idx_x' };
    let cursor: unknown = inner;
    // 9 wrappers → walker descends 9 times to reach the inner; the
    // 10th iteration finds `code` and returns. depth-cap=10 covers this.
    for (let i = 0; i < 9; i++) cursor = { cause: cursor };
    expect(isUniqueViolation(cursor, 'idx_x')).toBe(true);
  });

  it('F-arch-13: STOPS at depth cap (10 wrappers exceeds depth-cap=10)', () => {
    const inner = { code: '23505', constraint: 'idx_x' };
    let cursor: unknown = inner;
    // 10 wrappers → walker increments depth=10 BEFORE checking code,
    // so the while-loop predicate fails and returns undefined.
    for (let i = 0; i < 10; i++) cursor = { cause: cursor };
    expect(isUniqueViolation(cursor, 'idx_x')).toBe(false);
  });

  it('returns false for null/undefined/non-objects', () => {
    expect(isUniqueViolation(null, 'idx_x')).toBe(false);
    expect(isUniqueViolation(undefined, 'idx_x')).toBe(false);
    expect(isUniqueViolation('string', 'idx_x')).toBe(false);
    expect(isUniqueViolation(42, 'idx_x')).toBe(false);
  });

  it('returns false for objects without code property', () => {
    expect(isUniqueViolation({ constraint: 'idx_x' }, 'idx_x')).toBe(false);
    expect(isUniqueViolation({ message: 'oops' }, 'idx_x')).toBe(false);
  });
});

describe('isForeignKeyViolation', () => {
  it('matches raw pg error code 23503 with constraint name', () => {
    const err = { code: '23503', constraint: 'fk_y' };
    expect(isForeignKeyViolation(err, 'fk_y')).toBe(true);
  });

  it('unwraps DrizzleQueryError.cause for FK', () => {
    const inner = { code: '23503', constraint: 'fk_y' };
    const wrapped = { cause: inner };
    expect(isForeignKeyViolation(wrapped, 'fk_y')).toBe(true);
  });

  it('rejects 23505 (unique) when asked for 23503 (FK)', () => {
    const err = { code: '23505', constraint: 'fk_y' };
    expect(isForeignKeyViolation(err, 'fk_y')).toBe(false);
  });
});
