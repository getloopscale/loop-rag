import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createPostgresCache } from './cache-store-pg.js';

function mockPool(queryImpl: (sql: string, params: unknown[]) => unknown): Pool {
  return { query: vi.fn(queryImpl) } as unknown as Pool;
}

describe('createPostgresCache (M9 T6.1)', () => {
  it('get returns the value for an unexpired row', async () => {
    const pool = mockPool(() => ({ rows: [{ value: { answer: 'hi' } }] }));
    const c = createPostgresCache(pool);
    expect(await c.get('wsA:ans:c1', 'k')).toEqual({ answer: 'hi' });
    // workspace + namespace split correctly
    const call = (pool.query as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(call[1]).toEqual(['wsA', 'ans:c1', 'k']);
  });

  it('get skips an expired row (returns undefined)', async () => {
    // SQL filters expired rows → empty result set.
    const pool = mockPool(() => ({ rows: [] }));
    const c = createPostgresCache(pool);
    expect(await c.get('wsA:ans:c1', 'k')).toBeUndefined();
  });

  it('set upserts with ON CONFLICT DO UPDATE (race-safe)', async () => {
    let sqlSeen = '';
    const pool = mockPool((sql) => {
      sqlSeen = sql;
      return { rows: [] };
    });
    const c = createPostgresCache(pool);
    await c.set('wsA:ans:c1', 'k', { answer: 'hi' }, 1000);
    expect(sqlSeen).toContain('ON CONFLICT');
    expect(sqlSeen).toContain('DO UPDATE');
  });

  it('get is fail-open when the pool throws (returns undefined, no reject)', async () => {
    const pool = mockPool(() => {
      throw new Error('pool unreachable');
    });
    const c = createPostgresCache(pool);
    await expect(c.get('wsA:ans:c1', 'k')).resolves.toBeUndefined();
  });

  it('set swallows a pool error (fail-open, no reject)', async () => {
    const pool = mockPool(() => {
      throw new Error('pool unreachable');
    });
    const c = createPostgresCache(pool);
    await expect(c.set('wsA:ans:c1', 'k', { x: 1 })).resolves.toBeUndefined();
  });

  it('roundtrips a JSON-serializable value through jsonb (EC-2)', async () => {
    let stored: unknown;
    const pool = mockPool((sql, params) => {
      if (sql.includes('INSERT')) {
        stored = JSON.parse(params[3] as string);
        return { rows: [] };
      }
      return { rows: [{ value: stored }] };
    });
    const c = createPostgresCache(pool);
    const answer = { id: 'ans_1', answer: 'hello', citations: [] };
    await c.set('wsA:ans:c1', 'k', answer);
    expect(await c.get('wsA:ans:c1', 'k')).toEqual(answer);
  });
});
