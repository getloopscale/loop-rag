/** A page is identified by its id, not by its text (#339). */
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
const COL = 'col_dedup';
const TEMPLATE = '# Meeting notes\n\n- ';

describeIntegration('wiki pages with the same content', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue });
  });

  const createPage = (name: string, extra: Record<string, unknown> = {}) =>
    call('POST', '/v1/wiki/pages', { collection_id: COL, name, content: TEMPLATE, ...extra });

  it('creates one page per request', async () => {
    const monday = await createPage('Monday');
    const tuesday = await createPage('Tuesday');
    await call('PUT', `/v1/wiki/pages/${monday.body.id}`, { content: 'what was decided' }, { 'if-match': '*' });
    const wednesday = await createPage('Wednesday');

    expect([monday.status, tuesday.status, wednesday.status]).toEqual([202, 202, 202]);
    expect(new Set([monday.body.id, tuesday.body.id, wednesday.body.id]).size).toBe(3);
    const list = await call('GET', `/v1/wiki/pages?collection_id=${COL}`);
    expect(list.body.items.map((p: { name: string }) => p.name).sort()).toEqual(['Monday', 'Tuesday', 'Wednesday']);
  });

  it('does not answer an upload with a page that has the same text', async () => {
    const page = await createPage('Monday');
    const upload = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'notes.md', content: TEMPLATE });
    expect(upload.status).toBe(202);
    expect(upload.body.id).not.toBe(page.body.id);
  });

  it('still answers a repeated upload with the first document', async () => {
    const upload = { collection_id: COL, name: 'notes.md', content: 'same file' };
    const first = await call('POST', '/v1/documents/raw', upload);
    const second = await call('POST', '/v1/documents/raw', upload);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
  });

  it('creates one page for requests that repeat an idempotency_key', async () => {
    const key = { idempotency_key: 'create-monday' };
    const results = await Promise.all([1, 2, 3].map(() => createPage('Monday', key)));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 202]);
  });

  it('does not duplicate the drafts of the wiki agent when it runs again', async () => {
    await call('POST', '/v1/documents/raw', {
      collection_id: COL,
      name: 'source.txt',
      content: 'Orion Drone was certified by Lisbon Authority. Orion Drone flies over Porto. Lisbon Authority is in Porto.',
    });
    const names = async (): Promise<string[]> =>
      (await call('GET', `/v1/wiki/pages?collection_id=${COL}`)).body.items.map((p: { name: string }) => p.name).sort();
    const first = await call('POST', '/v1/wiki/agent/run', { collection_id: COL });
    expect(first.body.pages_drafted).toBeGreaterThan(0);
    const before = await names();
    await call('POST', '/v1/wiki/agent/run', { collection_id: COL });
    expect(await names()).toEqual(before);
  });
});
