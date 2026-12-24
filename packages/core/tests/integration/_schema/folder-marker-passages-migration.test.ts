/** Migration 0031: the passages of the hidden pages that keep empty wiki folders. */
import { afterEach, beforeEach, expect, it } from 'vitest';

import { migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

import { databaseBefore, type StoppedDatabase } from './database-before.js';

describeIntegration('folder marker passages migration', () => {
  let database: StoppedDatabase;

  beforeEach(async () => {
    database = await databaseBefore('0031_folder_marker_passages');
  });

  afterEach(() => database.drop());

  it('drops the passages of the markers of every workspace and nothing else', async () => {
    const { superuser, owner } = database;
    await superuser.query("INSERT INTO workspaces (id, name) VALUES ('ws-a','a'), ('ws-b','b')");
    await superuser.query("INSERT INTO collections (id, workspace_id, name) VALUES ('ws-a','ws-a','a'), ('ws-b','ws-b','b')");
    const documents = [
      ['root_marker', 'ws-a', '.keep', 'wiki'],
      ['folder_marker', 'ws-b', 'api/v2/.keep', 'wiki'],
      ['page', 'ws-a', 'api/auth.md', 'wiki'],
      ['similar_name', 'ws-a', 'notes.keep', 'wiki'],
      ['uploaded_file', 'ws-b', 'api/.keep', 'raw'],
    ];
    for (const [id, workspace, name, type] of documents) {
      await superuser.query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash)
         VALUES ($1, $2, $2, 'ready', $3, $4, $1)`,
        [id, workspace, name, type],
      );
      await superuser.query(
        `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ($1, $1, $2, $2, 0, 'text')`,
        [id, workspace],
      );
    }

    await migrateSchema(owner);

    const left = await superuser.query<{ id: string }>('SELECT id FROM chunks ORDER BY id');
    expect(left.rows.map((row) => row.id)).toEqual(['page', 'similar_name', 'uploaded_file']);
    expect((await superuser.query('SELECT 1 FROM documents')).rowCount).toBe(documents.length);
    const forced = await superuser.query(
      `SELECT 1 FROM pg_class WHERE relforcerowsecurity AND relname IN ('documents', 'chunks')`,
    );
    expect(forced.rowCount).toBe(2);
  });
});
