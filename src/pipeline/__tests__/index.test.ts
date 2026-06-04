import { describe, expect, it } from 'vitest';

import {
  createAnswerPipeline,
  PipelineError,
} from '@usetheo/rag/pipeline';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import type { Loader } from '../../loaders/types.js';
import type { Chunker } from '../../chunkers/types.js';
import type { Embedder } from '../../embedders/types.js';
import type { Retriever } from '../../retrievers/types.js';
import type { Pool } from 'pg';

function makeDeps() {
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
    retriever: { retrieve: () => Promise.resolve([]) } as Retriever,
    llmProvider: createStubLlmProvider(),
  };
}

describe('createAnswerPipeline factory (R1.5 T3.5)', () => {
  it('createAnswerPipeline_validates_all_6_deps_required', () => {
    const full = makeDeps();
    for (const key of ['pool', 'loader', 'chunker', 'embedder', 'retriever', 'llmProvider'] as const) {
      const missing = { ...full };
      delete (missing as Record<string, unknown>)[key];
      expect(() => createAnswerPipeline(missing))
        .toThrow(PipelineError);
    }
  });

  it('createAnswerPipeline_returns_Pipeline_with_3_methods', () => {
    const pipeline = createAnswerPipeline(makeDeps());
    expect(typeof pipeline.ingest).toBe('function');
    expect(typeof pipeline.query).toBe('function');
    expect(typeof pipeline.answer).toBe('function');
  });

  it('createAnswerPipeline_smoke_query_returns_empty_with_fake_retriever', async () => {
    const pipeline = createAnswerPipeline(makeDeps());
    const chunks = await pipeline.query('hello');
    expect(chunks).toEqual([]);
  });

  it('package_json_exports_resolve_smoke_import', () => {
    // Already exercised by the top-level import; this test just exists
    // to make the contract visible.
    expect(typeof createAnswerPipeline).toBe('function');
    expect(typeof PipelineError).toBe('function');
  });
});
