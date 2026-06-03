import { describe, expect, it } from 'vitest';

import {
  RetrieverError,
  EMBEDDINGS_DIM,
  FILTER_DEPTH_CAP,
  composeFilter,
  createVectorRetriever,
} from '@usetheo/rag/retrievers';
import type {
  ComposedFilter,
  Retriever,
  VectorRetrieverOptions,
} from '@usetheo/rag/retrievers';

describe('@usetheo/rag/retrievers subpath barrel (T3.1)', () => {
  it('exposes the factory function', () => {
    expect(typeof createVectorRetriever).toBe('function');
  });

  it('exposes RetrieverError + constants', () => {
    expect(RetrieverError.prototype).toBeInstanceOf(Error);
    expect(EMBEDDINGS_DIM).toBe(1536);
    expect(FILTER_DEPTH_CAP).toBe(8);
  });

  it('exposes composeFilter for advanced consumers', () => {
    const r: ComposedFilter = composeFilter(undefined, 1);
    expect(r.where).toBe('');
    expect(r.params).toEqual([]);
  });

  it('Retriever + VectorRetrieverOptions types are importable', () => {
    const fake: Retriever = {
      async retrieve() {
        return [];
      },
    };
    const optsKeys: (keyof VectorRetrieverOptions)[] = ['pool', 'embedder'];
    expect(typeof fake.retrieve).toBe('function');
    expect(optsKeys).toEqual(['pool', 'embedder']);
  });
});
