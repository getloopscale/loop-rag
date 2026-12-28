import { describe, expect, it, vi } from 'vitest';

import { queryImpl } from './query.js';
import { PipelineError } from './types.js';
import type { Retriever } from '../retrievers/types.js';
import type { Chunker } from '../chunkers/types.js';
import type { Embedder } from '../embedders/types.js';
import type { Loader } from '../loaders/types.js';
import type { LlmProvider } from '../llm-providers/types.js';
import type { Pool } from 'pg';

function makeFakeRetriever(): Retriever & { spy: ReturnType<typeof vi.fn> } {
  const spy = vi.fn(() => Promise.resolve([]));
  return {
    retrieve: spy,
    spy,
  };
}

function makeDeps(retriever: Retriever) {
  return {
    pool: {} as Pool,
    loader: { load: async function* (): AsyncGenerator<never, void, void> {} } as unknown as Loader<unknown>,
    chunker: { chunk: async function* (): AsyncGenerator<never, void, void> {} } as unknown as Chunker<unknown>,
    embedder: {
      provider: 'stub',
      model: 'stub',
      embed: () => Promise.resolve([]),
      embedBatch: () => Promise.resolve([]),
    } as Embedder,
    retriever,
    llmProvider: { generate: () => Promise.resolve({ text: '', finishReason: 'stop' as const }) } as LlmProvider,
  };
}

describe('queryImpl (R1.5 T3.3)', () => {
  it('query_validates_non_empty_question', async () => {
    const r = makeFakeRetriever();
    await expect(queryImpl(makeDeps(r), '')).rejects.toBeInstanceOf(PipelineError);
    await expect(queryImpl(makeDeps(r), '   ')).rejects.toBeInstanceOf(PipelineError);
  });

  it('query_passes_top_k_default_5_when_unspecified', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q');
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['top_k']).toBe(5);
  });

  it('query_passes_filter_when_provided', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', { filter: { kind: 'header' } });
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['filter']).toEqual({ kind: 'header' });
  });

  it('query_passes_collection_when_provided', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', { collection: 'col_x' });
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['collection']).toBe('col_x');
  });

  it('query_propagates_RetrieverError_unwrapped', async () => {
    const retrieverErr = Object.assign(new Error('boom'), { name: 'RetrieverError' });
    const r: Retriever = { retrieve: () => Promise.reject(retrieverErr) };
    await expect(queryImpl(makeDeps(r), 'q')).rejects.toBe(retrieverErr);
  });

  it.each(['EmbedderError', 'BreakerOpenError', 'AbortError'])(
    'passes on %s, so that a provider that is down is not told as a wrong question',
    async (name) => {
      const failure = Object.assign(new Error('from below'), { name });
      const deps = makeDeps({ retrieve: () => Promise.reject(failure) } as unknown as Retriever);
      await expect(queryImpl(deps, 'q')).rejects.toBe(failure);
    },
  );

  it('query_wraps_other_errors_in_PipelineError', async () => {
    const r: Retriever = { retrieve: () => Promise.reject(new Error('generic')) };
    await expect(queryImpl(makeDeps(r), 'q')).rejects.toBeInstanceOf(PipelineError);
  });

  it('query_uses_strategy_vector_with_no_rerank_no_recency_bias', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q');
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['strategy']).toBe('vector');
    expect(params['rerank']).toBe(false);
    expect(params['recency_bias']).toBe(false);
  });

  // M23 T0.1 — the answer/ask path must honor the caller-selected strategy.
  it('query_passes_strategy_to_retriever_when_provided', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', { strategy: 'hybrid' });
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['strategy']).toBe('hybrid');
  });

  it('query_defaults_strategy_to_vector_when_absent', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', {});
    const params = r.spy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['strategy']).toBe('vector');
  });

  // v9-M2 review round (ADR 0009). These two slots held
  // `query_forwards_onRetrieverFallback_to_retrieve_second_arg` and its
  // `..._passes_undefined_observer_when_absent` sibling. Both asserted forwarding along a
  // path nothing could reach after T1.1 deleted the dispatcher's fallback branches
  // (retriever-selection.ts:150,153) — the observer's only two invocation sites. Coverage
  // of a dead wire is indistinguishable from coverage of a live one, which is precisely
  // how the seam stayed green while being unreachable. Replaced by the inverse assertion:
  // retrieve is called with EXACTLY one argument, so a re-introduced 2nd positional
  // parameter cannot slip back in unobserved.
  it('query_calls_retrieve_with_exactly_one_argument', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', {});
    expect(r.spy.mock.calls[0]).toHaveLength(1);
  });
});
