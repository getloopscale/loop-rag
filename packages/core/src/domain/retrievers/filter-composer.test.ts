import { describe, expect, it } from 'vitest';

import { composeFilter, SUPPORTED_OPERATORS } from './filter-composer.js';
import { ParamBuilder } from './_internal/param-builder.js';
import { RetrieverError } from './types.js';

function b(): ParamBuilder {
  return new ParamBuilder();
}

describe('filter-composer M4 — NULL-safe negation ($ne / $nin)', () => {
  it('test_ne_emits_null_safe_disjunction', () => {
    const { where } = composeFilter({ color: { $ne: 'red' } }, b());
    // absent-key row must match → emit (key IS NULL OR NOT (... = ...))
    expect(where).toContain('IS NULL OR NOT');
    expect(where).toMatch(/c\.metadata\)->>\$\d+::text/);
  });

  it('test_nin_emits_null_safe_disjunction', () => {
    const { where } = composeFilter({ tag: { $nin: ['a', 'b'] } }, b());
    expect(where).toContain('IS NULL OR NOT');
    expect(where).toContain('= ANY(');
  });

  it('test_nin_empty_array_still_throws', () => {
    expect(() => composeFilter({ tag: { $nin: [] } }, b())).toThrow(RetrieverError);
  });

  it('test_eq_is_not_null_safe_wrapped', () => {
    // $eq must NOT be NULL-safe (absent key should NOT match $eq)
    const { where } = composeFilter({ color: { $eq: 'red' } }, b());
    expect(where).not.toContain('IS NULL OR');
  });
});

describe('filter-composer M4 — $not condition-wrapper', () => {
  it('test_not_wraps_inner_with_NOT', () => {
    const { where } = composeFilter({ $not: { a: 'x' } }, b());
    expect(where).toContain('NOT (');
  });

  it('test_not_absent_key_matches_single_field', () => {
    // single-field bare-eq inner → NULL-safe so absent key matches the negation
    const { where } = composeFilter({ $not: { status: 'archived' } }, b());
    expect(where).toContain('IS NULL OR NOT');
  });

  it('test_not_over_single_field_operator_object_is_null_safe', () => {
    // single-field operator-object inner → NULL-safe so absent-key rows match
    // (Mongo $not semantics), e.g. {$not:{score:{$gt:5}}} (EC-2 absorbed).
    const { where } = composeFilter({ $not: { score: { $gt: 5 } } }, b());
    expect(where).toContain('IS NULL OR NOT');
    expect(where).toContain('jsonb_typeof');
  });

  it('test_not_over_multi_field_emits_plain_not', () => {
    // multi-field inner → plain NOT(inner); absent-key semantics ambiguous.
    const { where } = composeFilter({ $not: { a: 'x', b: 'y' } }, b());
    expect(where).toMatch(/^NOT \(/);
    expect(where).not.toContain('IS NULL OR');
  });

  it('test_not_rejects_array', () => {
    expect(() => composeFilter({ $not: [{ a: 'x' }] }, b())).toThrow(RetrieverError);
  });

  it('test_not_empty_throws', () => {
    expect(() => composeFilter({ $not: {} }, b())).toThrow(RetrieverError);
  });
});

describe('filter-composer M4 — empty logical arrays (EC-1)', () => {
  it('test_or_empty_array_is_FALSE', () => {
    // empty $or is vacuously FALSE (match none), NOT '' (match all)
    const { where } = composeFilter({ $or: [] }, b());
    expect(where).toBe('FALSE');
  });

  it('test_and_empty_array_is_vacuous_true', () => {
    // empty $and is vacuously true → no constraint
    const { where } = composeFilter({ $and: [] }, b());
    expect(where).toBe('');
  });

  it('test_or_with_branches_joins_with_OR', () => {
    const { where } = composeFilter({ $or: [{ a: 'x' }, { b: 'y' }] }, b());
    expect(where).toContain(' OR ');
  });
});

describe('filter-composer M4 — SUPPORTED_OPERATORS export (parity source)', () => {
  it('test_supported_operators_is_the_full_set', () => {
    expect(new Set(SUPPORTED_OPERATORS)).toEqual(
      new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$contains', '$and', '$or', '$not']),
    );
  });
});
