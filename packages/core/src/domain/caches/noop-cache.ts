/**
 * No-op `Cache` — used when caching is disabled (`LOOPKNOWLEDGE_CACHE=off`).
 *
 * Per plan cache-layer (M9) T1.3: every `get` is a miss, every `set`/`delete`
 * a discard. This lets every call site stay unconditional (no scattered
 * `if (cache)` branches) — disabling the layer is a backend swap, not a code
 * path change. Mirrors `createNoopAnalyticsSink` (M5).
 */

import type { Cache } from './types.js';

export function createNoopCache(): Cache {
  return {
    get<T>(): Promise<T | undefined> {
      return Promise.resolve(undefined);
    },
    set(): Promise<void> {
      return Promise.resolve();
    },
    delete(): Promise<void> {
      return Promise.resolve();
    },
  };
}
