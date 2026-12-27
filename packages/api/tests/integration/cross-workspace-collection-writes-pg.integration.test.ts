/** A workspace must not write into a collection of another workspace (#341). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { getPool, setupCleanDb } from './_helpers/db.js';
import {
  createRecordingQueue,
  createWorkspaceClient,
  seedWorkspaceCollection,
  type TestCall,
} from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const OWNER = 'ws-collection-owner';
const OTHER = 'ws-collection-other';
const COL = 'col_owned';
const SECRET = 'text the owner already stored';

describeIntegration('writes into a collection of another workspace', () => {
  setupCleanDb({ beforeEach, afterAll });
  let owner: TestCall;
  let other: TestCall;

  beforeEach(async () => {
    await seedWorkspaceCollection(OWNER, COL);
    await seedWorkspaceCollection(OTHER, 'col_other');
    const { queue } = createRecordingQueue();
    owner = await createWorkspaceClient(OWNER, { queue });
    other = await createWorkspaceClient(OTHER, {
      queue,
      documentsFetcher: () => Promise.resolve(SECRET),
      documentsDnsResolver: {
        resolve4: () => Promise.resolve(['93.184.216.34']),
        resolve6: () => Promise.resolve([]),
      },
    });
    expect((await owner('POST', '/v1/documents/raw', { collection_id: COL, name: 'a', content: SECRET })).status).toBe(202);
  });

  afterAll(async () => {
    const pool = await getPool();
    await pool.query('DELETE FROM workspaces WHERE id = ANY($1)', [[OWNER, OTHER]]);
  });

  const rowsOfOther = async (): Promise<number> => {
    const pool = await getPool();
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM documents WHERE workspace_id = $1',
      [OTHER],
    );
    return rows[0]?.n ?? -1;
  };

  it.each([
    ['a new text', '/v1/documents/raw', { name: 'x', content: 'something else' }],
    ['a text the owner has', '/v1/documents/raw', { name: 'x', content: SECRET }],
    ['a URL', '/v1/documents/url', { name: 'x', url: 'https://example.com/a.txt' }],
    ['a wiki page', '/v1/wiki/pages', { name: 'x', content: SECRET }],
    ['a run of the wiki agent', '/v1/wiki/agent/run', {}],
  ])('answers 404 for %s and stores nothing', async (_label, path, body) => {
    const res = await other('POST', path, { collection_id: COL, ...body });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'collection_not_found', id: COL });
    expect(await rowsOfOther()).toBe(0);
  });

  it('is refused by the database when the application check is bypassed', async () => {
    const pool = await getPool();
    await expect(
      pool.query(
        `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type)
         VALUES ('doc_cross', $1, $2, 'pending', 'x', 'raw')`,
        [OTHER, COL],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'documents_workspace_collection_fk' });
    await expect(
      pool.query(
        `INSERT INTO connections (id, workspace_id, collection_id, provider_id, encrypted_credentials, credentials_iv, credentials_tag)
         VALUES ('conn_cross', $1, $2, 'web', 'x', 'x', 'x')`,
        [OTHER, COL],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'connections_workspace_collection_fk' });
  });

  it('still removes the documents of a collection removed for good', async () => {
    expect((await owner('DELETE', `/v1/collections/${COL}?permanent=true`)).status).toBe(204);
    const pool = await getPool();
    const { rows } = await pool.query('SELECT id FROM documents WHERE workspace_id = $1', [OWNER]);
    expect(rows).toEqual([]);
  });
});
