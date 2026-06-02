import { describe, expect, it } from 'vitest';
import { RetrieveParamsSchema } from '../retrieve-params.js';

describe('RetrieveParamsSchema', () => {
  it('requires query string', () => {
    expect(RetrieveParamsSchema.safeParse({}).success).toBe(false);
  });
  it('rejects empty query (EC-3)', () => {
    expect(RetrieveParamsSchema.safeParse({ query: '' }).success).toBe(false);
  });
  it('rejects query > 8192 chars (EC-3)', () => {
    expect(RetrieveParamsSchema.safeParse({ query: 'x'.repeat(8193) }).success).toBe(false);
  });
  it('top_k defaults to 8', () => {
    expect(RetrieveParamsSchema.parse({ query: 'q' }).top_k).toBe(8);
  });
  it('top_k=0 is valid (EC-19 SHOULD)', () => {
    expect(RetrieveParamsSchema.safeParse({ query: 'q', top_k: 0 }).success).toBe(true);
  });
  it('rejects top_k > 100 (EC-9 MUST FIX)', () => {
    expect(RetrieveParamsSchema.safeParse({ query: 'q', top_k: 101 }).success).toBe(false);
  });
  it('rejects top_k < 0', () => {
    expect(RetrieveParamsSchema.safeParse({ query: 'q', top_k: -1 }).success).toBe(false);
  });
  it('accepts collection field (D3)', () => {
    expect(
      RetrieveParamsSchema.safeParse({ query: 'q', collection: 'docs' }).success,
    ).toBe(true);
  });
  it('REJECTS partition field explicitly (D3 strict mode)', () => {
    expect(
      RetrieveParamsSchema.safeParse({ query: 'q', partition: 'docs' }).success,
    ).toBe(false);
  });
  it('strategy defaults to vector', () => {
    expect(RetrieveParamsSchema.parse({ query: 'q' }).strategy).toBe('vector');
  });
  it('accepts hybrid strategy', () => {
    expect(
      RetrieveParamsSchema.safeParse({ query: 'q', strategy: 'hybrid' }).success,
    ).toBe(true);
  });
});
