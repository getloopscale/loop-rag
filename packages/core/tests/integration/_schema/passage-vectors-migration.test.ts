/** Migration 0041: the vectors that were stored before the search had a table of its own. */
import { afterEach, beforeEach, expect, it } from 'vitest';

import { migrateSchema } from '../../../src/infrastructure/db/migrator.js';
import { describeIntegration } from '../_helpers/env.js';

import { databaseBefore, type StoppedDatabase } from './database-before.js';

describeIntegration('passage vectors migration', () => {
  let database: StoppedDatabase;

  beforeEach(async () => {
    database = await databaseBefore('0041_passage_vectors');
  });

  afterEach(() => database.drop());

  it('copies the vectors of every workspace, and leaves the tables under their policies', async () => {
    const { superuser, owner } = database;
    await superuser.query("INSERT INTO workspaces (id, name) VALUES ('ws-a','a'), ('ws-b','b')");
    for (const id of ['ws-a', 'ws-b']) {
      await superuser.query('INSERT INTO collections (id, workspace_id, name) VALUES ($1, $1, $1)', [id]);
      await superuser.query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash)
         VALUES ($1, $1, $1, 'ready', $1, 'raw', $1)`,
        [id],
      );
      await superuser.query(
        'INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ($1, $1, $1, $1, 0, $1)',
        [id],
      );
      await superuser.query(
        `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
         VALUES ($1, $1, 'p', 'm', 1536, array_fill(0.25::real, ARRAY[1536])::vector)`,
        [id],
      );
    }

    await migrateSchema(owner);

    const { rows } = await superuser.query(
      `SELECT workspace_id, collection_id, document_id, chunk_id, provider, model, in_index,
              vector = array_fill(0.25::real, ARRAY[1536])::halfvec(1536) AS same
         FROM passage_vectors ORDER BY workspace_id`,
    );
    expect(rows).toEqual(
      ['ws-a', 'ws-b'].map((id) => ({
        workspace_id: id, collection_id: id, document_id: id, chunk_id: id, provider: 'p', model: 'm', in_index: false, same: true,
      })),
    );
    // The former table gives its disk back, and still takes what the previous release writes.
    expect((await superuser.query('SELECT 1 FROM embeddings')).rowCount).toBe(0);
    await superuser.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       VALUES ('again', 'ws-a', 'p', 'm', 1536, array_fill(0.5::real, ARRAY[1536])::vector)`,
    );
    const replaced = await superuser.query<{ chunk_id: string }>(
      `SELECT chunk_id FROM passage_vectors WHERE vector = array_fill(0.5::real, ARRAY[1536])::halfvec(1536)`,
    );
    expect(replaced.rows).toEqual([{ chunk_id: 'ws-a' }]);
    const open = await superuser.query(
      `SELECT relname FROM pg_class WHERE (relname IN ('chunks', 'embeddings') OR relname LIKE 'passage_vectors%')
          AND relkind IN ('r', 'p') AND NOT (relrowsecurity AND relforcerowsecurity)`,
    );
    expect(open.rows).toEqual([]);
  });
});
