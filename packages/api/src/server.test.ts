/**
 * Unit tests for src/server.ts resolvePool — absorbs review MEDIUMs
 * F-tests-6 (EC-3 warn assertion gap) + F-dom-4 (Pool tuning).
 *
 * Refactor (commit fcea956): resolvePool is now an exported pure
 * function with `env` + `warn` + `buildPool` deps so tests can
 * exercise the env-driven Pool construction WITHOUT actually opening
 * a Postgres connection.
 */
import type { Pool, PoolConfig } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { resolvePool } from './server.js';

describe('resolvePool (server.ts env→Pool)', () => {
  it('returns undefined AND warns when LOOPKNOWLEDGE_PG_URI is absent (EC-3 honesty)', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildPool = vi.fn<(config: PoolConfig) => Pool>();

    const result = resolvePool({ env: {}, warn, buildPool });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/LOOPKNOWLEDGE_PG_URI not set/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/will NOT persist/);
    expect(buildPool).not.toHaveBeenCalled();
  });

  it('returns undefined AND warns when LOOPKNOWLEDGE_PG_URI is empty string', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildPool = vi.fn<(config: PoolConfig) => Pool>();

    const result = resolvePool({ env: { LOOPKNOWLEDGE_PG_URI: '' }, warn, buildPool });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(buildPool).not.toHaveBeenCalled();
  });

  it('builds a Pool with F-dom-4 tuning when LOOPKNOWLEDGE_PG_URI is set', () => {
    const warn = vi.fn<(msg: string) => void>();
    const fakePool = { __marker: 'fake' } as unknown as Pool;
    const buildPool = vi.fn<(config: PoolConfig) => Pool>(() => fakePool);

    const result = resolvePool({
      env: { LOOPKNOWLEDGE_PG_URI: 'postgresql://user:pass@host:5432/db' },
      warn,
      buildPool,
    });

    expect(result).toBe(fakePool);
    expect(warn).not.toHaveBeenCalled();
    expect(buildPool).toHaveBeenCalledOnce();
    const config = buildPool.mock.calls[0]?.[0];
    expect(config?.connectionString).toBe('postgresql://user:pass@host:5432/db');
    expect(config?.connectionTimeoutMillis).toBe(5_000);
    expect(config?.idleTimeoutMillis).toBe(30_000);
    expect(config?.application_name).toBe('looprag-api');
  });
});
