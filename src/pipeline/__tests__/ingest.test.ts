import { describe, expect, it, vi } from 'vitest';

import { ingestImpl } from '../ingest.js';
import { PipelineError } from '../types.js';
import type { Chunker } from '../../chunkers/types.js';
import type { Embedder } from '../../embedders/types.js';
import type { Loader } from '../../loaders/types.js';
import type { Retriever } from '../../retrievers/types.js';
import type { LlmProvider } from '../../llm-providers/types.js';

interface MockPool {
  query: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
}

interface MockClient {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function makeMockPool(opts: {
  clientQueryImpl?: (sql: string, params?: unknown[]) => unknown;
  poolQueryImpl?: (sql: string, params?: unknown[]) => unknown;
} = {}): MockPool & { client: MockClient } {
  const clientImpl = opts.clientQueryImpl ?? (() => ({ rows: [] }));
  const poolImpl = opts.poolQueryImpl ?? (() => ({ rows: [] }));
  const client: MockClient = {
    query: vi.fn((sql: string, params?: unknown[]) =>
      Promise.resolve(clientImpl(sql, params)),
    ),
    release: vi.fn(),
  };
  const pool: MockPool & { client: MockClient } = {
    client,
    query: vi.fn((sql: string, params?: unknown[]) =>
      Promise.resolve(poolImpl(sql, params)),
    ),
    connect: vi.fn(() => Promise.resolve(client)),
  };
  return pool;
}

const fakeLoader: Loader<string> = {
  async *load(_input: string) {
    yield {
      sourceUri: 'inline://test',
      chunkIndex: 0,
      text: 'first chunk text',
      meta: { sourceUri: 'inline://test', chunkIndex: 0 },
    };
    yield {
      sourceUri: 'inline://test',
      chunkIndex: 1,
      text: 'second chunk text',
      meta: { sourceUri: 'inline://test', chunkIndex: 1 },
    };
  },
};

const fakeChunker: Chunker<unknown> = {
  async *chunk(input) {
    let i = 0;
    for await (const loaded of input) {
      const text = (loaded as { text: string }).text;
      yield {
        text,
        tokenCount: 10,
        meta: { sourceUri: 'inline://test', chunkIndex: i },
      };
      i++;
    }
  },
};

function makeFakeEmbedder(dim: number): Embedder {
  return {
    provider: 'stub',
    model: 'fake-test',
    async embed(_text: string) {
      return new Array(dim).fill(0.1) as number[];
    },
    async embedBatch(texts: string[]) {
      return texts.map(() => new Array(dim).fill(0.1) as number[]);
    },
  };
}

const fakeRetriever: Retriever = {
  retrieve: () => Promise.resolve([]),
};

const fakeLlmProvider: LlmProvider = {
  generate: () => Promise.resolve({ text: '', finishReason: 'stop' as const }),
};

function makeDeps(pool: MockPool, embedderDim = 1536) {
  return {
    pool: pool as unknown as Parameters<typeof ingestImpl>[0]['pool'],
    loader: fakeLoader as Loader<unknown>,
    chunker: fakeChunker,
    embedder: makeFakeEmbedder(embedderDim),
    retriever: fakeRetriever,
    llmProvider: fakeLlmProvider,
  };
}

describe('ingestImpl (R1.5 T3.2)', () => {
  it('ingest_creates_document_record_with_processing_status', async () => {
    const pool = makeMockPool();
    const deps = makeDeps(pool);
    await ingestImpl(deps, { source: 'hi', collection_id: 'col_test123456789012345678' });
    const firstCall = pool.query.mock.calls[0]?.[0] as string;
    expect(firstCall).toContain('INSERT INTO documents');
    expect(firstCall).toContain("'processing'");
  });

  it('ingest_loader_to_chunker_to_embedder_flow_invoked', async () => {
    const pool = makeMockPool();
    const deps = makeDeps(pool);
    const r = await ingestImpl(deps, { source: 'hi', collection_id: 'col_test123456789012345678' });
    expect(r.chunk_count).toBe(2);
    expect(r.embedding_dim).toBe(1536);
  });

  it('ingest_batched_embed_uses_embedBatch_not_embed', async () => {
    const pool = makeMockPool();
    const embedder = makeFakeEmbedder(1536);
    const embedSpy = vi.spyOn(embedder, 'embed');
    const embedBatchSpy = vi.spyOn(embedder, 'embedBatch');
    await ingestImpl({ ...makeDeps(pool), embedder }, { source: 'hi', collection_id: 'col_test123456789012345678' });
    expect(embedSpy).not.toHaveBeenCalled();
    expect(embedBatchSpy).toHaveBeenCalledTimes(1);
  });

  it('ingest_returns_doc_id_with_doc_prefix_per_R0_1', async () => {
    const pool = makeMockPool();
    const r = await ingestImpl(makeDeps(pool), { source: 'hi', collection_id: 'col_test123456789012345678' });
    expect(r.doc_id).toMatch(/^doc_/);
  });

  it('ingest_updates_status_to_completed_on_success', async () => {
    const pool = makeMockPool();
    await ingestImpl(makeDeps(pool), { source: 'hi', collection_id: 'col_test123456789012345678' });
    const updateCalls = pool.query.mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes("status='completed'"),
    );
    expect(updateCalls).toHaveLength(1);
  });

  it('ingest_updates_status_to_failed_and_throws_PipelineError_on_loader_error', async () => {
    const pool = makeMockPool();
    const brokenLoader: Loader<unknown> = {
      async *load() {
        throw new Error('loader bombed');
      },
    };
    await expect(
      ingestImpl({ ...makeDeps(pool), loader: brokenLoader }, { source: 'hi', collection_id: 'col_test123456789012345678' }),
    ).rejects.toBeInstanceOf(PipelineError);
    const failedCalls = pool.query.mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes("status='failed'"),
    );
    expect(failedCalls).toHaveLength(1);
  });

  it('ingest_wraps_embedder_error_in_PipelineError', async () => {
    const pool = makeMockPool();
    const brokenEmbedder: Embedder = {
      provider: 'stub',
      model: 'broken',
      embed: () => Promise.resolve([]),
      embedBatch: () => Promise.reject(new Error('embedder bombed')),
    };
    await expect(
      ingestImpl({ ...makeDeps(pool), embedder: brokenEmbedder }, {
        source: 'hi',
        collection_id: 'col_test123456789012345678',
      }),
    ).rejects.toBeInstanceOf(PipelineError);
  });

  it('ingest_throws_when_loader_yields_zero_chunks', async () => {
    const pool = makeMockPool();
    const emptyLoader: Loader<unknown> = {
      async *load() {
        return;
      },
    };
    await expect(
      ingestImpl({ ...makeDeps(pool), loader: emptyLoader }, { source: 'hi', collection_id: 'col_test123456789012345678' }),
    ).rejects.toBeInstanceOf(PipelineError);
  });

  it('EC-1: ingest_dim_guard_throws_PipelineError_on_mismatch', async () => {
    const pool = makeMockPool();
    const deps = makeDeps(pool, /* embedderDim */ 384);
    let caught: unknown;
    try {
      await ingestImpl(deps, { source: 'hi', collection_id: 'col_test123456789012345678' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PipelineError);
    const err = caught as PipelineError;
    expect(err.message).toMatch(/dimensions do not match/i);
    expect(err.context?.['expected']).toBe(1536);
    expect(err.context?.['actual']).toBe(384);
    // Verify NO chunks were inserted — pool.connect was never called
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('EC-2: ingest_rolls_back_chunks_on_mid_batch_INSERT_failure', async () => {
    let chunksInsertCount = 0;
    const pool = makeMockPool({
      clientQueryImpl: (sql: string) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO chunks')) {
          chunksInsertCount++;
          if (chunksInsertCount === 2) {
            throw new Error('pgvector pretend-failure mid-batch');
          }
          return { rows: [] };
        }
        return { rows: [] };
      },
    });
    await expect(
      ingestImpl(makeDeps(pool), { source: 'hi', collection_id: 'col_test123456789012345678' }),
    ).rejects.toBeInstanceOf(PipelineError);
    // Verify ROLLBACK was issued
    const rollbackCalls = pool.client.query.mock.calls.filter(
      (c) => c[0] === 'ROLLBACK',
    );
    expect(rollbackCalls).toHaveLength(1);
    // Verify COMMIT was NOT issued (transaction rolled back)
    const commitCalls = pool.client.query.mock.calls.filter(
      (c) => c[0] === 'COMMIT',
    );
    expect(commitCalls).toHaveLength(0);
    // Verify documents.status='failed' was attempted
    const failedCalls = pool.query.mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes("status='failed'"),
    );
    expect(failedCalls).toHaveLength(1);
  });

  // R1.5.x T1.4 — F-arch-1 fix: provider + model must come from injected
  // Embedder identity, NOT hardcoded 'stub'/'pipeline' literals.
  it('ingest_persists_embedder_provider_in_embeddings_INSERT_params', async () => {
    const pool = makeMockPool();
    const openaiLikeEmbedder: Embedder = {
      provider: 'openai',
      model: 'text-embedding-3-small',
      embed: () => Promise.resolve(new Array(1536).fill(0.1) as number[]),
      embedBatch: (texts: string[]) =>
        Promise.resolve(texts.map(() => new Array(1536).fill(0.1) as number[])),
    };
    await ingestImpl({ ...makeDeps(pool), embedder: openaiLikeEmbedder }, { source: 'hi', collection_id: 'col_test123456789012345678' });
    const embeddingsInsert = pool.client.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('INSERT INTO embeddings'),
    );
    expect(embeddingsInsert).toBeDefined();
    const params = embeddingsInsert![1] as unknown[];
    // params: [embeddingId, chunkId, provider, model, dimensions, vector]
    expect(params[2]).toBe('openai');
    expect(params[3]).toBe('text-embedding-3-small');
    // Defense: no leftover hardcoded literals
    expect(params[2]).not.toBe('stub');
    expect(params[3]).not.toBe('pipeline');
  });

  // R1.5.x T2.3 — F-dom-1 fix: ingest catch unwraps typed Loader/Chunker/
  // Embedder errors (parity with query.ts + answer.ts per Inquebrável Rule 8).
  it('ingest_propagates_LoaderError_unwrapped_not_wrapped_in_PipelineError', async () => {
    // Build a Loader that throws an Error with name='LoaderError'
    // (matching the LoaderError shape from src/loaders/types.ts)
    const loaderErr = new Error('synthetic load failure');
    loaderErr.name = 'LoaderError';
    const brokenLoader: Loader<unknown> = {
      // eslint-disable-next-line require-yield
      async *load() {
        throw loaderErr;
      },
    };
    const pool = makeMockPool();
    let caught: unknown;
    try {
      await ingestImpl(
        { ...makeDeps(pool), loader: brokenLoader },
        { source: 'hi', collection_id: 'col_test123456789012345678' },
      );
    } catch (e) {
      caught = e;
    }
    // F-dom-1 fix: caught error MUST be the LoaderError verbatim, NOT
    // wrapped in PipelineError. Restores parity with query.ts / answer.ts.
    expect(caught).toBe(loaderErr);
    expect((caught as Error).name).toBe('LoaderError');
    expect(caught).not.toBeInstanceOf(PipelineError);
  });

  // R1.5.x T2.1 — F-arch-2 fix: collection_id is REQUIRED (TS type) +
  // runtime guard against `as any` bypass.
  it('ingest_throws_PipelineError_on_empty_collection_id', async () => {
    const pool = makeMockPool();
    const deps = makeDeps(pool);
    let caught: unknown;
    try {
      // Forcibly violate via `as any` to simulate JSON-deserialized input
      await ingestImpl(deps, { source: 'hi', collection_id: '' } as never);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(PipelineError);
    expect((caught as PipelineError).message).toMatch(/collection_id/i);
  });

  it('ingest_persists_embedder_model_per_injected_identity', async () => {
    const pool = makeMockPool();
    const largeEmbedder: Embedder = {
      provider: 'openai',
      model: 'text-embedding-3-large',
      embed: () => Promise.resolve(new Array(1536).fill(0.2) as number[]),
      embedBatch: (texts: string[]) =>
        Promise.resolve(texts.map(() => new Array(1536).fill(0.2) as number[])),
    };
    await ingestImpl({ ...makeDeps(pool), embedder: largeEmbedder }, { source: 'hi', collection_id: 'col_test123456789012345678' });
    const embeddingsInsert = pool.client.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('INSERT INTO embeddings'),
    );
    const params = embeddingsInsert![1] as unknown[];
    expect(params[3]).toBe('text-embedding-3-large');
  });
});
