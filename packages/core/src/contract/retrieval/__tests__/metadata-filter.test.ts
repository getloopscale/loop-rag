import { describe, expect, it } from 'vitest';
import { MAX_FILTER_DEPTH, MetadataFilterSchema } from '../metadata-filter.js';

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
