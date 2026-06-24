import { describe, expect, it } from 'vitest';

import { createNoopCache } from './noop-cache.js';

describe('createNoopCache (M9 T1.3)', () => {
  it('always misses — a set is discarded, a get returns undefined', async () => {
    const c = createNoopCache();
    await c.set('ns', 'k', 'value');
    expect(await c.get('ns', 'k')).toBeUndefined();
  });

  it('delete is a no-op (never throws)', async () => {
    const c = createNoopCache();
    await expect(c.delete('ns', 'k')).resolves.toBeUndefined();
  });
});
