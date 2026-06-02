import { describe, expect, it } from 'vitest';
import { ApiErrorSchema } from '../error.js';

describe('ApiErrorSchema', () => {
  it('requires code and message', () => {
    expect(ApiErrorSchema.safeParse({ code: 'X', message: 'Y' }).success).toBe(true);
    expect(ApiErrorSchema.safeParse({ code: 'X' }).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ message: 'Y' }).success).toBe(false);
  });
  it('rejects empty code or message', () => {
    expect(ApiErrorSchema.safeParse({ code: '', message: 'Y' }).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ code: 'X', message: '' }).success).toBe(false);
  });
  it('accepts optional details of any shape', () => {
    const p = ApiErrorSchema.safeParse({ code: 'X', message: 'Y', details: { foo: 1 } });
    expect(p.success).toBe(true);
  });
});
