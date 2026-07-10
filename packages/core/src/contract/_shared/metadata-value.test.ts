import { describe, expect, it } from 'vitest';
import { MetadataRecordSchema, MetadataValueSchema } from './metadata-value.js';

describe('MetadataValueSchema', () => {
  it.each([
    ['string', 'hello'],
    ['number', 42],
    ['boolean true', true],
    ['boolean false', false],
    ['string array', ['a', 'b']],
  ])('accepts %s', (_, val) => {
    expect(MetadataValueSchema.safeParse(val).success).toBe(true);
  });

  it('rejects null (EC-15)', () => {
    expect(MetadataValueSchema.safeParse(null).success).toBe(false);
  });

  it('rejects undefined', () => {
    expect(MetadataValueSchema.safeParse(undefined).success).toBe(false);
  });

  it('rejects object', () => {
    expect(MetadataValueSchema.safeParse({}).success).toBe(false);
  });

  it('rejects array of numbers (only string[] allowed)', () => {
    expect(MetadataValueSchema.safeParse([1, 2]).success).toBe(false);
  });
});

describe('MetadataRecordSchema', () => {
  it('accepts plain string→MetadataValue records', () => {
    const result = MetadataRecordSchema.safeParse({
      department: 'sales',
      page_count: 12,
      tags: ['draft', 'q3'],
    });
    expect(result.success).toBe(true);
  });

  it('rejects reserved keys', () => {
    for (const key of ['document_id', 'document_type', 'start_time']) {
      expect(MetadataRecordSchema.safeParse({ [key]: 'x' }).success).toBe(false);
    }
  });

  // SECURITY (M4 review M4-DOM-01) — server-owned ingest keys are reserved so a caller
  // cannot supply them (the worker trusts loaded_chunks/ingest_mode).
  it('rejects server-owned ingest keys loaded_chunks + ingest_mode', () => {
    expect(MetadataRecordSchema.safeParse({ loaded_chunks: '[]' }).success).toBe(false);
    expect(MetadataRecordSchema.safeParse({ ingest_mode: 'hi_res' }).success).toBe(false);
  });

  it('rejects keys starting with $ (EC-5 cross-ref)', () => {
    expect(MetadataRecordSchema.safeParse({ $price: 100 }).success).toBe(false);
  });
});
