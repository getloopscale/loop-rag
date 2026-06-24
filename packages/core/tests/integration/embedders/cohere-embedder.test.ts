/**
 * M7 — LIVE integration test for the Cohere Embedder.
 * Env-gated by COHERE_API_KEY (EC-2). Skips when the key is absent.
 * Proves the asymmetric search_query / search_document paths both return
 * real vectors of a consistent dimension.
 */
import { describe, expect, it } from 'vitest';

import { createCohereEmbedder } from '../../../src/domain/embedders/cohere-embedder.js';

describe('Cohere Embedder (live)', () => {
  it.skipIf(!process.env['COHERE_API_KEY'])(
    'embed (query) and embedBatch (docs) return same-dimension vectors',
    async () => {
      const e = createCohereEmbedder({ apiKey: process.env['COHERE_API_KEY']! });
      expect(e.provider).toBe('cohere');

      const q = await e.embed('What is the capital of France?');
      const docs = await e.embedBatch(['Paris is the capital of France.', 'Berlin is in Germany.']);

      expect(q.length).toBeGreaterThan(0);
      expect(docs).toHaveLength(2);
      // query + document vectors must share the same dimensionality to be comparable
      expect(docs[0]!.length).toBe(q.length);
      expect(docs[1]!.length).toBe(q.length);
    },
    30_000,
  );
});
