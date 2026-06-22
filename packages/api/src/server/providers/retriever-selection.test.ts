import type { RetrievalStrategy, RetrieveParams } from '@usetheo/rag/contract/retrieval';
import type { Embedder } from '@usetheo/rag/embedders';
import type { Retriever } from '@usetheo/rag/retrievers';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { createDispatchingRetriever } from './retriever-selection.js';

/** A spy sub-retriever recording its calls + dispose count. */
function spyRetriever(): { retriever: Retriever; state: { calls: RetrieveParams[]; disposed: number } } {
  const state = { calls: [] as RetrieveParams[], disposed: 0 };
  const retriever: Retriever = {
    retrieve(p) {
      state.calls.push(p);
      return Promise.resolve([]);
    },
    dispose() {
      state.disposed += 1;
    },
  };
  return { retriever, state };
}

function params(strategy: RetrievalStrategy): RetrieveParams {
  return { query: 'q', top_k: 5, rerank: false, recency_bias: false, strategy };
}

const FAKE_POOL = {} as Pool;
const FAKE_EMBEDDER = {} as Embedder;

describe('createDispatchingRetriever (T1.1)', () => {
  it('test_dispatches_to_vector_retriever_for_vector_strategy', async () => {
    const v = spyRetriever();
    const k = spyRetriever();
    const h = spyRetriever();
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, keyword: k.retriever, hybrid: h.retriever },
    });
    await d.retrieve(params('vector'));
    expect(v.state.calls).toHaveLength(1);
    expect(k.state.calls).toHaveLength(0);
    expect(h.state.calls).toHaveLength(0);
  });

  it('test_dispatches_to_keyword_retriever_for_keyword_strategy', async () => {
    const v = spyRetriever();
    const k = spyRetriever();
    const h = spyRetriever();
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, keyword: k.retriever, hybrid: h.retriever },
    });
    await d.retrieve(params('keyword'));
    expect(k.state.calls).toHaveLength(1);
    expect(v.state.calls).toHaveLength(0);
    expect(h.state.calls).toHaveLength(0);
  });

  it('test_dispatches_to_hybrid_retriever_for_hybrid_strategy', async () => {
    const v = spyRetriever();
    const k = spyRetriever();
    const h = spyRetriever();
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, keyword: k.retriever, hybrid: h.retriever },
    });
    await d.retrieve(params('hybrid'));
    expect(h.state.calls).toHaveLength(1);
    expect(v.state.calls).toHaveLength(0);
    expect(k.state.calls).toHaveLength(0);
  });

  it('test_defaults_to_vector_when_strategy_undefined', async () => {
    const v = spyRetriever();
    const k = spyRetriever();
    const h = spyRetriever();
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, keyword: k.retriever, hybrid: h.retriever },
    });
    // strategy omitted at runtime (defensive ?? 'vector' path)
    await d.retrieve({ query: 'q', top_k: 5, rerank: false, recency_bias: false } as RetrieveParams);
    expect(v.state.calls).toHaveLength(1);
    expect(k.state.calls).toHaveLength(0);
    expect(h.state.calls).toHaveLength(0);
  });

  it('test_dispose_calls_each_subretriever_dispose', () => {
    const v = spyRetriever();
    const k = spyRetriever();
    const h = spyRetriever();
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, keyword: k.retriever, hybrid: h.retriever },
    });
    d.dispose?.();
    expect(v.state.disposed).toBe(1);
    expect(k.state.disposed).toBe(1);
    expect(h.state.disposed).toBe(1);
  });
});
