import { describe, expect, it } from 'vitest';

import { LoaderError } from '../types.js';

describe('LoaderError', () => {
  it('preserves message, cause, and context', () => {
    const cause = new Error('underlying');
    const ctx = { byteLength: 42 };
    const err = new LoaderError('parsing failed', cause, ctx);
    expect(err.message).toBe('parsing failed');
    expect(err.cause).toBe(cause);
    expect(err.context).toEqual(ctx);
    expect(err.name).toBe('LoaderError');
  });

  it('omits cause and context when not provided', () => {
    const err = new LoaderError('no extras');
    expect(err.message).toBe('no extras');
    expect(err.cause).toBeUndefined();
    expect(err.context).toBeUndefined();
    expect(err.name).toBe('LoaderError');
  });

  it('is an Error subtype (instanceof Error)', () => {
    const err = new LoaderError('subtype');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(LoaderError);
  });
});
