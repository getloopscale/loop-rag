/** PATCH /v1/documents/:id must not touch what the server keeps in the metadata object (#338). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createIngestJobHandler } from '../../src/worker.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import {
  createRecordingQueue,
  createWorkspaceClient,
  seedWorkspaceCollection,
  type TestCall,
} from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_patch';

describeIntegration('PATCH document metadata', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;
  let jobs: ReturnType<typeof createRecordingQueue>;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    jobs = createRecordingQueue();
    call = await createWorkspaceClient(WS, { queue: jobs.queue });
  });

  const createPage = async (content: string): Promise<string> => {
    const res = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'Page', content });
    expect(res.status).toBe(202);
    return res.body.id as string;
  };

  it('keeps the page content and adds the caller field', async () => {
    const id = await createPage('---\ntype: runbook\n---\nthe body');

    const patched = await call('PATCH', `/v1/documents/${id}`, { metadata: { owner: 'ana' } });
    expect(patched.status).toBe(200);
    expect(patched.body.metadata.owner).toBe('ana');

    const page = await call('GET', `/v1/wiki/pages/${id}`);
    expect(page.body.content).toBe('the body');
    expect(page.body.okf.type).toBe('runbook');
  });

  it('replaces the caller fields of the previous PATCH', async () => {
    const id = await createPage('the body');
    await call('PATCH', `/v1/documents/${id}`, { metadata: { owner: 'ana' } });
    const second = await call('PATCH', `/v1/documents/${id}`, { metadata: { team: 'ops' } });
    expect(second.body.metadata.team).toBe('ops');
    expect(second.body.metadata).not.toHaveProperty('owner');
  });

  it('lets a document patched during ingestion reach ready', async () => {
    const id = await createPage('the body');
    const pool = await getPool();
    const docsRepo = createPostgresDocumentsRepository(pool);
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo: { writeCheckpoint: () => Promise.resolve() } as never,
      executeStage: async (stage, _doc, ctx) => {
        if (stage === 'embedding') {
          await call('PATCH', `/v1/documents/${id}`, { metadata: { tag: 'x' } });
        }
        return { outputRef: 'ref', ctx };
      },
      logger: { info: () => undefined, error: () => undefined },
    });
    const job = jobs.sent[0];
    await handler({ id: job?.id ?? '', data: { doc_id: id, workspace_id: WS } } as never);

    const doc = await docsRepo.get(WS, id);
    expect(doc?.status).toBe('ready');
    expect(doc?.metadata['tag']).toBe('x');
  });

  it.each([
    ['raw_content', 'other text'],
    ['job_id', 'job_other'],
    ['okf', { type: 'other' }],
  ])('refuses a change to %s and writes nothing', async (key, value) => {
    const id = await createPage('the body');
    const before = await call('GET', `/v1/documents/${id}`);
    const res = await call('PATCH', `/v1/documents/${id}`, { metadata: { owner: 'ana', [key]: value } });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: 'reserved_metadata_key', keys: [key] });
    const after = await call('GET', `/v1/documents/${id}`);
    expect(after.body.metadata).toEqual(before.body.metadata);
  });

  it('accepts the metadata of a GET sent back with one field added', async () => {
    const id = await createPage('the body');
    const current = await call('GET', `/v1/documents/${id}`);
    const res = await call('PATCH', `/v1/documents/${id}`, {
      metadata: { ...current.body.metadata, owner: 'ana' },
    });
    expect(res.status).toBe(200);
    expect(res.body.metadata).toEqual({ ...current.body.metadata, owner: 'ana' });
  });
});
