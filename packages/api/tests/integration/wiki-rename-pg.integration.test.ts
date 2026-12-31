/** Renaming a page writes again the links to it, and a page knows who links to it (#356). */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { relinkPages, type WikiRelinkJob } from '../../src/server/queue/wiki-relink.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { createWikiPagesReader } from '../../src/server/store/wiki-pages.js';
import { queueDatabase } from '../support/queue-database.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_rename';

describeIntegration('a renamed wiki page', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;
  let jobs: { name: string; data: unknown }[];
  let queue: PgBoss;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    jobs = [];
    queue = {
      ...queueDatabase,
      send: (name: string, data: unknown) => Promise.resolve(`job_${String(jobs.push({ name, data }))}`),
      cancel: () => Promise.resolve(),
    } as unknown as PgBoss;
    call = await createWorkspaceClient(WS, { queue }, { keyId: 'key_ana' });
  });

  const create = async (name: string, content: string): Promise<string> =>
    (await call('POST', '/v1/wiki/pages', { collection_id: COL, name, content })).body.id as string;
  const textOf = async (id: string): Promise<string> => (await call('GET', `/v1/documents/${id}`)).body.metadata.raw_content as string;
  const backlinks = async (id: string) => (await call('GET', `/v1/wiki/pages/${id}/backlinks`)).body;

  /** What the worker does with the jobs of the renames. */
  const work = async (): Promise<number> => {
    const pool = await getPool();
    const deps = { pages: createWikiPagesReader(pool), repository: createPostgresDocumentsRepository(pool), queue };
    let changed = 0;
    for (const job of jobs.filter(({ name }) => name === 'wiki_relink')) changed += await relinkPages(deps, job.data as WikiRelinkJob);
    return changed;
  };

  it('has its new name in the pages that link to it, in a version that says why', async () => {
    const a = await create('A.md', 'Read [[B|the rules]] first.');
    const b = await create('B.md', 'Rules.');
    const other = await create('D.md', 'Nothing.');
    await call('PUT', `/v1/wiki/pages/${b}`, { name: 'C.md', content: 'Rules.' }, { 'if-match': '*' });
    jobs.push(...jobs.filter(({ name }) => name === 'wiki_relink')); // It can run twice.
    expect(await work()).toBe(1);

    expect(await textOf(a)).toBe('Read [[C|the rules]] first.');
    const versions = (await call('GET', `/v1/wiki/pages/${a}/versions`)).body.items;
    expect(versions).toMatchObject([
      { version: 2, author: { kind: 'api_key', id: 'key_ana' }, reason: { kind: 'page_renamed', page_id: b, from: 'B.md', to: 'C.md' } },
      { version: 1, reason: null },
    ]);
    expect((await call('GET', `/v1/wiki/pages/${other}/versions`)).body.items).toHaveLength(1);
    // The new text is indexed.
    expect(jobs.at(-1)).toMatchObject({ name: 'ingest_document', data: { doc_id: a } });
    expect(await backlinks(b)).toEqual({ items: [{ id: a, name: 'A.md', sentences: ['Read [[C|the rules]] first.'] }], total: 1, mentions: [] });
  });

  it('keeps the links when only the name is patched, and does not take away a verification', async () => {
    const a = await create('A.md', '[[B]]');
    const b = await create('B.md', 'Rules.');
    await call('PUT', `/v1/documents/${a}/verification`, { version: 1, until: '2099-01-01T00:00:00Z' });
    await call('PATCH', `/v1/documents/${b}`, { name: 'C.md' });
    await work();
    expect((await call('GET', `/v1/documents/${a}`)).body).toMatchObject({ metadata: { raw_content: '[[C]]' }, verification: { state: 'verified' } });
  });

  it('sends no job when the name stays, and none is left when the save is refused', async () => {
    const b = await create('B.md', 'Rules.');
    await call('PUT', `/v1/wiki/pages/${b}`, { content: 'More rules.' }, { 'if-match': '*' });
    expect((await call('PUT', `/v1/wiki/pages/${b}`, { name: 'C.md', content: 'x' }, { 'if-match': '"1"' })).status).toBe(412);
    expect(jobs.filter(({ name }) => name === 'wiki_relink')).toEqual([]);
  });

  it('writes over what somebody saved in the meantime, and not over the text it read first', async () => {
    const a = await create('A.md', '[[B]]');
    const b = await create('B.md', 'Rules.');
    await call('PATCH', `/v1/documents/${b}`, { name: 'C.md' });
    const pool = await getPool();
    const repository = createPostgresDocumentsRepository(pool);
    let edited = false;
    const racing = {
      ...repository,
      get: async (workspaceId: string, id: string) => {
        const page = await repository.get(workspaceId, id);
        if (!edited) await call('PUT', `/v1/wiki/pages/${a}`, { content: 'Edited. [[B]]' }, { 'if-match': '*' });
        edited = true;
        return page;
      },
    };
    await relinkPages({ pages: createWikiPagesReader(pool), repository: racing, queue }, jobs.find(({ name }) => name === 'wiki_relink')!.data as WikiRelinkJob);
    expect(await textOf(a)).toBe('Edited. [[C]]');
  });

  it('lists the pages that name it without a link, and nothing of another workspace', async () => {
    const travel = await create('hr/Travel.md', 'Book early.');
    await create('A.md', 'Ask as Travel says. Traveling is fun. [Travel](https://example.com)');
    await create('B.md', 'See [[Travel]]. Then rest.');
    await create('D.md', 'Travelers only.');
    expect(await backlinks(travel)).toMatchObject({
      total: 1,
      items: [{ name: 'B.md', sentences: ['See [[Travel]].'] }],
      mentions: [{ name: 'A.md', sentences: expect.arrayContaining(['Ask as Travel says.']) as unknown }],
    });
    const other = await createWorkspaceClient('ws_other');
    expect((await other('GET', `/v1/wiki/pages/${travel}/backlinks`)).status).toBe(404);
  });
});
