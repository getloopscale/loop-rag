import { describe, expect, it, vi } from 'vitest';

import type { Embedder } from '../embedders/types.js';

import { createCachingEmbedder } from './caching-embedder.js';
import { createMemoryCache } from './memory-cache.js';

function fakeEmbedder(model = 'm1', provider: Embedder['provider'] = 'stub'): Embedder {
  return {
    provider,
    model,
    embed: vi.fn((t: string) => Promise.resolve([t.length, 0, 0])),
    embedBatch: vi.fn((ts: string[]) => Promise.resolve(ts.map((t) => [t.length, 0, 0]))),
  };
}

describe('createCachingEmbedder (M9 T2.1)', () => {
  it('returns the cached vector on a repeat embed (inner called once)', async () => {
    const inner = fakeEmbedder();
    const c = createCachingEmbedder(inner, createMemoryCache());
    const a = await c.embed('hello');
    const b = await c.embed('hello');
    expect(a).toEqual(b);
    expect(inner.embed).toHaveBeenCalledTimes(1);
  });

  it('embedBatch only embeds the misses', async () => {
    const inner = fakeEmbedder();
    const cache = createMemoryCache();
    const c = createCachingEmbedder(inner, cache);
    await c.embed('a'); // pre-cache 'a'
    (inner.embedBatch as ReturnType<typeof vi.fn>).mockClear();
    const res = await c.embedBatch(['a', 'b', 'c']);
    expect(res).toHaveLength(3);
    // only 'b' and 'c' are misses → inner.embedBatch called with 2 texts
    expect(inner.embedBatch).toHaveBeenCalledTimes(1);
    expect((inner.embedBatch as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toEqual(['b', 'c']);
  });

  it('passes through provider and model', () => {
    const inner = fakeEmbedder('text-embedding-3-small', 'openai');
    const c = createCachingEmbedder(inner, createMemoryCache());
    expect(c.provider).toBe('openai');
    expect(c.model).toBe('text-embedding-3-small');
  });

  it('key includes the model, not just the text (EC-5 — no cross-provider serve)', async () => {
    const cache = createMemoryCache();
    // Same text, two providers/models sharing one cache. The Cohere embedder
    // must compute its OWN vector (not serve OpenAI's), because the namespace
    // + key include the model.
    const openaiInner = fakeEmbedder('text-embedding-3-small', 'openai');
    const cohereInner = fakeEmbedder('embed-v4.0', 'cohere');
    await createCachingEmbedder(openaiInner, cache).embed('same text');
    await createCachingEmbedder(cohereInner, cache).embed('same text');
    expect(openaiInner.embed).toHaveBeenCalledTimes(1);
    expect(cohereInner.embed).toHaveBeenCalledTimes(1); // computed its own — no cross-serve
  });

  it('is fail-open: a rejecting cache still returns the inner vector', async () => {
    const inner = fakeEmbedder();
    const rejectingCache = {
      get: () => Promise.reject(new Error('cache down')),
      set: () => Promise.reject(new Error('cache down')),
      delete: () => Promise.resolve(),
    };
    const c = createCachingEmbedder(inner, rejectingCache);
    // Both get and set reject, but embed must still resolve with inner's vector.
    await expect(c.embed('x')).resolves.toEqual([1, 0, 0]);
    expect(inner.embed).toHaveBeenCalledTimes(1);
  });

  it('concurrent test: two concurrent embeds of the same uncached text both return the correct vector', async () => {
    const inner = fakeEmbedder();
    const c = createCachingEmbedder(inner, createMemoryCache());
    const [a, b] = await Promise.all([c.embed('race'), c.embed('race')]);
    expect(a).toEqual([4, 0, 0]);
    expect(b).toEqual([4, 0, 0]);
  });
});
