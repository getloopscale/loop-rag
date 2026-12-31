/** The words of a passage follow its text, its section and the name of its document, and are a plain column, which a dump has (#456). */
import { beforeEach, afterAll, expect, it } from 'vitest';

import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

describeIntegration('the search vector of a passage', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('is written with what it comes from, and nothing else can write it', async () => {
    const pool = await getPool();
    await pool.query(`INSERT INTO workspaces (id, name) VALUES ('ws', 'ws') ON CONFLICT DO NOTHING`);
    await pool.query(`INSERT INTO collections (id, workspace_id, name) VALUES ('col', 'ws', 'c')`);
    await pool.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type) VALUES ('doc', 'ws', 'col', 'ready', 'd', 'raw')`,
    );
    await pool.query(
      `INSERT INTO chunks (id, workspace_id, document_id, collection_id, index, text) VALUES ('chk', 'ws', 'doc', 'col', 0, 'five days')`,
    );
    const state = async (): Promise<unknown> =>
      (
        await pool.query(
          `SELECT text_search @@ to_tsquery('english', 'giraffe') AS giraffe,
                  text_search = looprag_passage_vector(text, d.name, section_title) AS follows FROM chunks JOIN documents d ON d.id = document_id`,
        )
      ).rows[0];

    expect(await state()).toEqual({ giraffe: false, follows: true });
    await pool.query(`UPDATE chunks SET text = 'a giraffe'`);
    expect(await state()).toEqual({ giraffe: true, follows: true });
    await pool.query(`UPDATE chunks SET text_search = ''`);
    expect(await state()).toEqual({ giraffe: true, follows: true });

    const { rows } = await pool.query(
      `SELECT attgenerated FROM pg_attribute WHERE attrelid = 'chunks'::regclass AND attname = 'text_search'`,
    );
    expect(rows).toEqual([{ attgenerated: '' }]);
  });
});
