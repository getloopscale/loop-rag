import { describe, expect, it } from 'vitest';
import { MAX_FILTER_DEPTH, MetadataFilterSchema } from './metadata-filter.js';

describe('MetadataFilterSchema', () => {
  it('accepts simple equality (object form)', () => {
    expect(MetadataFilterSchema.safeParse({ department: 'sales' }).success).toBe(true);
  });

  it('accepts explicit $eq', () => {
    expect(MetadataFilterSchema.safeParse({ price: { $eq: 100 } }).success).toBe(true);
  });

  it('accepts $in with string array', () => {
    expect(
      MetadataFilterSchema.safeParse({ tag: { $in: ['draft', 'final'] } }).success,
    ).toBe(true);
  });

  it('accepts $in with empty array (EC-19)', () => {
    expect(MetadataFilterSchema.safeParse({ tag: { $in: [] } }).success).toBe(true);
  });

  it('accepts $nin with empty array (EC-19)', () => {
    expect(MetadataFilterSchema.safeParse({ tag: { $nin: [] } }).success).toBe(true);
  });

  it('accepts $gt/$lt range', () => {
    expect(
      MetadataFilterSchema.safeParse({ price: { $gt: 10, $lt: 100 } }).success,
    ).toBe(true);
  });

  it('compares dates, and refuses a text that is not one', () => {
    const accepts = (value: string): boolean => MetadataFilterSchema.safeParse({ source_modified_at: { $gte: value } }).success;
    expect(['2026-12-29', '2026-12-29T14:00:00Z', '2026-12-29T14:00:00-03:00'].map(accepts)).toEqual([true, true, true]);
    expect(['yesterday', '2026-13-40', '2026-12-29T14:00:00', ''].map(accepts)).toEqual([false, false, false, false]);
  });

  it('accepts nested $or combinator', () => {
    const f = { $or: [{ department: 'sales' }, { department: 'marketing' }] };
    expect(MetadataFilterSchema.safeParse(f).success).toBe(true);
  });

  it('rejects unknown $-operator at top level (EC-5)', () => {
    expect(MetadataFilterSchema.safeParse({ $foo: [] }).success).toBe(false);
  });

  it('rejects metadata key starting with $ that is not a known op', () => {
    expect(MetadataFilterSchema.safeParse({ $price: 100 }).success).toBe(false);
  });

  it('rejects recursion deeper than MAX_FILTER_DEPTH (EC-2)', () => {
    // Build $or nest 12 levels deep
    let f: unknown = { x: 1 };
    for (let i = 0; i < MAX_FILTER_DEPTH + 4; i++) {
      f = { $or: [f] };
    }
    expect(MetadataFilterSchema.safeParse(f).success).toBe(false);
  });

  it('accepts recursion AT MAX_FILTER_DEPTH', () => {
    let f: unknown = { x: 1 };
    for (let i = 0; i < MAX_FILTER_DEPTH; i++) {
      f = { $or: [f] };
    }
    expect(MetadataFilterSchema.safeParse(f).success).toBe(true);
  });
});

describe('MetadataFilterSchema M4 — $not operator', () => {
  it('test_schema_accepts_not', () => {
    expect(() => MetadataFilterSchema.parse({ $not: { a: 'x' } })).not.toThrow();
  });

  it('test_schema_accepts_not_over_operator_object', () => {
    expect(() => MetadataFilterSchema.parse({ $not: { score: { $gt: 5 } } })).not.toThrow();
  });

  it('test_schema_not_depth_counted', () => {
    // 9 nested $not levels exceed MAX_FILTER_DEPTH (8)
    let f: Record<string, unknown> = { a: 'x' };
    for (let i = 0; i < 9; i++) f = { $not: f };
    const r = MetadataFilterSchema.safeParse(f);
    expect(r.success).toBe(false);
  });

  it('test_schema_still_rejects_unknown_top_level_op', () => {
    const r = MetadataFilterSchema.safeParse({ $nor: [{ a: 'x' }] });
    expect(r.success).toBe(false);
  });
});
