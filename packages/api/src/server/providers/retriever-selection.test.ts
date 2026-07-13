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

  // M22 T0.2 — graph strategy routing + fail-closed-to-vector (D1).
  it('test_dispatches_to_graph_retriever_when_graph_returns_results', async () => {
    const v = spyRetriever();
    const g: Retriever = { retrieve: () => Promise.resolve([{ chunk_id: 'c', score: 1 } as never]), dispose: () => undefined };
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, graph: g },
    });
    const out = await d.retrieve(params('graph'));
    expect(out).toHaveLength(1);
    expect(v.state.calls).toHaveLength(0); // graph had results → no fallback
  });

  it('test_graph_empty_result_falls_back_to_vector', async () => {
    const v = spyRetriever();
    const g: Retriever = { retrieve: () => Promise.resolve([]), dispose: () => undefined };
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, graph: g },
    });
    await d.retrieve(params('graph'));
    expect(v.state.calls).toHaveLength(1); // empty graph → fail-closed to vector
    // Regression (dogfood s019): the fallback MUST reset strategy to 'vector' — the real
    // createVectorRetriever fail-fasts on strategy !== 'vector', so passing 'graph' through 422'd.
    expect(v.state.calls[0]?.strategy).toBe('vector');
  });

  it('test_graph_RetrieverError_falls_back_to_vector', async () => {
    const v = spyRetriever();
    const err = Object.assign(new Error('traversal failed'), { name: 'RetrieverError' });
    const g: Retriever = { retrieve: () => Promise.reject(err), dispose: () => undefined };
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, graph: g },
    });
    await d.retrieve(params('graph'));
    expect(v.state.calls).toHaveLength(1); // RetrieverError → fail-closed to vector
    expect(v.state.calls[0]?.strategy).toBe('vector'); // regression: reset strategy for the fallback
  });

  it('test_graph_non_RetrieverError_propagates', async () => {
    const v = spyRetriever();
    const g: Retriever = { retrieve: () => Promise.reject(new Error('boom')), dispose: () => undefined };
    const d = createDispatchingRetriever({
      pool: FAKE_POOL,
      embedder: FAKE_EMBEDDER,
      overrides: { vector: v.retriever, graph: g },
    });
    await expect(d.retrieve(params('graph'))).rejects.toThrow('boom');
    expect(v.state.calls).toHaveLength(0); // non-RetrieverError does NOT fall back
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

// ROADMAP-v7 M5 — the fallback observer makes the previously-silent graph/global→vector fallback visible.
describe('createDispatchingRetriever fallback observer (v7 M5)', () => {
  const emptyGraph: Retriever = { retrieve: () => Promise.resolve([]), dispose: () => undefined };
  const hitGraph: Retriever = { retrieve: () => Promise.resolve([{ chunk_id: 'c', score: 1 } as never]), dispose: () => undefined };
  const errGraph: Retriever = {
    retrieve: () => Promise.reject(Object.assign(new Error('traversal failed'), { name: 'RetrieverError' })),
    dispose: () => undefined,
  };

  it('test_onFallback_fires_from_graph_on_empty_result', async () => {
    const v = spyRetriever();
    const seen: [string, string][] = [];
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, graph: emptyGraph } });
    await d.retrieve(params('graph'), (from, reason) => seen.push([from, reason]));
    expect(seen).toEqual([['graph', 'retriever_empty']]);
    expect(v.state.calls).toHaveLength(1);
  });

  it('test_onFallback_fires_from_graph_on_RetrieverError', async () => {
    const v = spyRetriever();
    const seen: [string, string][] = [];
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, graph: errGraph } });
    await d.retrieve(params('graph'), (from, reason) => seen.push([from, reason]));
    expect(seen).toEqual([['graph', 'retriever_error']]);
  });

  it('test_onFallback_not_called_on_graph_success', async () => {
    const v = spyRetriever();
    const seen: [string, string][] = [];
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, graph: hitGraph } });
    await d.retrieve(params('graph'), (from, reason) => seen.push([from, reason]));
    expect(seen).toEqual([]);
    expect(v.state.calls).toHaveLength(0);
  });

  it('test_onFallback_fires_from_global', async () => {
    const v = spyRetriever();
    const seen: [string, string][] = [];
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, global: emptyGraph } });
    await d.retrieve(params('global'), (from, reason) => seen.push([from, reason]));
    expect(seen).toEqual([['global', 'retriever_empty']]);
  });

  it('test_onFallback_omitted_is_byte_identical_fallback', async () => {
    const v = spyRetriever();
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, graph: emptyGraph } });
    await d.retrieve(params('graph')); // no observer → still falls back, no throw
    expect(v.state.calls).toHaveLength(1);
  });

  it('test_non_RetrieverError_propagates_without_observer_call', async () => {
    const v = spyRetriever();
    const seen: [string, string][] = [];
    const boomGraph: Retriever = { retrieve: () => Promise.reject(new Error('boom')), dispose: () => undefined };
    const d = createDispatchingRetriever({ pool: FAKE_POOL, embedder: FAKE_EMBEDDER, overrides: { vector: v.retriever, graph: boomGraph } });
    await expect(d.retrieve(params('graph'), (from, reason) => seen.push([from, reason]))).rejects.toThrow('boom');
    expect(seen).toEqual([]);
    expect(v.state.calls).toHaveLength(0);
  });
});
