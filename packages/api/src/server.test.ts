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
  it('returns undefined AND warns when LOOPRAG_PG_URI is absent (EC-3 honesty)', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildPool = vi.fn<(config: PoolConfig) => Pool>();

    const result = resolvePool({ env: {}, warn, buildPool });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/LOOPRAG_PG_URI not set/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/will NOT persist/);
    expect(buildPool).not.toHaveBeenCalled();
  });

  it('returns undefined AND warns when LOOPRAG_PG_URI is empty string', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildPool = vi.fn<(config: PoolConfig) => Pool>();

    const result = resolvePool({ env: { LOOPRAG_PG_URI: '' }, warn, buildPool });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(buildPool).not.toHaveBeenCalled();
  });

  it('builds a Pool with F-dom-4 tuning when LOOPRAG_PG_URI is set', () => {
    const warn = vi.fn<(msg: string) => void>();
    const fakePool = { __marker: 'fake', on: vi.fn() } as unknown as Pool;
    const buildPool = vi.fn<(config: PoolConfig) => Pool>(() => fakePool);

    const result = resolvePool({
      env: { LOOPRAG_PG_URI: 'postgresql://user:pass@host:5432/db' },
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

  it('leaves webhook delivery and the orphan reconciler to the worker (#243)', () => {
    // Both are tenant-spanning background work. The API only holds the workspace-scoped
    // pool, so every query they ran here threw WorkspaceScopeError outside a request and
    // orphaned deliveries were never recovered. The worker runs them as rag_worker, the
    // role the cross-workspace policies grant (src/worker.ts).
    expect(SERVER_SOURCE).not.toContain('startReconciler');
    expect(SERVER_SOURCE).not.toContain('createWebhookDeliveryHandler');
    expect(SERVER_SOURCE).not.toContain('JOB_NAMES.WEBHOOK_DELIVERY');
  });
});

describe('redactUri (EC-12 — credentials never reach the log sink)', () => {
  it('replaces the userinfo of a postgres URI embedded in an error message', () => {
    const redacted = redactUri('Error: connect to postgres://u:hunter2@h:5432/d failed');

    expect(redacted).toContain('***@');
    expect(redacted).not.toContain('hunter2');
  });

  it('redacts the postgresql:// spelling too, and leaves credential-free text intact', () => {
    expect(redactUri('postgresql://admin:s3cr3t@db:5432/looprag')).toBe(
      'postgresql://***@db:5432/looprag',
    );
    expect(redactUri('boot failed: ECONNREFUSED 127.0.0.1:5432')).toBe(
      'boot failed: ECONNREFUSED 127.0.0.1:5432',
    );
  });
});

describe('redactUri — credential shapes the first regex let through (review H-3)', () => {
  // The v9-M1 /review defeated the original single-pattern redaction 6 times out of 10.
  // Each row below is one of those escapes, reproduced as a RED test. The point of EC-12
  // is that this milestone makes the boot log DURABLE, so a leak here is a password
  // sitting in the log store rather than a transient stderr line nobody ingests.
  it.each([
    ['unencoded @ in password', 'postgres://u:p@ss@host/db', 'p@ss'],
    ['whitespace in password', 'postgres://u:p ss@host/db', 'p ss'],
    ['password as a query parameter', 'postgres://u@host/db?password=hunter2', 'hunter2'],
    ['libpq DSN keyword form', 'host=h user=u password=hunter2 dbname=d', 'hunter2'],
    ['PGPASSWORD environment form', 'PGPASSWORD=hunter2 psql -h host', 'hunter2'],
  ])('redacts %s', (_label, input, secret) => {
    expect(redactUri(input)).not.toContain(secret);
  });

  it('still redacts the spec-compliant percent-encoded form', () => {
    expect(redactUri('postgres://u:p%40ss@host/db')).not.toContain('p%40ss');
  });

  it('leaves text carrying no credential untouched', () => {
    const clean = 'connection refused to host:5432 — is Postgres running?';
    expect(redactUri(clean)).toBe(clean);
  });
});

describe('resolvePool consumes the validated URI (review H-2)', () => {
  // The boot path validates and TRIMS the URI (EC-3), then resolvePool re-read the raw
  // env var and ignored that work — so the trim was dead code and the two could drift.
  // A validated value that nobody consumes is a validation that does not exist.
  it('uses the caller-supplied uri rather than re-reading process.env', () => {
    let seen: PoolConfig | undefined;
    const pool = resolvePool({
      env: { LOOPRAG_PG_URI: 'postgres://raw@host/db' },
      uri: 'postgres://validated@host/db',
      warn: () => undefined,
      buildPool: (config) => {
        seen = config;
        return { on: vi.fn() } as unknown as Pool;
      },
    });

    expect(pool).toBeDefined();
    expect(seen?.connectionString).toBe('postgres://validated@host/db');
  });

  it('falls back to the environment when no uri is supplied', () => {
    let seen: PoolConfig | undefined;
    resolvePool({
      env: { LOOPRAG_PG_URI: 'postgres://fallback@host/db' },
      warn: () => undefined,
      buildPool: (config) => {
        seen = config;
        return { on: vi.fn() } as unknown as Pool;
      },
    });

    expect(seen?.connectionString).toBe('postgres://fallback@host/db');
  });
});

describe('redactUri — shapes the table-driven version still let through (re-review M-6/M-7)', () => {
  // The re-review ran 41 probes against the five-pattern version and broke 6. Four are
  // leaks; the fifth and sixth are OVER-redaction, which is its own defect — a pattern
  // greedy enough to be safe but which eats a hostname has traded one failure for another.
  it.each([
    ['a value that itself starts with ***', 'password=***hunter2', 'hunter2'],
    ['unencoded / in password, with path', 'postgres://u:p/ss@host/db', 'p/ss'],
    ['unencoded / in password, no path', 'postgres://u:p/ss@host', 'p/ss'],
    ['scheme with +driver suffix', 'postgresql+psycopg2://u:hunter2@host/db', 'hunter2'],
  ])('redacts %s', (_label, input, secret) => {
    expect(redactUri(input)).not.toContain(secret);
  });

  it('does not swallow a hostname between two @ signs (over-redaction)', () => {
    const line = 'at Pool.connect (postgres://u:p@hostA) then retry at other@hostB';
    const out = redactUri(line);
    expect(out).not.toContain(':p@');   // credential gone
    expect(out).toContain('hostA');     // diagnostic intact
    expect(out).toContain('hostB');
  });

  it('does not span newlines — a stack trace keeps its frames', () => {
    const trace = 'postgres://u:p@host\n  at frameOne\n  at frameTwo@internal';
    const out = redactUri(trace);
    expect(out.split('\n')).toHaveLength(3);
    expect(out).toContain('frameOne');
  });
});

describe('resolvePool survives an idle client error (#202)', () => {
  // node-postgres re-emits an idle client's connection error on the Pool. An EventEmitter
  // with no 'error' listener throws it, which in production is an uncaught exception: a
  // Postgres restart or failover would take the process down. The real Pool is built here
  // (the default builder), so the listener under test is the one production gets.
  const URI = 'postgresql://user:pass@host:5432/db';

  it('does not throw when the pool emits an error, and logs it with the credential redacted', async () => {
    const warn = vi.fn<(msg: string) => void>();
    const pool = resolvePool({ env: { LOOPRAG_PG_URI: URI }, warn });
    expect(pool).toBeDefined();
    if (pool === undefined) return;
    try {
      const terminated = new Error(`terminating connection due to administrator command (${URI})`);

      expect(() => pool.emit('error', terminated)).not.toThrow();

      expect(warn).toHaveBeenCalledOnce();
      const logged = warn.mock.calls[0]?.[0] ?? '';
      expect(logged).toMatch(/idle client error/);
      expect(logged).toMatch(/terminating connection/);
      expect(logged).not.toContain(':pass@');
    } finally {
      await pool.end();
    }
  });
});
