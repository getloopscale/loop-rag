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

  // ROADMAP-v7 M5 — the fallback observer is forwarded to retrieve's 2nd arg, so a
  // dispatching retriever can surface a graph/global→vector fallback on the answer path.
  it('query_forwards_onRetrieverFallback_to_retrieve_second_arg', async () => {
    const r = makeFakeRetriever();
    const observer = vi.fn();
    await queryImpl(makeDeps(r), 'q', { onRetrieverFallback: observer });
    // The SAME observer instance is threaded through as the 2nd positional arg.
    expect(r.spy.mock.calls[0]?.[1]).toBe(observer);
  });

  it('query_passes_undefined_observer_when_absent_byte_identical', async () => {
    const r = makeFakeRetriever();
    await queryImpl(makeDeps(r), 'q', {});
    // No observer requested → retrieve is called with `undefined` as the 2nd arg (unobserved).
    expect(r.spy.mock.calls[0]?.[1]).toBeUndefined();
  });
});
