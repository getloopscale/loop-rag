/** The history of a wiki page, over HTTP and on the real database (#344). */
import { RagClient } from 'looprag';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { SessionHandleRegistry } from '../../src/server/mcp/session-handles.js';
import { createMcpTenantBinder } from '../../src/server/mcp/tenant-binder.js';
import { createWorkspaceProvisioner } from '../../src/server/mcp/workspace-provisioner.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_versions';
const DATA_SCOPES = ['rag:read', 'rag:write', 'rag:delete'];

const CALLERS: Record<string, Principal> = {
  key: { workspaceId: WS, userId: null, role: 'member', scopes: DATA_SCOPES, keyId: 'key_1' },
  other_key: { workspaceId: WS, userId: null, role: 'member', scopes: DATA_SCOPES, keyId: 'key_2' },
  console: { workspaceId: WS, userId: null, role: 'member', scopes: [...DATA_SCOPES, 'rag:act-for-user'], keyId: 'key_3' },
  other_workspace: { workspaceId: 'ws-other', userId: null, role: 'member', scopes: DATA_SCOPES, keyId: 'key_4' },
};

interface Summary {
  version: number;
  name: string;
  author: { kind: string; id: string } | null;
  created_at: string;
}

describeIntegration('the versions of a wiki page', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    const authVerifier: AuthVerifier = {
      resolvePrincipal: (token) => Promise.resolve(CALLERS[token] ?? null),
      verify: (token) => Promise.resolve(token in CALLERS),
    };
    app = createApp({ pool, queue: createRecordingQueue().queue, authVerifier });
  });

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    { as = 'key', headers = {} }: { as?: string; headers?: Record<string, string> } = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies of several routes
  ): Promise<{ status: number; body: any }> => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${as}`, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const create = async (content: string): Promise<string> =>
    (await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'refunds.md', content })).body.id as string;
  const save = async (id: string, content: string, caller: { as?: string; headers?: Record<string, string> } = {}): Promise<void> => {
    expect((await call('PUT', `/v1/wiki/pages/${id}`, { content }, { ...caller, headers: { 'if-match': '*', ...caller.headers } })).status).toBe(202);
  };
  const history = async (id: string): Promise<Summary[]> =>
    (await call('GET', `/v1/wiki/pages/${id}/versions`)).body.items as Summary[];
  const contentOf = async (id: string, version: number): Promise<string> =>
    (await call('GET', `/v1/wiki/pages/${id}/versions/${String(version)}`)).body.content as string;
  const letTimePass = (minutes: number): Promise<unknown> =>
    pool.query(
      `UPDATE document_contents SET created_at = created_at - make_interval(mins => $1),
              editing_since = editing_since - make_interval(mins => $1)`,
      [minutes],
    );

  it('has the three earlier versions after three separate edits, with who wrote each and when', async () => {
    const id = await create('one');
    await letTimePass(60);
    await save(id, 'two', { as: 'console', headers: { 'x-loopscale-user-id': 'usr_ana' } });
    await letTimePass(60);
    await save(id, 'three', { as: 'other_key' });
    await letTimePass(60);
    await save(id, 'four');

    const versions = await history(id);
    expect(versions.map((v) => [v.version, v.author])).toEqual([
      [4, { kind: 'api_key', id: 'key_1' }],
      [3, { kind: 'api_key', id: 'key_2' }],
      [2, { kind: 'user', id: 'usr_ana' }],
      [1, { kind: 'api_key', id: 'key_1' }],
    ]);
    const hoursAgo = versions.map((v) => Math.round((Date.now() - Date.parse(v.created_at)) / 3_600_000));
    expect(hoursAgo).toEqual([0, 1, 2, 3]);
    expect(await Promise.all([1, 2, 3, 4].map((v) => contentOf(id, v)))).toEqual(['one', 'two', 'three', 'four']);
  });

  it('pages through the list', async () => {
    const id = await create('one');
    for (const content of ['two', 'three']) {
      await letTimePass(60);
      await save(id, content);
    }
    const first = await call('GET', `/v1/wiki/pages/${id}/versions?limit=2`);
    expect(first.body.items.map((v: Summary) => v.version)).toEqual([3, 2]);
    const last = await call('GET', `/v1/wiki/pages/${id}/versions?limit=2&before=${String(first.body.next_before)}`);
    expect(last.body.items.map((v: Summary) => v.version)).toEqual([1]);
    expect(last.body.next_before).toBeNull();
  });

  it('makes one version of the saves of an editor, and starts another after ten minutes', async () => {
    const id = await create('the first text');
    for (const content of ['a', 'ab', 'abc']) await save(id, content);
    expect((await history(id)).map((v) => v.version)).toEqual([4, 1]);

    // The run began with the first of its saves, so an editor that never stops still leaves versions.
    await letTimePass(6);
    await save(id, 'abcd');
    await letTimePass(6);
    await save(id, 'abcde');
    expect((await history(id)).map((v) => v.version)).toEqual([6, 5, 1]);
    expect(await contentOf(id, 5)).toBe('abcd');
  });

  it('keeps the edit of another author, however recent', async () => {
    const id = await create('one');
    await save(id, 'two');
    await save(id, 'three', { as: 'other_key' });
    expect((await history(id)).map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it('restores the text, the name and the frontmatter as a new version, and removes none', async () => {
    const id = await create('---\ntype: runbook\n---\nthe good text');
    await call('PUT', `/v1/wiki/pages/${id}`, { name: 'renamed.md', content: '---\ntype: concept\n---\na mistake' }, { headers: { 'if-match': '*' } });

    const restored = await call('POST', `/v1/wiki/pages/${id}/restore`, { version: 1 });
    expect(restored.status).toBe(202);
    const page = (await call('GET', `/v1/wiki/pages/${id}`)).body;
    expect(page).toMatchObject({ name: 'refunds.md', content: 'the good text', version: 3, okf: { type: 'runbook' } });
    expect((await history(id)).map((v) => v.version)).toEqual([3, 2, 1]);

    // The next save does not absorb the restored version either.
    await save(id, 'after');
    expect((await history(id)).map((v) => v.version)).toEqual([4, 3, 2, 1]);
  });

  it('refuses to restore over a change the caller did not see', async () => {
    const id = await create('one');
    await save(id, 'two');
    const res = await call('POST', `/v1/wiki/pages/${id}/restore`, { version: 1 }, { headers: { 'if-match': '"1"' } });
    expect(res.status).toBe(412);
    expect((await call('GET', `/v1/wiki/pages/${id}`)).body.content).toBe('two');
  });

  it('returns the lines that changed between two versions', async () => {
    const id = await create('title\n\nkept\nold line\nend');
    await letTimePass(60);
    await save(id, 'title\n\nkept\nnew line\nend\nadded');
    const diff = (await call('GET', `/v1/wiki/pages/${id}/diff?from=1`)).body;
    expect(diff).toMatchObject({ from: 1, to: 2 });
    const lines = (diff.hunks as { lines: string[] }[]).flatMap((hunk) => hunk.lines);
    expect(lines.filter((line) => /^[-+]/.test(line))).toEqual(['-old line', '-end', '+new line', '+end', '+added']);
    expect((await call('GET', `/v1/wiki/pages/${id}/diff?from=2&to=2`)).body.hunks).toEqual([]);
  });

  it('answers 404 to another workspace and for a version that does not exist', async () => {
    const id = await create('one');
    for (const path of ['versions', 'versions/1', 'diff?from=1']) {
      expect((await call('GET', `/v1/wiki/pages/${id}/${path}`, undefined, { as: 'other_workspace' })).status).toBe(404);
    }
    const restore = await call('POST', `/v1/wiki/pages/${id}/restore`, { version: 1 }, { as: 'other_workspace' });
    expect(restore.status).toBe(404);
    for (const path of ['versions/9', 'versions/x', 'diff?from=9', 'diff?from=1&to=9']) {
      expect((await call('GET', `/v1/wiki/pages/${id}/${path}`)).status).toBe(404);
    }
  });

  it('records an edit made through MCP as made by an agent', async () => {
    const id = await create('one');
    const registry = new SessionHandleRegistry();
    const inProcess = createApp({ pool, queue: createRecordingQueue().queue, authVerifier: registry });
    const bind = createMcpTenantBinder({
      app: inProcess,
      registry,
      ensureWorkspace: createWorkspaceProvisioner(pool),
    });
    const { client, release } = await bind({ tenantId: WS, subject: 'assistant-7', scopes: [] });
    expect(client).toBeInstanceOf(RagClient);
    await client.request('PUT', `/v1/wiki/pages/${id}`, { body: { content: 'two' }, headers: { 'if-match': '*' } });
    await release?.();
    expect((await history(id))[0]?.author).toEqual({ kind: 'agent', id: 'assistant-7' });
  });

  it('ignores the name of a person sent by a key that may not act for one', async () => {
    const id = await create('one');
    await save(id, 'two', { headers: { 'x-loopscale-user-id': 'usr_boss' } });
    expect((await history(id))[0]?.author).toEqual({ kind: 'api_key', id: 'key_1' });
  });

  it('keeps the text a page had before versions were recorded', async () => {
    const id = await create('written on the previous release');
    await pool.query(
      `UPDATE documents d SET metadata = jsonb_set(d.metadata, '{raw_content}', to_jsonb(t.content)) FROM document_contents t WHERE t.document_id = d.id`,
    );
    await pool.query('DELETE FROM document_contents');
    expect(await history(id)).toMatchObject([{ version: 1, name: 'refunds.md', author: null }]);
    await save(id, 'new');
    expect((await history(id)).map((v) => [v.version, v.author?.kind])).toEqual([[2, 'api_key'], [1, undefined]]);
    expect(await contentOf(id, 1)).toBe('written on the previous release');
  });

  it('keeps no earlier version of a document that is not a page', async () => {
    const doc = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'a.txt', content: 'one' });
    await call('PUT', `/v1/documents/${doc.body.id as string}/raw`, { content: 'two' });
    const { rows } = await pool.query('SELECT version, content FROM document_contents WHERE document_id = $1', [doc.body.id]);
    expect(rows).toEqual([{ version: 2, content: 'two' }]);
  });
});
