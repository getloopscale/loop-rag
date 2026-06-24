import { describe, expect, it } from 'vitest';

import type {
  ChunkedEmbedding,
  ChunkedEmbeddingMeta,
  EmbedOptions,
  Embedder,
} from './types.js';
import { EmbedderError } from './types.js';

describe('Embedder types (T1.1)', () => {
  it('Embedder interface signature compiles with embed/embedBatch/dispose + provider + model', () => {
    const fake: Embedder = {
      provider: 'stub',
      model: 'test-model',
      async embed(text, _opts?: EmbedOptions) {
        return [text.length];
      },
      async embedBatch(texts) {
        return texts.map((t) => [t.length]);
      },
      dispose() {
        /* no-op */
      },
    };
    expect(typeof fake.embed).toBe('function');
    expect(typeof fake.embedBatch).toBe('function');
    expect(typeof fake.dispose).toBe('function');
  });

  it('Embedder.dispose is optional (compile + runtime check)', () => {
    const fake: Embedder = {
      provider: 'openai',
      model: 'text-embedding-3-small',
      async embed() {
        return [0];
      },
      async embedBatch() {
        return [[0]];
      },
    };
    expect(fake.dispose).toBeUndefined();
  });

  // R1.5.x F-arch-1 / T1.1 fix: provider + model REQUIRED readonly fields
  it('Embedder interface requires provider field (R1.5.x F-arch-1)', () => {
    const fake: Embedder = {
      provider: 'stub',
      model: 'stub',
      async embed() {
        return [0];
      },
      async embedBatch() {
        return [[0]];
      },
    };
    // Compile-time: TS would reject if provider were absent. Runtime: assert literal narrowed value.
    expect(fake.provider).toBe('stub');
    // provider is 'stub' | 'openai' | 'cohere' union (M7); literal narrowing works
    const _typed: 'stub' | 'openai' | 'cohere' = fake.provider;
    void _typed;
  });

  it('Embedder interface requires model field (R1.5.x F-arch-1)', () => {
    const fake: Embedder = {
      provider: 'openai',
      model: 'text-embedding-3-large',
      async embed() {
        return [0];
      },
      async embedBatch() {
        return [[0]];
      },
    };
    expect(fake.model).toBe('text-embedding-3-large');
    expect(typeof fake.model).toBe('string');
  });

  it('ChunkedEmbedding type accepts vector + provider/model/dimensions', () => {
    const meta: ChunkedEmbeddingMeta = {
      sourceUri: 'memory://a',
      chunkIndex: 0,
      provider: 'stub',
      model: 'sha256-l2',
      dimensions: 1536,
    };
    const embedding: ChunkedEmbedding = {
      vector: new Array<number>(1536).fill(0),
      meta,
    };
    expect(embedding.meta.provider).toBe('stub');
    expect(embedding.vector).toHaveLength(1536);
  });

  it('EmbedderError extends Error with name="EmbedderError"', () => {
    const err = new EmbedderError('boom');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(EmbedderError);
    expect(err.name).toBe('EmbedderError');
    expect(err.message).toBe('boom');
  });

  it('EmbedderError preserves cause and structured context', () => {
    const inner = new TypeError('underlying');
    const err = new EmbedderError('outer', inner, {
      model: 'text-embedding-3-small',
      allowed: [512, 1536],
    });
    expect(err.cause).toBe(inner);
    expect(err.context).toEqual({
      model: 'text-embedding-3-small',
      allowed: [512, 1536],
    });
  });

  it('EmbedderError accepts null cause + no context', () => {
    const err = new EmbedderError('OPENAI_API_KEY environment variable required', null);
    expect(err.cause).toBeNull();
    expect(err.context).toBeUndefined();
  });
});
