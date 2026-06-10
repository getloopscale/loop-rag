import { describe, expect, it } from 'vitest';

import type { Retriever, VectorRetrieverOptions } from '../types.js';
import { RetrieverError } from '../types.js';

describe('Retriever types (T1.1)', () => {
  it('Retriever interface signature compiles with retrieve + dispose', () => {
    const fake: Retriever = {
      async retrieve() {
        return [];
      },
      dispose() {
        /* no-op */
      },
    };
    expect(typeof fake.retrieve).toBe('function');
    expect(typeof fake.dispose).toBe('function');
  });

  it('Retriever.dispose is optional (compile + runtime probe)', () => {
    const fake: Retriever = {
      async retrieve() {
        return [];
      },
    };
    expect(fake.dispose).toBeUndefined();
  });

  it('VectorRetrieverOptions requires pool + embedder', () => {
    // Type-level probe: omitting either should be a type error at the
    // caller. We can't typeof-check structural shape at runtime, but
    // we can assert the property names downstream factories rely on.
    const keys: (keyof VectorRetrieverOptions)[] = ['pool', 'embedder'];
    expect(keys).toEqual(['pool', 'embedder']);
  });

  it('RetrieverError extends Error with name="RetrieverError"', () => {
    const err = new RetrieverError('boom');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(RetrieverError);
    expect(err.name).toBe('RetrieverError');
    expect(err.message).toBe('boom');
  });

  it('RetrieverError preserves cause and structured context', () => {
    const inner = new TypeError('underlying');
    const err = new RetrieverError('outer', inner, {
      feature: 'rerank',
      defer_to: 'R2.2',
    });
    expect(err.cause).toBe(inner);
    expect(err.context).toEqual({ feature: 'rerank', defer_to: 'R2.2' });
  });

  it('RetrieverError accepts null cause + no context', () => {
    const err = new RetrieverError('strategy not supported', null);
    expect(err.cause).toBeNull();
    expect(err.context).toBeUndefined();
  });
});
