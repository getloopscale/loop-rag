import { describe, expect, it } from 'vitest';

import {
  EmbedderError,
  MODEL_TO_DIMENSIONS,
  MODEL_TO_MAX_INPUT_TOKENS,
  MODEL_TO_TOKENIZER,
  STUB_DIM,
  createOpenAIEmbedder,
  createStubEmbedder,
  stubEmbed,
} from 'looprag-core/embedders';
import type {
  ChunkedEmbedding,
  Embedder,
  OpenAIEmbeddingModel,
  StubEmbedderOptions,
  OpenAIEmbedderOptions,
} from 'looprag-core/embedders';

describe('looprag-core/embedders subpath barrel (T4.1)', () => {
  it('exposes both factory functions', () => {
    expect(typeof createStubEmbedder).toBe('function');
    expect(typeof createOpenAIEmbedder).toBe('function');
  });

  it('exposes EmbedderError + stubEmbed + STUB_DIM (R0.3 backward compat)', () => {
    expect(EmbedderError.prototype).toBeInstanceOf(Error);
    expect(typeof stubEmbed).toBe('function');
    expect(STUB_DIM).toBe(1536);
  });

  it('exposes Matryoshka tables for advanced consumers', () => {
    expect(MODEL_TO_DIMENSIONS['text-embedding-3-small']).toEqual([512, 1536]);
    expect(MODEL_TO_TOKENIZER['text-embedding-3-large']).toBe('cl100k_base');
    expect(MODEL_TO_MAX_INPUT_TOKENS['text-embedding-3-small']).toBe(8191);
  });

  it('types Embedder + ChunkedEmbedding + OpenAIEmbeddingModel resolve', () => {
    const e: Embedder = createStubEmbedder();
    const opts: StubEmbedderOptions = { dimensions: 384 };
    const _embedder = createStubEmbedder(opts);
    void _embedder;
    const model: OpenAIEmbeddingModel = 'text-embedding-3-small';
    const ce: ChunkedEmbedding = {
      vector: [0, 0, 0],
      meta: { provider: 'stub', model: 'sha256-l2', dimensions: 3 },
    };
    const oa: OpenAIEmbedderOptions = { model, dimensions: 1536 };
    expect(typeof e.embed).toBe('function');
    expect(ce.vector).toHaveLength(3);
    expect(oa.model).toBe('text-embedding-3-small');
  });
});
