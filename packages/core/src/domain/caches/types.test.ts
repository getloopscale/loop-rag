import { describe, expect, it } from 'vitest';

import type { Cache } from './types.js';
import { CacheError } from './types.js';

describe('Cache port (M9 T1.1)', () => {
  it('a hand-rolled impl satisfies the Cache interface shape', async () => {
    const store = new Map<string, unknown>();
    const cache: Cache = {
      get<T>(ns: string, key: string): Promise<T | undefined> {
        return Promise.resolve(store.get(`${ns}:${key}`) as T | undefined);
      },
      set<T>(ns: string, key: string, value: T): Promise<void> {
        store.set(`${ns}:${key}`, value);
        return Promise.resolve();
      },
      delete(ns: string, key: string): Promise<void> {
        store.delete(`${ns}:${key}`);
        return Promise.resolve();
      },
    };

    await cache.set('ws1:ans:c1', 'k', { answer: 'hi' });
    expect(await cache.get('ws1:ans:c1', 'k')).toEqual({ answer: 'hi' });
    expect(await cache.get('ws1:ans:c1', 'missing')).toBeUndefined();
    await cache.delete('ws1:ans:c1', 'k');
    expect(await cache.get('ws1:ans:c1', 'k')).toBeUndefined();
  });

  it('CacheError carries name, message, cause, context', () => {
    const cause = new Error('boom');
    const err = new CacheError('cache backend failed', cause, { ns: 'ws1' });
    expect(err.name).toBe('CacheError');
    expect(err.message).toBe('cache backend failed');
    expect(err.cause).toBe(cause);
    expect(err.context).toEqual({ ns: 'ws1' });
  });
});
