/**
 * Migration 0029 run as a table owner that is not a superuser. A superuser bypasses row level
 * security, so it cannot show whether the check and the backfill see the rows.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

const TAG = '0029_wiki_identity_and_collection_tenancy';
const DB = 'collection_tenancy_migration';
const OWNER = 'collection_tenancy_owner';

describeIntegration('collection tenancy migration', () => {
  let admin: pg.Client;
  let superuser: pg.Client;
  let owner: pg.Client;
  let before: string;

  beforeEach(async () => {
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
    admin = new pg.Client({ connectionString: uri });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${OWNER}`);
    await admin.query(`CREATE ROLE ${OWNER} LOGIN PASSWORD 'test' NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`CREATE DATABASE ${DB} OWNER ${OWNER}`);
    superuser = new pg.Client({ connectionString: at() });
    await superuser.connect();
    await superuser.query('CREATE EXTENSION IF NOT EXISTS vector');
    await superuser.query(`GRANT ALL ON SCHEMA public TO ${OWNER}`);
    owner = new pg.Client({ connectionString: at(OWNER) });
    await owner.connect();

    before = mkdtempSync(join(tmpdir(), 'looprag-migrations-'));
    cpSync(MIGRATIONS_FOLDER, before, { recursive: true });
    const path = join(before, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(path, 'utf8')) as { entries: { tag: string }[] };
    const at0029 = journal.entries.findIndex((e) => e.tag === TAG);
    journal.entries = journal.entries.slice(0, at0029);
    writeFileSync(path, JSON.stringify(journal));
    await migrateSchema(owner, { migrationsFolder: before });

    await superuser.query("INSERT INTO workspaces (id, name) VALUES ('ws-a','a'), ('ws-b','b')");
    await superuser.query("INSERT INTO collections (id, workspace_id, name) VALUES ('col_a','ws-a','a')");
  });

  afterEach(async () => {
    rmSync(before, { recursive: true, force: true });
    await owner.end();
    await superuser.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${OWNER}`);
    await admin.end();
  });

  const forced = async (): Promise<string[]> => {
    const { rows } = await superuser.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relforcerowsecurity
        AND relname IN ('documents','connections','collections') ORDER BY relname`,
    );
    return rows.map((r) => r.relname);
  };

  it('stops and names the rows that sit in a collection of another workspace', async () => {
    await superuser.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type)
       VALUES ('doc_ok','ws-a','col_a','ready','x','raw'), ('doc_foreign','ws-b','col_a','ready','x','raw')`,
    );
    await expect(migrateSchema(owner)).rejects.toThrow(/documents 1 \(doc_foreign\), connections 0/);
    expect(await forced()).toEqual(['collections', 'connections', 'documents']);

    await superuser.query("DELETE FROM documents WHERE id = 'doc_foreign'");
    expect((await migrateSchema(owner)).applied).toContain(TAG);
  });

  it('gives the older drafts of the wiki agent their key and leaves other pages alone', async () => {
    await superuser.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash, metadata) VALUES
       ('doc_draft','ws-a','col_a','ready','d','wiki','h1','{"okf":{"description":"Auto-drafted concept from x."}}'),
       ('doc_page','ws-a','col_a','ready','p','wiki','h2','{"okf":{"type":"concept"}}')`,
    );
    await migrateSchema(owner);
    const { rows } = await superuser.query('SELECT id, idempotency_key FROM documents ORDER BY id');
    expect(rows).toEqual([
      { id: 'doc_draft', idempotency_key: 'wiki-agent:h1' },
      { id: 'doc_page', idempotency_key: null },
    ]);
    expect(await forced()).toEqual(['collections', 'connections', 'documents']);
  });
});
