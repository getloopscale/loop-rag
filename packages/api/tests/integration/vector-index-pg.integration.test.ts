/** Which workspaces the worker puts in the vector index (#217). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { indexLargeWorkspaces } from '../../src/server/queue/vector-index.js';
import { createPostgresChunksRepository } from '../../src/server/store/chunks-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

describeIntegration('the vector index of large workspaces', () => {
  setupCleanDb({ beforeEach, afterAll });

  const store = async (workspace: string, from: number, to: number): Promise<void> => {
    const pool = await getPool();
    await pool.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash)
       VALUES ($1, $1, $2, 'ready', $1, 'raw', $1) ON CONFLICT DO NOTHING`,
      [workspace, `col_${workspace}`],
    );
    await pool.query(
      `INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text)
       SELECT $1 || g, $1, $2, $1, g, 'text' FROM generate_series($3::int, $4::int - 1) g`,
      [workspace, `col_${workspace}`, from, to],
    );
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
       SELECT $1 || g, $1 || g, 'p', 'm', 1536, array_fill((g % 7 + 1)::real, ARRAY[1536])::vector
         FROM generate_series($2::int, $3::int - 1) g`,
      [workspace, from, to],
    );
  };
  const inIndex = async () =>
    (
      await (await getPool()).query<{ workspace_id: string; indexed: number; outside: number }>(
        `SELECT workspace_id, count(*) FILTER (WHERE in_index)::int AS indexed, count(*) FILTER (WHERE NOT in_index)::int AS outside
           FROM passage_vectors GROUP BY 1 ORDER BY 1`,
      )
    ).rows;

  it('takes every passage of a workspace over the bound, and waits for the next ones to pile up', async () => {
    const pool = await getPool();
    for (const workspace of ['big', 'small']) await seedWorkspaceCollection(workspace, `col_${workspace}`);
    await store('big', 0, 620);
    await store('small', 0, 20);

    expect(await indexLargeWorkspaces(pool, { above: 20 })).toBe(620);
    await store('big', 620, 630);
    expect(await indexLargeWorkspaces(pool, { above: 20 })).toBe(0);
    expect(await inIndex()).toEqual([
      { workspace_id: 'big', indexed: 620, outside: 10 },
      { workspace_id: 'small', indexed: 0, outside: 20 },
    ]);
  });

  it('has the new vector of a passage that was edited, also when only the search has the former one', async () => {
    const pool = await getPool();
    await seedWorkspaceCollection('big', 'col_big');
    await store('big', 0, 2);
    // As the next release leaves the table.
    await pool.query('TRUNCATE embeddings');

    await createPostgresChunksRepository(pool).updateText('big', 'big0', 'edited', Array<number>(1536).fill(0.5));
    const { rows } = await pool.query<{ chunk_id: string; first: number }>(
      `SELECT chunk_id, (vector::vector::real[])[1] AS first FROM passage_vectors ORDER BY 1`,
    );
    expect(rows).toEqual([{ chunk_id: 'big0', first: 0.5 }, { chunk_id: 'big1', first: 2 }]);
  });
});
