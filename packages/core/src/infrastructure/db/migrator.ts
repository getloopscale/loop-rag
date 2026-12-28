/**
 * The tracked, idempotent schema migrator (loopscale#474).
 *
 * WHY THIS REPLACES `scripts/apply-migrations.mjs`. That script ran every SQL file in
 * order and recorded nothing, and the Drizzle SQL is not idempotent, so it could run
 * exactly once per database and never on a deploy. Nothing in a platform deployment ran
 * it at all: dev-public's database held pg-boss's schema and no application table.
 *
 * WHAT DOES THE WORK. drizzle-orm's own migrator — already a runtime dependency, and the
 * tool that generated these files and their `meta/_journal.json`. It records every
 * applied migration in `drizzle.__drizzle_migrations` (hash + journal timestamp) and runs
 * a pending migration inside a transaction. This module adds only what that migrator
 * lacks, and nothing it already does:
 *
 *   1. a session-scoped advisory lock around the whole run. Drizzle reads the ledger
 *      OUTSIDE its transaction, so two replicas starting together would both see the same
 *      pending set. The lock is session-scoped (not `pg_advisory_xact_lock`) because it
 *      must span several transactions — one per migration — on one dedicated connection;
 *      it is never taken on a pooled connection.
 *   2. one transaction per migration, so a failure is attributed to a named migration
 *      and leaves every earlier one recorded.
 *   3. a refusal to run over a schema that exists without a ledger (a database migrated
 *      by the retired script), plus the explicit baseline that adopts one.
 *   4. role grants, reconciled on every run (see `reconcileRoleGrants`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect, type PgSession } from 'drizzle-orm/pg-core';
import type pg from 'pg';

/** The SQL migrations and their Drizzle journal, shipped next to this module. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url));

/** The role that serves requests. RLS binds it; it holds DML and no DDL. */
export const REQUEST_ROLE = 'rag_app';
/** The role the worker connects as — the only role the `*_worker_cross_workspace` policies name. */
export const WORKER_ROLE = 'rag_worker';

/** The word search of migration 0044. It is the only function that PUBLIC may not execute. */
const WORD_SEARCH = 'public.looprag_passages_with(tsquery, text)';

const LEDGER_SCHEMA = 'drizzle';
const LEDGER_TABLE = '__drizzle_migrations';
const LOCK_KEY_SQL = "hashtextextended('looprag:schema-migrations', 0)";
/** A table migration 0000 creates. Present without a ledger means a legacy migration. */
const LEGACY_MARKER = 'public.chunks';

export interface MigrationEntry {
  readonly tag: string;
  /** The journal timestamp — what the ledger's `created_at` records. */
  readonly when: number;
}

export interface MigrateOptions {
  readonly migrationsFolder?: string;
}

export interface MigrateResult {
  /** Tags applied by this run, in order. Empty when the schema was up to date. */
  readonly applied: string[];
  /** How many journal entries the ledger already covered before this run. */
  readonly alreadyApplied: number;
}

/**
 * What PostgreSQL said. drizzle wraps it in an error whose message is the whole SQL statement,
 * which would hide the reason from whoever reads the log.
 */
function rootMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error && current.cause instanceof Error; depth += 1) {
    current = current.cause;
  }
  if (!(current instanceof Error)) return String(current);
  const hint = 'hint' in current && typeof current.hint === 'string' ? ` ${current.hint}` : '';
  return `${current.message}${hint}`;
}

/** A migration failed. Its transaction rolled back; every earlier migration stays recorded. */
export class MigrationFailedError extends Error {
  readonly migration: string;
  constructor(migration: string, cause: unknown) {
    super(`migration ${migration} failed and was rolled back: ${rootMessage(cause)}`, { cause });
    this.name = 'MigrationFailedError';
    this.migration = migration;
  }
}

/** The schema exists but no ledger records it, so which migrations ran is unknown. */
export class UnrecordedSchemaError extends Error {
  constructor() {
    super(
      `the database already holds the looprag schema (${LEGACY_MARKER} exists) but ` +
        `${LEDGER_SCHEMA}.${LEDGER_TABLE} records no migration, so it was migrated by the ` +
        'retired untracked script. Refusing to re-run SQL over it. Adopt it once with ' +
        '`migrate --baseline <last applied migration tag>` and run migrate again.',
    );
    this.name = 'UnrecordedSchemaError';
  }
}

/** The journal, in order. Throws when a journal entry has no SQL file. */
export function listMigrations(migrationsFolder: string = MIGRATIONS_FOLDER): MigrationEntry[] {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string; when: number }[] };
  if (journal.entries.length === 0) {
    throw new Error(`no migration in ${migrationsFolder}: the journal is empty`);
  }
  return journal.entries.map((e) => ({ tag: e.tag, when: e.when }));
}

/**
 * Runs `fn` holding the migration advisory lock on `client`'s session. Session locks are
 * re-entrant, so a caller that already holds it may call the functions below freely.
 */
export async function withMigrationLock<T>(client: pg.Client, fn: () => Promise<T>): Promise<T> {
  await client.query(`SELECT pg_advisory_lock(${LOCK_KEY_SQL})`);
  try {
    return await fn();
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${LOCK_KEY_SQL})`);
  }
}

interface LedgerState {
  readonly exists: boolean;
  readonly count: number;
  readonly lastWhen: number | undefined;
}

async function readLedger(client: pg.Client): Promise<LedgerState> {
  const { rows } = await client.query<{ present: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS present',
    [`${LEDGER_SCHEMA}.${LEDGER_TABLE}`],
  );
  if (rows[0]?.present !== true) return { exists: false, count: 0, lastWhen: undefined };
  const ledger = await client.query<{ n: string; last: string | null }>(
    `SELECT count(*)::text AS n, max(created_at)::text AS last FROM ${LEDGER_SCHEMA}.${LEDGER_TABLE}`,
  );
  const row = ledger.rows[0];
  return {
    exists: true,
    count: Number(row?.n ?? '0'),
    lastWhen: row?.last === null || row?.last === undefined ? undefined : Number(row.last),
  };
}

async function hasLegacySchema(client: pg.Client): Promise<boolean> {
  const { rows } = await client.query<{ present: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS present',
    [LEGACY_MARKER],
  );
  return rows[0]?.present === true;
}

/**
 * Applies every pending migration, each in its own transaction, under the advisory lock.
 * A no-op when the ledger is current. `client` must be a dedicated connection owned by the
 * caller, authenticated as the schema owner.
 */
export async function migrateSchema(
  client: pg.Client,
  options: MigrateOptions = {},
): Promise<MigrateResult> {
  const migrationsFolder = options.migrationsFolder ?? MIGRATIONS_FOLDER;
  const entries = listMigrations(migrationsFolder);
  const metas: MigrationMeta[] = readMigrationFiles({ migrationsFolder });

  return withMigrationLock(client, async () => {
    const ledger = await readLedger(client);
    if (ledger.count === 0 && (await hasLegacySchema(client))) {
      throw new UnrecordedSchemaError();
    }

    // Drizzle's own rule: an entry is applied when its journal timestamp is not newer
    // than the last one recorded. Computed here only to name what is about to run.
    const isPending = (e: MigrationEntry): boolean =>
      ledger.lastWhen === undefined || ledger.lastWhen < e.when;
    const alreadyApplied = entries.filter((e) => !isPending(e)).length;
    const applied: string[] = [];
    if (alreadyApplied === entries.length) return { applied, alreadyApplied };

    // 0000 declares `vector(...)` columns. On a database where the extension is already
    // installed this is a no-op that needs no privilege.
    await client.query('CREATE EXTENSION IF NOT EXISTS vector');

    // `_.session` is the database's public handle on its session. Its generic parameters
    // name the relational schema, which the migrator never reads, so they are widened to
    // what `PgDialect.migrate` declares.
    const session = drizzle(client)._.session as unknown as PgSession;
    const dialect = new PgDialect();
    for (const [index, entry] of entries.entries()) {
      if (!isPending(entry)) continue;
      const meta = metas[index];
      if (meta === undefined) throw new Error(`journal entry ${entry.tag} has no SQL file`);
      try {
        await dialect.migrate([meta], session, { migrationsFolder });
      } catch (err) {
        throw new MigrationFailedError(entry.tag, err);
      }
      applied.push(entry.tag);
    }
    return { applied, alreadyApplied };
  });
}

export interface BaselineResult {
  /** Tags recorded as applied without running their SQL. */
  readonly recorded: string[];
}

/**
 * Adopts a database migrated by the retired untracked script: records every journal
 * entry up to and including `throughTag` as applied, WITHOUT running its SQL. Run once,
 * by an operator who knows the last migration that database received.
 */
export async function baselineSchema(
  client: pg.Client,
  throughTag: string,
  options: MigrateOptions = {},
): Promise<BaselineResult> {
  const migrationsFolder = options.migrationsFolder ?? MIGRATIONS_FOLDER;
  const entries = listMigrations(migrationsFolder);
  const through = entries.findIndex((e) => e.tag === throughTag);
  if (through === -1) {
    throw new Error(
      `baseline: ${throughTag} is not a migration in the journal; expected one of ` +
        entries.map((e) => e.tag).join(', '),
    );
  }
  const metas = readMigrationFiles({ migrationsFolder });

  return withMigrationLock(client, async () => {
    const ledger = await readLedger(client);
    if (ledger.count > 0) {
      throw new Error(
        `baseline: ${LEDGER_SCHEMA}.${LEDGER_TABLE} already records ${String(ledger.count)} ` +
          'migrations; a baseline only adopts a database that has none. Run migrate instead.',
      );
    }
    if (!(await hasLegacySchema(client))) {
      throw new Error(
        `baseline: ${LEGACY_MARKER} does not exist, so there is no schema to adopt. Run migrate instead.`,
      );
    }
    const recorded = entries.slice(0, through + 1);
    await client.query('BEGIN');
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${LEDGER_SCHEMA}`);
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${LEDGER_SCHEMA}.${LEDGER_TABLE} ` +
          '(id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
      );
      for (const [index, entry] of recorded.entries()) {
        await client.query(
          `INSERT INTO ${LEDGER_SCHEMA}.${LEDGER_TABLE} (hash, created_at) VALUES ($1, $2)`,
          [metas[index]?.hash, entry.when],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    return { recorded: recorded.map((e) => e.tag) };
  });
}

export interface RoleGrantsOptions {
  /** Schemas whose tables and sequences the roles may read and write. Absent ones are skipped. */
  readonly schemas: readonly string[];
}

export interface RoleGrantsReport {
  /** Contract roles that do not exist yet. The next run grants them once they do. */
  readonly missingRoles: string[];
  /** Tables that received a `*_worker_cross_workspace` policy in this run. */
  readonly createdWorkerPolicies: string[];
}

/**
 * Grants the request and worker roles what they need, on every run.
 *
 * WHY THIS IS NOT A VERSIONED MIGRATION. A versioned migration runs once. Migration 0027
 * creates the worker's cross-workspace policies only if `rag_worker` already exists, and
 * nothing grants table privileges at all — so a role created after the first migrate
 * would never be granted anything, and the worker would drain jobs while persisting
 * nothing, silently. Privileges follow the roles, so they are reconciled idempotently:
 * create a role at any time and the next migrate run (every deploy) completes it.
 *
 * Neither role is created here: `CREATE ROLE` needs a privilege the schema owner should
 * not hold. The platform provisions them.
 */
export async function reconcileRoleGrants(
  client: pg.Client,
  options: RoleGrantsOptions,
): Promise<RoleGrantsReport> {
  return withMigrationLock(client, async () => {
    const { rows: roleRows } = await client.query<{ rolname: string }>(
      'SELECT rolname FROM pg_roles WHERE rolname = ANY($1)',
      [[REQUEST_ROLE, WORKER_ROLE]],
    );
    const present = new Set(roleRows.map((r) => r.rolname));
    const missingRoles = [REQUEST_ROLE, WORKER_ROLE].filter((r) => !present.has(r));
    const { rows: schemaRows } = await client.query<{ nspname: string }>(
      'SELECT nspname FROM pg_namespace WHERE nspname = ANY($1)',
      [options.schemas],
    );
    const createdWorkerPolicies: string[] = [];

    await client.query('BEGIN');
    try {
      for (const role of present) {
        const r = client.escapeIdentifier(role);
        for (const { nspname } of schemaRows) {
          const s = client.escapeIdentifier(nspname);
          await client.query(`GRANT USAGE ON SCHEMA ${s} TO ${r}`);
          await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${s} TO ${r}`);
          await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${s} TO ${r}`);
        }
        await client.query(`GRANT EXECUTE ON FUNCTION ${WORD_SEARCH} TO ${r}`);
      }
      if (present.has(WORKER_ROLE)) {
        // Every table 0027 policed, read from the catalog rather than restated here.
        const { rows } = await client.query<{ relname: string }>(
          `SELECT c.relname
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
              AND NOT EXISTS (SELECT 1 FROM pg_policies p
                               WHERE p.schemaname = 'public' AND p.tablename = c.relname
                                 AND p.policyname = c.relname || '_worker_cross_workspace')
            ORDER BY c.relname`,
        );
        for (const { relname } of rows) {
          await client.query(
            `CREATE POLICY ${client.escapeIdentifier(`${relname}_worker_cross_workspace`)} ` +
              `ON public.${client.escapeIdentifier(relname)} ` +
              `TO ${client.escapeIdentifier(WORKER_ROLE)} USING (true) WITH CHECK (true)`,
          );
          createdWorkerPolicies.push(relname);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    return { missingRoles, createdWorkerPolicies };
  });
}
