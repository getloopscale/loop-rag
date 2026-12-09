import { describe, expect, it } from 'vitest';

import {
  RetrieverError,
  EMBEDDINGS_DIM,
  FILTER_DEPTH_CAP,
  ParamBuilder,
  composeFilter,
  createVectorRetriever,
} from 'looprag-core/retrievers';
import type {
  ComposedFilter,
  Retriever,
  VectorRetrieverOptions,
} from 'looprag-core/retrievers';

describe('looprag-core/retrievers subpath barrel (T3.1)', () => {
  it('exposes the factory function', () => {
    expect(typeof createVectorRetriever).toBe('function');
  });

  it('exposes RetrieverError + constants', () => {
    expect(RetrieverError.prototype).toBeInstanceOf(Error);
    expect(EMBEDDINGS_DIM).toBe(1536);
    expect(FILTER_DEPTH_CAP).toBe(8);
  });

  it('exposes composeFilter + ParamBuilder for advanced consumers (R1.4.x.1 T2.1)', () => {
    const builder = new ParamBuilder();
    const r: ComposedFilter = composeFilter(undefined, builder);
    expect(r.where).toBe('');
    expect(builder.getCount()).toBe(0);
    // Smoke: ParamBuilder is callable from the barrel
    expect(builder.bind('x')).toBe('$1');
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
