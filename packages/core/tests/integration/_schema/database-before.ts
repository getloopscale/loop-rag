/**
 * A database stopped right before one migration, whose table owner is not a superuser. A superuser
 * bypasses row level security, so it cannot show whether a migration sees the rows it changes.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';

import { MIGRATIONS_FOLDER, migrateSchema } from '../../../src/infrastructure/db/migrator.js';

const DB = 'one_migration_test';
const OWNER = 'one_migration_test_owner';

export interface StoppedDatabase {
  /** Sees and writes every row. */
  readonly superuser: pg.Client;
  /** Runs the migrations. */
  readonly owner: pg.Client;
  drop(): Promise<void>;
}

export async function databaseBefore(tag: string): Promise<StoppedDatabase> {
  const uri = process.env['LOOPRAG_PG_URI'] ?? '';
  const at = (user?: string): string => {
    const url = new URL(uri);
    url.pathname = `/${DB}`;
    if (user !== undefined) {
      url.username = user;
      url.password = 'test';
    }
    return url.toString();
  };
  const admin = new pg.Client({ connectionString: uri });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.query(`DROP ROLE IF EXISTS ${OWNER}`);
  await admin.query(`CREATE ROLE ${OWNER} LOGIN PASSWORD 'test' NOSUPERUSER NOBYPASSRLS`);
  await admin.query(`CREATE DATABASE ${DB} OWNER ${OWNER}`);
  const superuser = new pg.Client({ connectionString: at() });
  await superuser.connect();
  await superuser.query('CREATE EXTENSION IF NOT EXISTS vector');
  await superuser.query(`GRANT ALL ON SCHEMA public TO ${OWNER}`);
  const owner = new pg.Client({ connectionString: at(OWNER) });
  await owner.connect();

  const folder = mkdtempSync(join(tmpdir(), 'looprag-migrations-'));
  cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
  const path = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8')) as { entries: { tag: string }[] };
  journal.entries = journal.entries.slice(0, journal.entries.findIndex((e) => e.tag === tag));
  writeFileSync(path, JSON.stringify(journal));
  await migrateSchema(owner, { migrationsFolder: folder });
  rmSync(folder, { recursive: true, force: true });

  return {
    superuser,
    owner,
    async drop() {
      await owner.end();
      await superuser.end();
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${OWNER}`);
      await admin.end();
    },
  };
}
