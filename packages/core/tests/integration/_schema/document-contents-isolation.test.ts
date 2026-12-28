/** Migration 0034: the texts of a workspace, asked for on the parent table and on each partition. */
import { afterEach, beforeEach, expect, it } from 'vitest';

import { migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

import { databaseBefore, type StoppedDatabase } from './database-before.js';

describeIntegration('the isolation of the texts', () => {
  let database: StoppedDatabase;

  beforeEach(async () => {
    database = await databaseBefore('0034_document_contents');
  });

  afterEach(() => database.drop());

  it('shows a workspace its own texts only, and refuses a text for the document of another', async () => {
    const { superuser, owner } = database;
    await migrateSchema(owner);
    for (const workspace of ['ws-a', 'ws-b']) {
      await superuser.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [workspace]);
      await superuser.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $1, $1)', [workspace]);
      await superuser.query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type)
         VALUES ('doc-' || $1, $1, $1, 'ready', 'page', 'wiki')`,
        [workspace],
      );
      await superuser.query(
        `INSERT INTO document_contents (workspace_id, document_id, version, content) VALUES ($1, 'doc-' || $1, 1, 'text of ' || $1)`,
        [workspace],
      );
    }
    const { rows: partitions } = await superuser.query<{ name: string }>(
      `SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'document_contents'::regclass`,
    );
    expect(partitions).toHaveLength(32);

    // The owner is held by the policies too, because the tables force them.
    const readAll = async (): Promise<string[]> => {
      const found: string[] = [];
      for (const table of ['document_contents', ...partitions.map((p) => p.name)]) {
        const { rows } = await owner.query<{ content: string }>(`SELECT content FROM ${table}`);
        found.push(...rows.map((row) => row.content));
      }
      return found;
    };
    expect(await readAll()).toEqual([]);
    await owner.query("SELECT set_config('app.workspace_id', 'ws-a', false)");
    // Once through the parent table and once in the partition that has it.
    expect(await readAll()).toEqual(['text of ws-a', 'text of ws-a']);

    await expect(
      superuser.query(
        `INSERT INTO document_contents (workspace_id, document_id, version, content) VALUES ('ws-a', 'doc-ws-b', 1, 'x')`,
      ),
    ).rejects.toThrow(/document_contents_document_fk/);
  });
});
