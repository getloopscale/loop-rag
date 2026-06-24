import { describe, expect, it } from 'vitest';

import { createMemoryCache } from './memory-cache.js';

describe('createMemoryCache (M9 T1.2)', () => {
  it('get returns the set value', async () => {
    const c = createMemoryCache();
    await c.set('ns', 'k', { v: 1 });
    expect(await c.get('ns', 'k')).toEqual({ v: 1 });
  });

  it('ttl expires with an injected clock', async () => {
    let now = 1_000;
    const c = createMemoryCache({ clock: () => now });
    await c.set('ns', 'k', 'val', 500); // expires at 1500
    now = 1_499;
    expect(await c.get('ns', 'k')).toBe('val'); // just before expiry
    now = 1_501;
    expect(await c.get('ns', 'k')).toBeUndefined(); // after expiry → miss
  });

  it('lru evicts the oldest entry over the size bound', async () => {
    const c = createMemoryCache({ maxEntries: 2 });
    await c.set('ns', 'a', 1);
    await c.set('ns', 'b', 2);
    await c.set('ns', 'c', 3); // evicts 'a' (oldest)
    expect(await c.get('ns', 'a')).toBeUndefined();
    expect(await c.get('ns', 'b')).toBe(2);
    expect(await c.get('ns', 'c')).toBe(3);
  });

  it('a read marks recency so the recently-read key is not the next evicted', async () => {
    const c = createMemoryCache({ maxEntries: 2 });
    await c.set('ns', 'a', 1);
    await c.set('ns', 'b', 2);
    await c.get('ns', 'a'); // 'a' becomes most-recent
    await c.set('ns', 'c', 3); // evicts 'b' (now oldest), not 'a'
    expect(await c.get('ns', 'a')).toBe(1);
    expect(await c.get('ns', 'b')).toBeUndefined();
  });

  it('is multi-tenant isolated by ns', async () => {
    const c = createMemoryCache();
    await c.set('wsA:ans:c1', 'k', 'A-secret');
    expect(await c.get('wsB:ans:c1', 'k')).toBeUndefined();
  });

  it('get/set/delete are fail-open — they resolve, never reject', async () => {
    // The Map backend does not throw; the try/catch in memory-cache is the
    // defensive half of the fail-open invariant. The honest assertion here is
    // that the hot-path methods never reject under normal use (the throwing-
    // backend fail-open is exercised against real I/O in the PG impl, T6.1).
    const c = createMemoryCache();
    await expect(c.set('ns', 'k', { v: 1 })).resolves.toBeUndefined();
    await expect(c.get('ns', 'k')).resolves.toEqual({ v: 1 });
    await expect(c.delete('ns', 'k')).resolves.toBeUndefined();
    await expect(c.get('ns', 'k')).resolves.toBeUndefined();
  });

  it('concurrent test: Promise.all of interleaved set/get on distinct keys keeps each value', async () => {
    const c = createMemoryCache();
    const keys = Array.from({ length: 50 }, (_, i) => `k${i}`);
    await Promise.all(keys.map((k, i) => c.set('ns', k, i)));
    const got = await Promise.all(keys.map((k) => c.get<number>('ns', k)));
    expect(got).toEqual(keys.map((_, i) => i));
  });
});
