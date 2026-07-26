/**
 * Unit tests for src/server.ts resolvePool — absorbs review MEDIUMs
 * F-tests-6 (EC-3 warn assertion gap) + F-dom-4 (Pool tuning).
 *
 * Refactor (commit fcea956): resolvePool is now an exported pure
 * function with `env` + `warn` + `buildPool` deps so tests can
 * exercise the env-driven Pool construction WITHOUT actually opening
 * a Postgres connection.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Pool, PoolConfig } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { redactUri, resolvePool } from './server.js';

const SERVER_SOURCE = readFileSync(fileURLToPath(new URL('./server.ts', import.meta.url)), 'utf8');
const API_PACKAGE_JSON = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { scripts: Record<string, string> };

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

/**
 * v9-M1 T1.3 — boot-path invariants that have NO in-process observable: the module
 * boots a server only when it is `argv[1]`, so no unit test can reach the boot block.
 * These read the source and pin ordering + the exit mechanism. The bounded exception to
 * `.claude/rules/testing.md` § 6 is recorded in the plan (EC-18); the behavioural proof
 * is the spawned-process suite in tests/integration/boot-guard.integration.test.ts.
 */
describe('server.ts boot-path invariants (v9-M1)', () => {
  it('calls validateBootEnvironment before it resolves a pool or a queue', () => {
    const guardAt = SERVER_SOURCE.indexOf('validateBootEnvironment(process.env)');
    const poolAt = SERVER_SOURCE.indexOf('resolvePool({');
    const queueAt = SERVER_SOURCE.indexOf('resolveQueue({');

    expect(guardAt).toBeGreaterThan(-1);
    expect(poolAt).toBeGreaterThan(-1);
    expect(queueAt).toBeGreaterThan(-1);
    // Source order of the CALL sites. The runtime order (no Pool constructed when the
    // guard refuses) is proven by the EC-6 integration case, because `new Pool` also
    // appears textually earlier inside resolvePool's default factory.
    expect(guardAt).toBeLessThan(poolAt);
    expect(guardAt).toBeLessThan(queueAt);
  });

  it('never calls process.exit — the failure status is set via process.exitCode (EC-1)', () => {
    // process.exit() discards buffered stdout on a pipe (Docker/k8s/CI), which would
    // drop the refusal message in exactly the context that made this defect high-risk.
    expect(SERVER_SOURCE).not.toContain('process.exit(');
    expect(SERVER_SOURCE).toContain('process.exitCode');
  });

  it('routes boot warnings through the structured logger, not console.warn', () => {
    expect(SERVER_SOURCE).not.toContain('console.warn');
  });

  it('logs the stack on a non-config boot failure and never uses String(error) (EC-15)', () => {
    expect(SERVER_SOURCE).not.toContain('String(error)');
    expect(SERVER_SOURCE).toContain('stack');
  });

  it('loads the repo-root .env from the start script so local dev still boots (EC-2)', () => {
    expect(API_PACKAGE_JSON.scripts['start']).toContain('--env-file-if-exists=../../.env');
  });
});

describe('redactUri (EC-12 — credentials never reach the log sink)', () => {
  it('replaces the userinfo of a postgres URI embedded in an error message', () => {
    const redacted = redactUri('Error: connect to postgres://u:hunter2@h:5432/d failed');

    expect(redacted).toContain('***@');
    expect(redacted).not.toContain('hunter2');
  });

  it('redacts the postgresql:// spelling too, and leaves credential-free text intact', () => {
    expect(redactUri('postgresql://admin:s3cr3t@db:5432/loopknowledge')).toBe(
      'postgresql://***@db:5432/loopknowledge',
    );
    expect(redactUri('boot failed: ECONNREFUSED 127.0.0.1:5432')).toBe(
      'boot failed: ECONNREFUSED 127.0.0.1:5432',
    );
  });
});
