import { describe, expect, it } from 'vitest';

import OpenAI, {
  APIError,
  APIUserAbortError,
  AuthenticationError,
  RateLimitError,
} from 'openai';

import type { EmbeddingCreateParams } from 'openai/resources/embeddings';
import type { CreateEmbeddingResponse } from 'openai/resources/embeddings';

describe('openai 6.x smoke (T0.4)', () => {
  it('default export is the OpenAI client class', () => {
    expect(typeof OpenAI).toBe('function');
    expect(OpenAI.name).toBe('OpenAI');
  });

  it('error class hierarchy exposes APIError + named subclasses', () => {
    expect(typeof APIError).toBe('function');
    expect(typeof AuthenticationError).toBe('function');
    expect(typeof RateLimitError).toBe('function');
    expect(typeof APIUserAbortError).toBe('function');
  });

  it('EmbeddingCreateParams type accepts { model, input, dimensions } (EC-5)', () => {
    const params: EmbeddingCreateParams = {
      model: 'text-embedding-3-small',
      input: ['hello', 'world'],
      dimensions: 1536,
    };
    expect(params.model).toBe('text-embedding-3-small');
    expect(Array.isArray(params.input)).toBe(true);
    expect(params.dimensions).toBe(1536);
  });

  it('CreateEmbeddingResponse type exposes data: Array<{ embedding: number[] }> (EC-5)', () => {
    const fake: CreateEmbeddingResponse = {
      object: 'list',
      model: 'text-embedding-3-small',
      data: [
        { object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] },
      ],
      usage: { prompt_tokens: 1, total_tokens: 1 },
    };
    const vectors = fake.data.map((d) => d.embedding);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toEqual([0.1, 0.2, 0.3]);
  });
});
