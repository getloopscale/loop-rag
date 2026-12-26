/** The map of links and the drift check follow the pages as they are now (#415). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_links';

describeIntegration('links between wiki pages', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue });
  });

  const create = async (name: string, content: string): Promise<string> =>
    (await call('POST', '/v1/wiki/pages', { collection_id: COL, name, content })).body.id as string;

  /** The names of the nodes, and the links as pairs of names. */
  const map = async (query = '') => {
    const { status, body } = await call('GET', `/v1/collections/${COL}/graph${query}`);
    expect(status).toBe(200);
    const names = new Map<string, string>(body.nodes.map((n: { id: string; name: string }) => [n.id, n.name]));
    return {
      nodes: [...names.values()].sort(),
      links: body.edges
        .map((e: { source: string; target: string }) => [names.get(e.source), names.get(e.target)].sort().join(' - '))
        .sort(),
    };
  };
  const drift = async () => (await call('GET', `/v1/wiki/drift?collection_id=${COL}`)).body;

  it('shows one node for each page when they link by relative path', async () => {
    await create('policies/holidays.md', 'See [Travel](travel.md) and [Support](../support/hours.md).');
    await create('policies/travel.md', 'Back to [[policies/holidays]].');
    await create('support/hours.md', 'Open at 9.');
    await create('empty/.keep', 'Folder marker for empty');

    expect(await map()).toEqual({
      nodes: ['policies/holidays.md', 'policies/travel.md', 'support/hours.md'],
      links: ['policies/holidays.md - policies/travel.md', 'policies/holidays.md - support/hours.md'],
    });
    expect((await drift()).dangling).toEqual([]);
  });

  it('drops a link when the page stops having it', async () => {
    const id = await create('start.md', '[[one]]');
    await create('one.md', 'One.');
    await create('two.md', 'Two.');
    expect((await map()).links).toEqual(['one.md - start.md']);

    const saved = await call('PUT', `/v1/wiki/pages/${id}`, { content: '[[two]]' });
    expect(saved.status).toBeLessThan(300);

    expect((await map()).links).toEqual(['start.md - two.md']);
  });

  it('shows a page that a link asks for until it is written, and again after it is deleted', async () => {
    await create('start.md', '[[Next steps]]');
    expect(await map()).toEqual({ nodes: ['next-steps', 'start.md'], links: ['next-steps - start.md'] });
    expect((await drift()).dangling).toEqual([{ page: 'start.md', target: 'next-steps' }]);

    const id = await create('Next steps.md', 'Now.');
    expect(await map()).toEqual({ nodes: ['Next steps.md', 'start.md'], links: ['Next steps.md - start.md'] });

    expect((await call('DELETE', `/v1/documents/${id}`)).status).toBeLessThan(300);
    expect((await map()).nodes).toEqual(['next-steps', 'start.md']);
  });

  it('keeps the pages with more links when there is a limit', async () => {
    await create('hub.md', '[[a]] [[b]]');
    await create('a.md', '[[b]]');
    await create('b.md', 'b');
    await create('alone.md', 'x');
    expect((await map('?limit=3')).nodes).toEqual(['a.md', 'b.md', 'hub.md']);
    expect(await map('?limit=0')).toEqual({ nodes: [], links: [] });
  });

  it('does not show the pages of another workspace', async () => {
    await create('start.md', '[[one]]');
    const other = await createWorkspaceClient('ws_other', { queue: createRecordingQueue().queue });
    await seedWorkspaceCollection('ws_other', 'col_other');
    await other('POST', '/v1/wiki/pages', { collection_id: 'col_other', name: 'one.md', content: '[[start]]' });

    expect((await map()).nodes).toEqual(['one', 'start.md']);
    expect((await other('GET', `/v1/collections/${COL}/graph`)).status).toBe(404);
  });
});
