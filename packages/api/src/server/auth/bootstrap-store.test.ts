/**
 * M12 T1.1 — bootstrap-store unit tests. A fake pool with an in-memory
 * `consumed` flag proves the consume-first single-flip (compare-and-set)
 * without Postgres.
 */
import { describe, expect, it } from 'vitest';

import { type BootstrapPool, consumeBootstrap, isBootstrapAllowed } from './bootstrap-store.js';

/** A fake pool honoring the two exact SQL statements the store issues. */
function fakePool(initial: { present: boolean; consumed: boolean }): BootstrapPool {
  const state = { ...initial };
  const query = (sql: string): Promise<{ rows: Record<string, unknown>[] }> => {
    if (sql.includes('SELECT consumed')) {
      return Promise.resolve({ rows: state.present ? [{ consumed: state.consumed }] : [] });
    }
    // UPDATE ... WHERE id=1 AND consumed=false RETURNING id (compare-and-set)
    if (state.present && !state.consumed) {
      state.consumed = true;
      return Promise.resolve({ rows: [{ id: 1 }] });
    }
    return Promise.resolve({ rows: [] });
  };
  return { query } as unknown as BootstrapPool;
}

describe('isBootstrapAllowed', () => {
  it('true when the row exists and is not consumed', async () => {
    await expect(isBootstrapAllowed(fakePool({ present: true, consumed: false }))).resolves.toBe(true);
  });

  it('false when consumed', async () => {
    await expect(isBootstrapAllowed(fakePool({ present: true, consumed: true }))).resolves.toBe(false);
  });

  it('false (fail-closed) when the seed row is missing', async () => {
    await expect(isBootstrapAllowed(fakePool({ present: false, consumed: false }))).resolves.toBe(false);
  });
});

describe('consumeBootstrap — compare-and-set single-flip', () => {
  it('flips once: returns true then false (no double-consume)', async () => {
    const pool = fakePool({ present: true, consumed: false });
    await expect(consumeBootstrap(pool)).resolves.toBe(true);
    await expect(consumeBootstrap(pool)).resolves.toBe(false);
  });

  it('returns false when already consumed', async () => {
    await expect(consumeBootstrap(fakePool({ present: true, consumed: true }))).resolves.toBe(false);
  });
});
