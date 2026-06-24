import { describe, expect, it } from 'vitest';

import { createCohereEmbedder, type CohereEmbedClient } from './cohere-embedder.js';
import { EmbedderError } from './types.js';

/** Fake Cohere v2 client recording the embed params + returning fixed vectors. */
function fakeClient(vectorsPerCall: number[][] = [[0.1, 0.2]]): {
  client: CohereEmbedClient;
  calls: Record<string, unknown>[];
} {
  const calls: Record<string, unknown>[] = [];
  const client: CohereEmbedClient = {
    embed: (params) => {
      calls.push(params);
      return Promise.resolve({ embeddings: { float: vectorsPerCall } });
    },
  };
  return { client, calls };
}

describe('createCohereEmbedder', () => {
  it('exposes provider "cohere" and the resolved model', () => {
    const { client } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client, model: 'embed-english-v3.0' });
    expect(e.provider).toBe('cohere');
    expect(e.model).toBe('embed-english-v3.0');
  });

  it('embed (query) uses inputType search_query (EC-4)', async () => {
    const { client, calls } = fakeClient([[0.1, 0.2]]);
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const vec = await e.embed('capital of France?');
    expect(calls[0]!['inputType']).toBe('search_query');
    expect(calls[0]!['texts']).toEqual(['capital of France?']);
    expect(vec).toEqual([0.1, 0.2]);
  });

  it('embedBatch (documents) uses inputType search_document (EC-4)', async () => {
    const { client, calls } = fakeClient([[0.1, 0.2], [0.3, 0.4]]);
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const vecs = await e.embedBatch(['doc a', 'doc b']);
    expect(calls[0]!['inputType']).toBe('search_document');
    expect(calls[0]!['texts']).toEqual(['doc a', 'doc b']);
    expect(vecs).toEqual([[0.1, 0.2], [0.3, 0.4]]);
  });

  it('requests float embedding types', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    await e.embed('q');
    expect(calls[0]!['embeddingTypes']).toEqual(['float']);
  });

  it('defaults to embed-v4.0 and sends outputDimension 1536 to match the schema (F-arch HIGH)', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    expect(e.model).toBe('embed-v4.0');
    await e.embed('q');
    expect(calls[0]!['outputDimension']).toBe(1536);
  });

  it('honors a custom dimensions option', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client, dimensions: 1024 });
    await e.embed('q');
    expect(calls[0]!['outputDimension']).toBe(1024);
  });

  it('throws EmbedderError when a batch exceeds the 96-text limit', async () => {
    const { client } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    const tooMany = Array.from({ length: 97 }, (_, i) => `t${i}`);
    await expect(e.embedBatch(tooMany)).rejects.toBeInstanceOf(EmbedderError);
  });

  it('returns [] for an empty batch without calling the client', async () => {
    const { client, calls } = fakeClient();
    const e = createCohereEmbedder({ apiKey: 'k', client });
    expect(await e.embedBatch([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('wraps a client error in EmbedderError', async () => {
    const client: CohereEmbedClient = { embed: () => Promise.reject(new Error('boom')) };
    const e = createCohereEmbedder({ apiKey: 'k', client, maxRetries: 0 });
    await expect(e.embed('q')).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws EmbedderError when the response is missing float embeddings', async () => {
    const client: CohereEmbedClient = { embed: () => Promise.resolve({ embeddings: {} }) };
    const e = createCohereEmbedder({ apiKey: 'k', client, maxRetries: 0 });
    await expect(e.embed('q')).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws EmbedderError on count mismatch (defensive guard)', async () => {
    const client: CohereEmbedClient = {
      embed: () => Promise.resolve({ embeddings: { float: [[0.1]] } }),
    };
    const e = createCohereEmbedder({ apiKey: 'k', client, maxRetries: 0 });
    await expect(e.embedBatch(['a', 'b'])).rejects.toBeInstanceOf(EmbedderError);
  });

  it('throws when apiKey is missing and no client is injected', () => {
    expect(() => createCohereEmbedder({ apiKey: '' })).toThrow(EmbedderError);
  });
});
