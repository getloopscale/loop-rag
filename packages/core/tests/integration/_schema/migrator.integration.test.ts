/**
 * The tracked migration runner, against real throwaway databases (loopscale#474).
 *
 * WHY EVERY CASE CREATES ITS OWN DATABASE. The runner's contract is about the state it
 * starts from: a database holding only pg-boss's schema (dev-public), an up-to-date one,
 * one migrated by the retired untracked script. The shared integration database is none
 * of these, and mutating it would break every other file. Each case therefore creates a
 * database, runs against it, and drops it.
 *
 * Roles are cluster-wide, so the role cases create `rag_app` / `rag_worker` and drop them
 * afterwards; the shared database never receives a grant or a policy from this file.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';

import {
  MIGRATIONS_FOLDER,
  MigrationFailedError,
  UnrecordedSchemaError,
  baselineSchema,
  listMigrations,
  migrateSchema,
  reconcileRoleGrants,
} from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration, requireDbUrl } from '../_helpers/env.js';

const created: string[] = [];
let admin: pg.Client;

function uriFor(database: string): string {
  const url = new URL(requireDbUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

async function freshDatabase(): Promise<string> {
  const name = `rag_migrator_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  created.push(name);
  return name;
}

async function connect(database: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: uriFor(database) });
  await client.connect();
  return client;
}

async function withClient<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = await connect(database);
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function tableExists(c: pg.Client, qualified: string): Promise<boolean> {
  const { rows } = await c.query<{ present: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS present',
    [qualified],
  );
  return rows[0]?.present === true;
}

async function ledgerCount(c: pg.Client): Promise<number> {
  const { rows } = await c.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations',
  );
  return Number(rows[0]?.n ?? '0');
}

/** What the retired `apply-migrations.mjs` did: every file, in order, no ledger. */
async function applyLikeTheRetiredScript(c: pg.Client, throughTag: string): Promise<void> {
  await c.query('CREATE EXTENSION IF NOT EXISTS vector');
  for (const { tag } of listMigrations()) {
    await c.query(await readFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8'));
    if (tag === throughTag) return;
  }
}

async function dropRoles(): Promise<void> {
  for (const role of ['rag_app', 'rag_worker']) {
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
  }
}

describeIntegration('tracked migration runner (loopscale#474)', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: requireDbUrl() });
    await admin.connect();
  });

  afterEach(async () => {
    for (const name of created.splice(0)) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    await dropRoles();
  });

  afterAll(async () => {
    await admin.end();
  });

  it('applies every migration to a database that holds only a pgboss schema', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await c.query('CREATE SCHEMA pgboss');
      await c.query('CREATE TABLE pgboss.version (version int)');

      const result = await migrateSchema(c);

      expect(result.applied).toEqual(listMigrations().map((m) => m.tag));
      expect(await tableExists(c, 'public.api_keys')).toBe(true);
      expect(await tableExists(c, 'public.workspaces')).toBe(true);
      expect(await ledgerCount(c)).toBe(listMigrations().length);
    });
  });

  it('applies nothing when the schema is already up to date', async () => {
    const db = await freshDatabase();
    await withClient(db, (c) => migrateSchema(c));

    const second = await withClient(db, (c) => migrateSchema(c));

    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toBe(listMigrations().length);
  });

  it('applies each migration exactly once when two runners start together', async () => {
    const db = await freshDatabase();
    const [a, b] = await Promise.all([connect(db), connect(db)]);
    try {
      const [ra, rb] = await Promise.all([migrateSchema(a), migrateSchema(b)]);

      expect([...ra.applied, ...rb.applied].sort()).toEqual(listMigrations().map((m) => m.tag));
      expect(await ledgerCount(a)).toBe(listMigrations().length);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it('names the failing migration and keeps none of its partial effects', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'rag-migrations-'));
    try {
      await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
      const second = listMigrations()[1]?.tag ?? '';
      await writeFile(
        join(folder, `${second}.sql`),
        'CREATE TABLE partial_effect (id int);\n--> statement-breakpoint\nSELECT * FROM no_such_table;\n',
      );
      const db = await freshDatabase();

      await withClient(db, async (c) => {
        const failure = await migrateSchema(c, { migrationsFolder: folder }).catch((e: unknown) => e);

        expect(failure).toBeInstanceOf(MigrationFailedError);
        expect((failure as MigrationFailedError).migration).toBe(second);
        expect((failure as Error).message).toContain(second);
        expect(await tableExists(c, 'public.partial_effect')).toBe(false);
        expect(await ledgerCount(c)).toBe(1);
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('refuses a schema that was applied without a ledger instead of re-running its SQL', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      const last = listMigrations().at(-1)?.tag ?? '';
      await applyLikeTheRetiredScript(c, last);

      const failure = await migrateSchema(c).catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(UnrecordedSchemaError);
      expect((failure as Error).message).toContain('--baseline');
    });
  });

  it('adopts a legacy schema through an explicit baseline and applies only what is newer', async () => {
    const db = await freshDatabase();
    const all = listMigrations().map((m) => m.tag);
    const through = all[all.length - 3] ?? '';
    await withClient(db, async (c) => {
      await applyLikeTheRetiredScript(c, through);

      const baseline = await baselineSchema(c, through);
      const result = await migrateSchema(c);

      expect(baseline.recorded).toEqual(all.slice(0, all.length - 2));
      expect(result.applied).toEqual(all.slice(all.length - 2));
      expect(await ledgerCount(c)).toBe(all.length);
    });
  });

  it('refuses a baseline naming a migration the journal does not contain', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await expect(baselineSchema(c, '9999_does_not_exist')).rejects.toThrow('9999_does_not_exist');
    });
  });

  it('refuses a baseline over a ledger that already records migrations', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await migrateSchema(c);
      const first = listMigrations()[0]?.tag ?? '';

      await expect(baselineSchema(c, first)).rejects.toThrow(/already records/);
    });
  });

  it('grants the request and worker roles DML on the public and pgboss tables', async () => {
    await admin.query(`CREATE ROLE rag_app NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE ROLE rag_worker NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await c.query('CREATE SCHEMA pgboss');
      await c.query('CREATE TABLE pgboss.job (id int)');
      await migrateSchema(c);

      const report = await reconcileRoleGrants(c, { schemas: ['public', 'pgboss'] });

      expect(report.missingRoles).toEqual([]);
      for (const role of ['rag_app', 'rag_worker']) {
        for (const table of ['public.api_keys', 'public.chunks', 'pgboss.job']) {
          const { rows } = await c.query<{ ok: boolean }>(
            `SELECT has_table_privilege($1, $2, 'SELECT, INSERT, UPDATE, DELETE') AS ok`,
            [role, table],
          );
          expect(rows[0]?.ok, `${role} on ${table}`).toBe(true);
        }
      }
    });
  });

  it('creates the worker cross-workspace policies when rag_worker appears after migrating', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await migrateSchema(c);
      await admin.query(`CREATE ROLE rag_worker NOLOGIN NOSUPERUSER NOBYPASSRLS`);

      await reconcileRoleGrants(c, { schemas: ['public'] });
      await reconcileRoleGrants(c, { schemas: ['public'] });

      const { rows } = await c.query<{ tablename: string }>(
        `SELECT c.relname AS tablename
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
            AND NOT EXISTS (SELECT 1 FROM pg_policies p
                             WHERE p.schemaname = 'public' AND p.tablename = c.relname
                               AND p.policyname = c.relname || '_worker_cross_workspace'
                               AND 'rag_worker' = ANY (p.roles))`,
      );
      expect(rows.map((r) => r.tablename)).toEqual([]);
    });
  });

  it('reports the roles that do not exist instead of failing', async () => {
    const db = await freshDatabase();
    await withClient(db, async (c) => {
      await migrateSchema(c);

      const report = await reconcileRoleGrants(c, { schemas: ['public'] });

      expect(report.missingRoles).toEqual(['rag_app', 'rag_worker']);
    });
  });
});
