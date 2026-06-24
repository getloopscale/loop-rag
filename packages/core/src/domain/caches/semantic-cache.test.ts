import { describe, expect, it } from 'vitest';

import { createMemoryCache } from './memory-cache.js';
import {
  cosineSimilarity,
  semanticLookup,
  semanticNamespace,
  semanticStore,
} from './semantic-cache.js';

describe('semantic cache (M9 T5.1)', () => {
  it('cosineSimilarity of identical vectors is 1', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6);
  });

  it('cosineSimilarity handles a zero/empty vector as 0', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('lookup hits an entry above the threshold', async () => {
    const cache = createMemoryCache();
    const ns = semanticNamespace('wsA', 'c1', 0);
    await semanticStore(cache, ns, [1, 0, 0], { answer: 'cached' });
    const hit = await semanticLookup<{ answer: string }>(cache, ns, [0.99, 0.01, 0], 0.95);
    expect(hit).toEqual({ answer: 'cached' });
  });

  it('lookup misses an entry below the threshold', async () => {
    const cache = createMemoryCache();
    const ns = semanticNamespace('wsA', 'c1', 0);
    await semanticStore(cache, ns, [1, 0, 0], { answer: 'cached' });
    const miss = await semanticLookup(cache, ns, [0, 1, 0], 0.95); // orthogonal
    expect(miss).toBeUndefined();
  });

  it('namespace includes the epoch — an epoch bump makes prior entries unreachable (EC-6)', async () => {
    const cache = createMemoryCache();
    const ns0 = semanticNamespace('wsA', 'c1', 0);
    await semanticStore(cache, ns0, [1, 0, 0], { answer: 'epoch0' });
    // After a mutation bumps the epoch to 1, the lookup namespace changes:
    const ns1 = semanticNamespace('wsA', 'c1', 1);
    expect(ns1).not.toBe(ns0);
    const miss = await semanticLookup(cache, ns1, [1, 0, 0], 0.95);
    expect(miss).toBeUndefined(); // prior (epoch 0) entry is unreachable
  });

  it('the index is bounded (oldest entries drop)', async () => {
    const cache = createMemoryCache();
    const ns = semanticNamespace('wsA', 'c1', 0);
    // store 3 entries with maxEntries=2 → only the last 2 survive
    await semanticStore(cache, ns, [1, 0, 0], { id: 1 }, undefined, 2);
    await semanticStore(cache, ns, [0, 1, 0], { id: 2 }, undefined, 2);
    await semanticStore(cache, ns, [0, 0, 1], { id: 3 }, undefined, 2);
    expect(await semanticLookup(cache, ns, [1, 0, 0], 0.95)).toBeUndefined(); // id:1 dropped
    expect(await semanticLookup(cache, ns, [0, 0, 1], 0.95)).toEqual({ id: 3 });
  });
});
