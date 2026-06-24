/**
 * M9 — `Cache` selection helper. Mirrors `analytics-selection.ts` at the role
 * level. Selection rule (plan cache-layer ADR D1/D4):
 *   1. Explicit injection via `opts.explicit` wins (test seam).
 *   2. Else `LOOPKNOWLEDGE_CACHE=off` → no-op cache (disables the whole layer).
 *   3. Else `LOOPKNOWLEDGE_CACHE=postgres` (+ pool) → Postgres-backed cache (T6.2).
 *   4. Else → in-memory cache (default; single-node, zero new dep).
 *
 * The cache is ALWAYS resolved (in-memory default), so callers never see
 * `undefined`. Pure selection, no side-effects.
 */
import { type Cache, createMemoryCache, createNoopCache } from 'looprag/caches';
import type { Pool } from 'pg';

import type { Logger } from '../shared/logger.js';
import { createPostgresCache } from '../store/cache-store-pg.js';

export interface ResolveCacheOptions {
  /** Explicit Cache injection (test seam). Wins over env/pool. */
  readonly explicit?: Cache | undefined;
  /** Postgres pool — required for the `postgres` backend. */
  readonly pool?: Pool | undefined;
  /** Logger for fail-open warnings on the pg cache. */
  readonly logger?: Logger | undefined;
  /** Env source. Defaults to `process.env`. */
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export function resolveCache(opts: ResolveCacheOptions = {}): Cache {
  if (opts.explicit !== undefined) return opts.explicit;
  const env = opts.env ?? process.env;
  const mode = env['LOOPKNOWLEDGE_CACHE'];
  if (mode === 'off') return createNoopCache();
  if (mode === 'postgres' && opts.pool !== undefined) {
    return createPostgresCache(opts.pool, opts.logger);
  }
  // Default (and `postgres` without a pool): in-memory.
  return createMemoryCache();
}
