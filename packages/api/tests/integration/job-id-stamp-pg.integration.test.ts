/** Recording which job owns a document must not bring back an older text (#342). */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import type { DocumentsRepository } from '../../src/server/store/documents-store.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import {
  createRecordingQueue,
  createWorkspaceClient,
  seedWorkspaceCollection,
  type TestCall,
} from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_stamp';

describeIntegration('job ownership and concurrent edits', () => {
  setupCleanDb({ beforeEach, afterAll });
  let call: TestCall;
  let jobs: ReturnType<typeof createRecordingQueue>;
  let docsRepo: DocumentsRepository;
  let id: string;
  let path: string;
  let ingested: string[];

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    jobs = createRecordingQueue();
    call = await createWorkspaceClient(WS, { queue: jobs.queue });
    docsRepo = createPostgresDocumentsRepository(await getPool());
    ingested = [];
    const created = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'P', content: 'v1' });
    id = created.body.id as string;
    path = `/v1/wiki/pages/${id}`;
  });

  const runJob = (jobId: string, repo: DocumentsRepository = docsRepo): Promise<void> =>
    createIngestJobHandler({
      docsRepo: repo,
      checkpointsRepo: { writeCheckpoint: () => Promise.resolve() } as never,
      executeStage: (stage, doc, ctx) => {
        if (stage === 'storing') ingested.push(String(doc.metadata['raw_content']));
        return Promise.resolve({ outputRef: 'ref', ctx });
      },
      logger: { info: () => undefined, error: () => undefined },
    })({ id: jobId, data: { doc_id: id, workspace_id: WS } } as never);

  it('keeps the newer edit when an older request is still enqueueing its job', async () => {
    let newer: number | undefined;
    jobs.onNextSend(async () => {
      newer = (await call('PUT', path, { content: 'newest v3' }, { 'if-match': '*' })).status;
    });
    const older = await call('PUT', path, { content: 'older v2' }, { 'if-match': '*' });
    expect([older.status, newer]).toEqual([202, 202]);
    expect((await call('GET', path)).body.content).toBe('newest v3');

    for (const job of jobs.sent) await runJob(job.id);
    expect((await docsRepo.get(WS, id))?.status).toBe('ready');
    expect(ingested).toEqual(['newest v3']);
  });

  it('keeps an edit saved between the read and the claim of the worker', async () => {
    let edited = false;
    const repo: DocumentsRepository = {
      ...docsRepo,
      get: async (workspaceId, docId) => {
        const doc = await docsRepo.get(workspaceId, docId);
        if (!edited) {
          edited = true;
          expect((await call('PUT', path, { content: 'v2' }, { 'if-match': '*' })).status).toBe(202);
        }
        return doc;
      },
    };
    await runJob('job_1', repo);
    await runJob('job_2');

    expect((await call('GET', path)).body.content).toBe('v2');
    expect((await docsRepo.get(WS, id))?.status).toBe('ready');
    expect(ingested).toEqual(['v2']);
  });

  it('does not take the document from a job that already claimed it', async () => {
    jobs.onNextSend(async () => {
      await runJob('job_2');
    });
    await call('PUT', path, { content: 'v2' }, { 'if-match': '*' });
    const doc = await docsRepo.get(WS, id);
    expect(doc?.status).toBe('ready');
    expect(doc?.metadata['job_id']).toBe('job_2');
  });
});
