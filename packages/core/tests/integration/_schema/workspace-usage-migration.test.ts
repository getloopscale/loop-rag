/** Migration 0043: what was stored before the counts existed. */
import { afterEach, beforeEach, expect, it } from 'vitest';

import { migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

import { databaseBefore, type StoppedDatabase } from './database-before.js';

describeIntegration('workspace usage migration', () => {
  let database: StoppedDatabase;

  beforeEach(async () => {
    database = await databaseBefore('0043_workspace_usage');
  });

  afterEach(() => database.drop());

  it('counts what every workspace has, and goes on from there', async () => {
    const { superuser, owner } = database;
    await superuser.query("INSERT INTO workspaces (id, name) VALUES ('ws-a','a'), ('ws-b','b')");
    for (const [id, documents] of [['ws-a', 3], ['ws-b', 1]] as const) {
      await superuser.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $1, $1)', [id]);
      // The last one of each is in the trash: its text counts, and it does not.
      await superuser.query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, deleted_at)
         SELECT $1 || g, $1, $1, 'ready', $1, 'wiki', CASE WHEN g = $2 THEN now() END FROM generate_series(0, $2::int) g`,
        [id, documents],
      );
      await superuser.query(
        `INSERT INTO document_contents (workspace_id, document_id, version, content)
         SELECT workspace_id, id, 1, 'ação' FROM documents WHERE workspace_id = $1`,
        [id],
      );
      await superuser.query(
        `INSERT INTO original_files (workspace_id, id, document_id, name, mime, size_bytes, sha256)
         VALUES ($1, 'orig', $1 || 0, 'a.txt', 'text/plain', 1000, 'hash')`,
        [id],
      );
    }

    await migrateSchema(owner);

    const usage = async (): Promise<unknown[]> =>
      (await superuser.query('SELECT workspace_id, documents::int, stored_bytes::int FROM workspace_usage ORDER BY 1')).rows;
    // "ação" takes six bytes.
    expect(await usage()).toEqual([
      { workspace_id: 'ws-a', documents: 3, stored_bytes: 1024 },
      { workspace_id: 'ws-b', documents: 1, stored_bytes: 1012 },
    ]);
    await superuser.query("DELETE FROM documents WHERE id = 'ws-a0'");
    expect(await usage()).toContainEqual({ workspace_id: 'ws-a', documents: 2, stored_bytes: 1018 });

    const open = await superuser.query(
      `SELECT relname FROM pg_class
        WHERE relname IN ('documents', 'document_contents', 'original_files', 'workspace_usage', 'workspace_questions')
          AND NOT (relrowsecurity AND relforcerowsecurity)`,
    );
    expect(open.rows).toEqual([]);
  });
});
