import type { Cache } from 'looprag/caches';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { resolveCache } from './cache-selection.js';

const fakePool = {} as Pool;

describe('resolveCache (M9 T1.3 + T6.2)', () => {
  it('explicit injection wins over env/pool', () => {
    const explicit = { get: () => Promise.resolve(undefined) } as unknown as Cache;
    expect(resolveCache({ explicit, env: { LOOPKNOWLEDGE_CACHE: 'off' } })).toBe(explicit);
  });

  it('LOOPKNOWLEDGE_CACHE=off returns a no-op cache (always misses)', async () => {
    const c = resolveCache({ env: { LOOPKNOWLEDGE_CACHE: 'off' } });
    await c.set('ns', 'k', 'v');
    expect(await c.get('ns', 'k')).toBeUndefined();
  });

  it('default (no env) returns an in-memory cache that stores', async () => {
    const c = resolveCache({ env: {} });
    await c.set('ns', 'k', 'v');
    expect(await c.get('ns', 'k')).toBe('v');
  });

  it('LOOPKNOWLEDGE_CACHE=postgres with a pool returns a working cache (PG impl)', async () => {
    // The PG impl is exercised against a mock pool in cache-store-pg.test.ts;
    // here we only assert selection resolves to a Cache (no throw).
    const c = resolveCache({ env: { LOOPKNOWLEDGE_CACHE: 'postgres' }, pool: fakePool });
    expect(typeof c.get).toBe('function');
    expect(typeof c.set).toBe('function');
  });

  it('LOOPKNOWLEDGE_CACHE=postgres WITHOUT a pool falls back to in-memory', async () => {
    const c = resolveCache({ env: { LOOPKNOWLEDGE_CACHE: 'postgres' } });
    await c.set('ns', 'k', 'v');
    expect(await c.get('ns', 'k')).toBe('v'); // memory stores → proves fallback
  });
});
