/**
 * The `migrate` command, spawned the way a Kubernetes init container runs it (loopscale#474).
 *
 * The runner's own semantics (ledger, lock, baseline, grants) are proved in
 * packages/core/tests/integration/_schema/migrator.integration.test.ts. What only a
 * spawned process can prove is the composition this command adds on top: that it reads
 * the owner connection from the environment, installs pg-boss's schema and the
 * application queues, reconciles the role grants, and reports success or the failing
 * migration through its exit code and stdout.
 *
 * Each case creates a throwaway database, because the command's contract is about the
 * state it starts from, and drops it afterwards. The roles it grants are cluster-wide,
 * so they are dropped too.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { listMigrations } from 'looprag/migrator';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import { JOB_NAMES, WEBHOOK_DELIVERY_DLQ_QUEUE_NAME } from '../../src/server/queue/queue.js';

import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const MIGRATE_ENTRY = fileURLToPath(new URL('../../src/migrate.ts', import.meta.url));
const created: string[] = [];
let admin: pg.Client;

function uriFor(database: string): string {
  const url = new URL(requireDbUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

async function freshDatabase(): Promise<string> {
  const name = `rag_migrate_cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  created.push(name);
  return name;
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runMigrate(env: Record<string, string>, args: string[] = []): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MIGRATE_ENTRY, ...args], {
      env: { PATH: process.env['PATH'] ?? '', NODE_ENV: 'test', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`migrate did not exit in time:\n${stdout}${stderr}`));
    }, 90_000);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function query<T extends pg.QueryResultRow>(database: string, sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: uriFor(database) });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

describeIntegration('migrate command (loopscale#474)', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: requireDbUrl() });
    await admin.connect();
  });

  afterEach(async () => {
    for (const name of created.splice(0)) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    await admin.query('DROP ROLE IF EXISTS rag_app');
    await admin.query('DROP ROLE IF EXISTS rag_worker');
  });

  afterAll(async () => {
    await admin.end();
  });

  it('migrates the schema, installs the queues and grants the roles from LOOPKNOWLEDGE_MIGRATE_PG_URI', async () => {
    await admin.query('CREATE ROLE rag_app NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await admin.query('CREATE ROLE rag_worker NOLOGIN NOSUPERUSER NOBYPASSRLS');
    const db = await freshDatabase();

    const run = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) });

    expect(run.code, run.stdout + run.stderr).toBe(0);
    const tables = await query<{ present: boolean }>(
      db,
      "SELECT to_regclass('public.api_keys') IS NOT NULL AS present",
    );
    expect(tables[0]?.present).toBe(true);
    const queues = await query<{ name: string }>(db, 'SELECT name FROM pgboss.queue');
    expect(queues.map((q) => q.name)).toEqual(
      expect.arrayContaining([...Object.values(JOB_NAMES), WEBHOOK_DELIVERY_DLQ_QUEUE_NAME]),
    );
    const grants = await query<{ ok: boolean }>(
      db,
      "SELECT has_table_privilege('rag_app', 'pgboss.job', 'INSERT') " +
        "AND has_table_privilege('rag_worker', 'public.chunks', 'INSERT') AS ok",
    );
    expect(grants[0]?.ok).toBe(true);
  });

  it('exits 0 and applies nothing when run again on an up-to-date database', async () => {
    const db = await freshDatabase();
    expect((await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) })).code).toBe(0);

    const again = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) });

    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.stdout).toContain('"applied":[]');
  });

  it('falls back to LOOPKNOWLEDGE_PG_URI when no separate migration connection is configured', async () => {
    const db = await freshDatabase();

    const run = await runMigrate({ LOOPKNOWLEDGE_PG_URI: uriFor(db) });

    expect(run.code, run.stdout + run.stderr).toBe(0);
  });

  it('refuses to run without a connection string and names the variable', async () => {
    const run = await runMigrate({});

    expect(run.code).toBe(1);
    expect(run.stdout).toContain('LOOPKNOWLEDGE_MIGRATE_PG_URI');
  });

  it('exits 1 naming the migration that failed', async () => {
    const db = await freshDatabase();
    const first = listMigrations()[0]?.tag ?? '';
    await query(db, 'CREATE TABLE collections (id text)');

    const run = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) });

    expect(run.code).toBe(1);
    expect(run.stdout).toContain(first);
    const password = new URL(requireDbUrl()).password;
    if (password !== '') expect(run.stdout + run.stderr).not.toContain(`:${password}@`);
  });

  it('adopts a legacy database with --baseline and then migrates what is newer', async () => {
    const db = await freshDatabase();
    const all = listMigrations().map((m) => m.tag);
    const through = all[all.length - 2] ?? '';
    await query(db, 'CREATE TABLE chunks (id text)');

    const refused = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) });
    const baseline = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) }, ['--baseline', through]);

    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain('--baseline');
    expect(baseline.code, baseline.stdout + baseline.stderr).toBe(0);
    const ledger = await query<{ n: string }>(
      db,
      'SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations',
    );
    expect(Number(ledger[0]?.n)).toBe(all.length - 1);
  });

  it('refuses an unknown argument instead of migrating', async () => {
    const db = await freshDatabase();

    const run = await runMigrate({ LOOPKNOWLEDGE_MIGRATE_PG_URI: uriFor(db) }, ['--basline', 'x']);

    expect(run.code).toBe(1);
    expect(run.stdout).toContain('--basline');
  });
});
