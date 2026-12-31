/** The limits of a workspace, over HTTP, on PostgreSQL (#424). */
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const COL = 'col_limits';

describeIntegration('the limits of a workspace', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let call: TestCall;

  const clientOf = (workspace: string): Promise<TestCall> => createWorkspaceClient(workspace, { queue: createRecordingQueue().queue });
  const limit = (column: string, value: number, workspace = 'default'): Promise<unknown> =>
    pool.query(
      `INSERT INTO workspace_usage (workspace_id, ${column}) VALUES ($1, $2) ON CONFLICT (workspace_id) DO UPDATE SET ${column} = $2`,
      [workspace, value],
    );
  const page = (name: string, content = `The text of ${name}.`): ReturnType<TestCall> =>
    call('POST', '/v1/wiki/pages', { collection_id: COL, name, content });
  const used = async (): Promise<Record<string, number>> => (await call('GET', '/v1/usage')).body.used;
  const documents = async (): Promise<number> =>
    (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM documents')).rows[0]!.n;

  beforeEach(async () => {
    pool = await getPool();
    await seedWorkspaceCollection('default', COL);
    call = await clientOf('default');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('counts without refusing anything when no limit is set', async () => {
    for (let i = 0; i < 3; i++) expect((await page(`Page ${i}`)).status).toBeLessThan(300);

    const usage = (await call('GET', '/v1/usage')).body;
    expect(usage.used).toMatchObject({ documents: 3, questions_per_month: 0 });
    expect(usage.limits).toEqual({ documents: null, stored_bytes: null, questions_per_month: null });
  });

  it('at the limit of documents names the limit and the use, and stores nothing', async () => {
    await limit('max_documents', 1);
    const first = await page('First');
    expect(first.status).toBeLessThan(300);

    const refused = await page('Second');
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: 'quota_exceeded', limit: 'documents', max: 1, used: 1 });
    expect(await documents()).toBe(1);

    expect((await call('GET', `/v1/wiki/pages/${first.body.id}`)).status).toBe(200);
    expect((await call('POST', '/v1/search', { query: 'First' })).status).toBe(200);
    expect((await call('DELETE', `/v1/documents/${first.body.id}`)).status).toBe(204);
    expect((await page('Second')).status).toBeLessThan(300);
    // The trash holds the first page, and there is no place for it now.
    expect((await call('POST', `/v1/trash/${first.body.id}/restore`)).body).toMatchObject({ error: 'quota_exceeded' });
  });

  it('gives the last place to one of many requests made at once', async () => {
    await limit('max_documents', 3);
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => page(`Page ${i}`)));

    expect(answers.filter(({ status }) => status < 300)).toHaveLength(3);
    expect(answers.filter(({ status }) => status === 403)).toHaveLength(5);
    expect(await documents()).toBe(3);
    expect(await used()).toMatchObject({ documents: 3 });
  });

  it('refuses a text that does not fit, and keeps the one that was there', async () => {
    const created = await page('Page', 'short');
    const before = (await used())['stored_bytes']!;
    await limit('max_stored_bytes', before + 100);

    const refused = await call('PUT', `/v1/wiki/pages/${created.body.id}`, { name: 'Page', content: 'x'.repeat(500) }, { 'if-match': '*' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body).toMatchObject({ limit: 'stored_bytes', max: before + 100, used: before });
    expect((await call('GET', `/v1/wiki/pages/${created.body.id}`)).body.content).toBe('short');
    expect((await used())['stored_bytes']).toBe(before);
  });

  it('counts the bytes of the texts, in every version, until the page is gone for good', async () => {
    const created = await page('Page', 'política');
    const stored = async (): Promise<number> =>
      (await pool.query<{ n: number }>('SELECT coalesce(sum(octet_length(content)), 0)::int AS n FROM document_contents')).rows[0]!.n;
    expect((await used())['stored_bytes']).toBe(await stored());
    expect(await stored()).toBeGreaterThanOrEqual('política'.length + 1);

    await call('DELETE', `/v1/documents/${created.body.id}`);
    expect(await used()).toMatchObject({ documents: 0, stored_bytes: await stored() });
    await call('DELETE', `/v1/trash/${created.body.id}`);
    expect(await used()).toMatchObject({ documents: 0, stored_bytes: 0 });
  });

  it('counts down the documents of a collection that is removed', async () => {
    for (let i = 0; i < 3; i++) await page(`Page ${i}`);
    await pool.query('DELETE FROM collections WHERE id = $1', [COL]);
    expect(await used()).toMatchObject({ documents: 0, stored_bytes: 0 });
  });

  it('holds each workspace to its own limit', async () => {
    await limit('max_documents', 0);
    await seedWorkspaceCollection('ws_other', 'col_other');
    const other = await clientOf('ws_other');

    expect((await page('Page')).status).toBe(403);
    expect((await other('POST', '/v1/wiki/pages', { collection_id: 'col_other', name: 'Page', content: 'text' })).status).toBeLessThan(300);
  });

  it('refuses the questions over the limit of the month, and still searches', async () => {
    vi.stubEnv('LOOPRAG_MAX_QUESTIONS_PER_MONTH', '2');
    call = await clientOf('default');
    const ask = (): ReturnType<TestCall> => call('POST', '/v1/answers', { query: 'What is this?', collection_id: COL });

    const statuses = (await Promise.all([ask(), ask(), ask(), ask()])).map(({ status }) => status);
    expect(statuses.filter((status) => status === 403)).toHaveLength(2);
    expect((await ask()).body).toMatchObject({ error: 'quota_exceeded', limit: 'questions_per_month', max: 2, used: 2 });
    expect((await call('POST', '/v1/search', { query: 'this' })).status).toBe(200);

    await pool.query(`UPDATE workspace_questions SET month = month - interval '1 month'`);
    expect((await ask()).status).not.toBe(403);
  });

  it('lets only whoever runs the service set the limits', async () => {
    const as = (scopes: string[]) => {
      const principal = { workspaceId: 'default', userId: null, role: 'member' as const, scopes };
      const app = createApp({ pool, authVerifier: { resolvePrincipal: () => Promise.resolve(principal), verify: () => Promise.resolve(true) } });
      return (body: unknown) =>
        app.request('/v1/admin/workspaces/ws_new/limits', {
          method: 'PUT', body: JSON.stringify(body), headers: { authorization: 'Bearer key', 'content-type': 'application/json' },
        });
    };
    expect((await as(['rag:admin'])({ documents: 5 })).status).toBe(403);

    const operator = as(['rag:platform-admin']);
    expect(await (await operator({ documents: 5 })).json()).toMatchObject({ limits: { documents: 5, stored_bytes: null } });
    expect(await (await operator({ stored_bytes: 9 })).json()).toMatchObject({ limits: { documents: 5, stored_bytes: 9 } });
    expect(await (await operator({ documents: null })).json()).toMatchObject({ limits: { documents: null, stored_bytes: 9 } });
    for (const wrong of [{ documents: -1 }, { documents: 1.5 }, { pages: 1 }]) expect((await operator(wrong)).status).toBe(422);
  });
});
