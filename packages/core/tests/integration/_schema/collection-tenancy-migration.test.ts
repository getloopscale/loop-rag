/** Migration 0029: which collection a document belongs to, and what identifies a wiki page. */
import type pg from 'pg';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

import { databaseBefore, type StoppedDatabase } from './database-before.js';

const TAG = '0029_wiki_identity_and_collection_tenancy';

describeIntegration('collection tenancy migration', () => {
  let database: StoppedDatabase;
  let superuser: pg.Client;
  let owner: pg.Client;

  beforeEach(async () => {
    database = await databaseBefore(TAG);
    ({ superuser, owner } = database);
    await superuser.query("INSERT INTO workspaces (id, name) VALUES ('ws-a','a'), ('ws-b','b')");
    await superuser.query("INSERT INTO collections (id, workspace_id, name) VALUES ('col_a','ws-a','a')");
  });

  afterEach(() => database.drop());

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
