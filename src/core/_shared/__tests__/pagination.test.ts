import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CursorSchema, ListParamsSchema, paginated } from '../pagination.js';

describe('CursorSchema', () => {
  it('accepts a 1-char cursor', () => {
    expect(CursorSchema.safeParse('a').success).toBe(true);
  });
  it('rejects an empty string', () => {
    expect(CursorSchema.safeParse('').success).toBe(false);
  });
  it('rejects a >2048-char cursor', () => {
    expect(CursorSchema.safeParse('x'.repeat(2049)).success).toBe(false);
  });
});

describe('paginated', () => {
  it('wraps an item schema into { items, pagination }', () => {
    const userPaged = paginated(z.object({ id: z.string() }));
    const parsed = userPaged.safeParse({
      items: [{ id: 'u_1' }, { id: 'u_2' }],
      pagination: { next_cursor: 'abc', has_more: true },
    });
    expect(parsed.success).toBe(true);
  });
  it('accepts null next_cursor when has_more=false', () => {
    const ph = paginated(z.string());
    const parsed = ph.safeParse({
      items: ['a'],
      pagination: { next_cursor: null, has_more: false },
    });
    expect(parsed.success).toBe(true);
  });
});

describe('ListParamsSchema', () => {
  it('defaults limit to 25', () => {
    const parsed = ListParamsSchema.parse({});
    expect(parsed.limit).toBe(25);
  });
  it('caps limit at 100', () => {
    expect(ListParamsSchema.safeParse({ limit: 101 }).success).toBe(false);
  });
  it('rejects limit < 1', () => {
    expect(ListParamsSchema.safeParse({ limit: 0 }).success).toBe(false);
  });
});
