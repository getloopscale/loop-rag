/** The filters of `GET /v1/documents` apply before the limit, on the database and in memory (#374). */
import { afterAll, beforeAll, expect, it } from 'vitest';

import { closePool, getPool, truncateAll } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WORKSPACE = 'ws_filters';
const COLLECTION = 'col_filters';

describeIntegration('the filters of the document list', () => {
  let call: TestCall;

  beforeAll(async () => {
    await truncateAll();
    await seedWorkspaceCollection(WORKSPACE, COLLECTION);
    // The three that match are the last ones, after more documents than a page has.
    await (await getPool()).query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, created_at, updated_at)
       SELECT 'doc_' || lpad(n::text, 5, '0'), $1, $2, CASE WHEN n > 147 THEN 'failed' ELSE 'ready' END, 'd' || n,
              CASE WHEN n % 2 = 0 THEN 'wiki' ELSE 'raw' END,
              timestamptz '2026-12-01 00:00:00Z' + n * interval '1 minute',
              timestamptz '2026-12-01 00:00:00Z' + n * interval '1 day'
         FROM generate_series(1, 150) n`,
      [WORKSPACE, COLLECTION],
    );
    call = await createWorkspaceClient(WORKSPACE);
  });
  afterAll(closePool);

  const list = async (query: string): Promise<{ ids: string[]; types: Set<string>; total: string | null; next: string | null }> => {
    const { status, body, headers } = await call('GET', `/v1/documents?${query}`);
    expect(status).toBe(200);
    const items = body.items as { id: string; source_type: string }[];
    return {
      ids: items.map((item) => item.id),
      types: new Set(items.map((item) => item.source_type)),
      total: headers.get('X-Total-Count'),
      next: body.next_cursor as string | null,
    };
  };

  it('gives the 3 that match of 150 in the first response', async () => {
    expect(await list('status=failed&limit=20')).toMatchObject({ ids: ['doc_00148', 'doc_00149', 'doc_00150'], total: '3', next: null });
  });

  it('separates the pages from the files, over every page of the list', async () => {
    const pages = await list('kind=page&limit=50');
    expect(pages).toMatchObject({ types: new Set(['wiki']), total: '75' });
    const rest = await list(`kind=page&limit=50&cursor=${encodeURIComponent(pages.next!)}`);
    expect(rest.types).toEqual(new Set(['wiki']));
    expect(new Set([...pages.ids, ...rest.ids]).size).toBe(75);
    expect(await list('kind=file')).toMatchObject({ types: new Set(['raw']), total: '75' });
  });

  it('takes what changed since a moment, together with the other filters', async () => {
    const since = encodeURIComponent('2027-04-28T00:00:00Z');
    expect((await list(`updated_since=${since}`)).ids).toEqual(['doc_00148', 'doc_00149', 'doc_00150']);
    expect((await list(`updated_since=${since}&kind=page&collection_id=${COLLECTION}`)).ids).toEqual(['doc_00148', 'doc_00150']);
  });

  it.each([['kind', 'image'], ['status', 'done'], ['updated_since', 'yesterday']])('refuses an unknown %s and names it', async (field, value) => {
    const { status, body } = await call('GET', `/v1/documents?${field}=${value}`);
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: 'invalid_filter', field });
  });
});
