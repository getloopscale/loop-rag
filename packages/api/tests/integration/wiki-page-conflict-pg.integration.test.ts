/** Two edits that start from the same version must not overwrite each other (#340). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { setupCleanDb } from './_helpers/db.js';
import {
  createRecordingQueue,
  createWorkspaceClient,
  seedWorkspaceCollection,
  type TestCall,
} from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_conflict';

describeIntegration('wiki page edits from an old version', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;
  let id: string;
  let path: string;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue });
    const created = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'Shared', content: 'base' });
    id = created.body.id as string;
    path = `/v1/wiki/pages/${id}`;
  });

  it('changes the ETag and the version on each edit', async () => {
    const first = await call('GET', path);
    expect(first.headers.get('etag')).toBe('"1"');
    const put = await call('PUT', path, { content: 'second' }, { 'if-match': '"1"' });
    expect(put.status).toBe(202);
    expect(put.headers.get('etag')).toBe('"2"');
    const second = await call('GET', path);
    expect(second.headers.get('etag')).toBe('"2"');
    expect(second.body.version).toBe(2);
  });

  it('refuses the second of two edits made from the same version', async () => {
    const ana = await call('PUT', path, { content: 'base + Ana' }, { 'if-match': '"1"' });
    const bia = await call('PUT', path, { content: 'base + Bia' }, { 'if-match': '"1"' });
    expect(ana.status).toBe(202);
    expect(bia.status).toBe(412);
    expect(bia.body).toMatchObject({ error: 'version_mismatch', id, current_version: 2 });
    expect(bia.headers.get('etag')).toBe('"2"');
    expect((await call('GET', path)).body.content).toBe('base + Ana');
  });

  it('accepts exactly one of several edits sent at the same time', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => call('PUT', path, { content: `edit ${n}` }, { 'if-match': '"1"' })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([202, 412, 412, 412, 412]);
    const winner = results.findIndex((r) => r.status === 202);
    expect((await call('GET', path)).body.content).toBe(`edit ${winner + 1}`);
  });

  it.each(['"1', '1', '"abc"', '"1", "2"'])('refuses the malformed If-Match %s', async (value) => {
    const res = await call('PUT', path, { content: 'x' }, { 'if-match': value });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_if_match');
    expect((await call('GET', path)).body.content).toBe('base');
  });

  it('refuses an edit that does not say which version it started from', async () => {
    const res = await call('PUT', path, { content: 'x' });
    expect(res.status).toBe(428);
    expect(res.body).toMatchObject({ error: 'if_match_required', id, current_version: 1 });
    expect(res.headers.get('etag')).toBe('"1"');
    expect((await call('GET', path)).body.content).toBe('base');
    expect((await call('PUT', path, { content: 'x' }, { 'if-match': '*' })).status).toBe(202);
  });

  it('raises the version when the raw endpoint replaces the content', async () => {
    await call('PUT', `/v1/documents/${id}/raw`, { content: 'replaced' });
    const stale = await call('PUT', path, { content: 'x' }, { 'if-match': '"1"' });
    expect(stale.status).toBe(412);
  });
});
