/** No document stays without a job: the worker died, or the queue refused the job (#347). */
import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { holdIngestLease, recoverStuckDocuments } from '../../src/server/queue/ingest-recovery.js';
import { ensureQueues, JOB_NAMES } from '../../src/server/queue/queue.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall, type TestResponse } from './_helpers/documents.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_recovery';
const SILENT = { info: () => undefined, error: () => undefined };

describeIntegration('a document with no live job', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let boss: PgBoss;
  let call: TestCall;

  beforeAll(async () => {
    boss = new PgBoss({ connectionString: requireDbUrl(), supervise: false, schedule: false });
    await boss.start();
    await ensureQueues(boss);
  });
  afterAll(async () => {
    await boss.stop({ graceful: false });
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    pool = await getPool();
    await boss.purgeQueue(JOB_NAMES.INGEST_DOCUMENT);
    await pool.query('DELETE FROM pgboss.job WHERE name = $1', [JOB_NAMES.INGEST_DOCUMENT]);
    await seedWorkspaceCollection(WS, COL);
    call = await createWorkspaceClient(WS, { queue: boss, embedder: createStubEmbedder({ dimensions: 1536 }) });
  });

  const create = (name = 'guide.md'): Promise<TestResponse> =>
    call('POST', '/v1/documents/raw', { collection_id: COL, name, content: `text of ${name}` });
  const statusOf = async (id: string): Promise<string> => (await call('GET', `/v1/documents/${id}`)).body.status as string;
  /** Takes the next job, as a worker does. */
  const fetchJob = async (): Promise<PgBoss.Job<{ doc_id: string; workspace_id: string }> | undefined> =>
    (await boss.fetch<{ doc_id: string; workspace_id: string }>(JOB_NAMES.INGEST_DOCUMENT))[0];
  /** Takes the job and does nothing with it, as a worker that is killed in the middle of the work. */
  const dieWith = async (id: string): Promise<void> => {
    expect((await fetchJob())?.data.doc_id).toBe(id);
    const lease = await holdIngestLease(pool, WS, id, () => undefined);
    lease.stop();
    await createPostgresDocumentsRepository(pool).update(WS, id, { status: 'processing' });
  };
  const letTimePass = async (id: string): Promise<void> => {
    await pool.query(
      `UPDATE documents SET updated_at = updated_at - interval '2 minutes', ingest_lease_until = ingest_lease_until - interval '2 minutes' WHERE id = $1`,
      [id],
    );
    await pool.query(`UPDATE pgboss.job SET started_on = started_on - interval '2 minutes' WHERE data->>'doc_id' = $1`, [id]);
  };
  const work = async (): Promise<void> => {
    const job = await fetchJob();
    if (job === undefined) throw new Error('the queue is empty');
    await createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({
        pool,
        env: {},
        logger: SILENT,
        embedder: createStubEmbedder({ dimensions: 1536 }),
      }),
      logger: SILENT,
      holdLease: (workspaceId, documentId) => holdIngestLease(pool, workspaceId, documentId, () => undefined),
    })(job);
    await boss.complete(JOB_NAMES.INGEST_DOCUMENT, job.id);
  };

  it('ends ready after its worker was killed, with no manual step', async () => {
    const id = (await create()).body.id as string;
    await dieWith(id);
    expect(await recoverStuckDocuments(pool, boss)).toEqual({ requeued: [], failed: [] });
    await letTimePass(id);
    expect(await recoverStuckDocuments(pool, boss)).toEqual({ requeued: [id], failed: [] });
    await work();
    expect(await statusOf(id)).toBe('ready');
  });

  it('is left alone while its job waits in the queue, or its worker is alive', async () => {
    const id = (await create()).body.id as string;
    await letTimePass(id);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([]);
    await dieWith(id);
    await letTimePass(id);
    await holdIngestLease(pool, WS, id, () => undefined).then((lease) => {
      lease.stop();
    });
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([]);
  });

  it('goes back to the queue when its worker was lost before it could say that it had the document', async () => {
    const id = (await create()).body.id as string;
    expect((await fetchJob())?.data.doc_id).toBe(id);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([]);
    await letTimePass(id);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([id]);
  });

  it('is left to a worker of a release with no lease until its job expires', async () => {
    const id = (await create()).body.id as string;
    await fetchJob();
    await createPostgresDocumentsRepository(pool).update(WS, id, { status: 'processing' });
    await letTimePass(id);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([]);
  });

  it('does not exist when the queue refuses the job of its creation', async () => {
    vi.spyOn(boss, 'send').mockRejectedValueOnce(new Error('queue away'));
    expect((await create()).status).toBe(500);
    expect((await pool.query('SELECT 1 FROM documents')).rowCount).toBe(0);
    // The same request then works, and is not taken for a repeated one.
    const again = await create();
    expect(again.status).toBe(202);
    await work();
    expect(await statusOf(again.body.id as string)).toBe('ready');
  });

  it('has no job left when its creation is refused after the job was sent', async () => {
    const send = boss.send.bind(boss) as (...args: unknown[]) => Promise<string | null>;
    vi.spyOn(boss, 'send').mockImplementationOnce((async (...args: unknown[]) => {
      await send(...args);
      throw new Error('the connection broke');
    }) as never);
    expect((await create()).status).toBe(500);
    expect(await fetchJob()).toBeUndefined();
  });

  it('goes back to the queue when the job of a save was refused', async () => {
    const page = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'rules.md', content: 'first text' });
    const id = page.body.id as string;
    await work();
    vi.spyOn(boss, 'send').mockRejectedValueOnce(new Error('queue away'));
    expect((await call('PUT', `/v1/wiki/pages/${id}`, { content: 'second text' }, { 'if-match': '*' })).status).toBe(500);
    await letTimePass(id);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([id]);
    await work();
    expect(await statusOf(id)).toBe('ready');
    const { rows } = await pool.query<{ text: string }>('SELECT text FROM chunks WHERE document_id = $1', [id]);
    expect(rows.map((row) => row.text)).toEqual(['second text']);
  });

  it('can be retried in pending and in processing, but not while a job has it', async () => {
    const id = (await create()).body.id as string;
    const retry = async (): Promise<number> => (await call('POST', `/v1/documents/${id}/retry`)).status;
    expect(await retry()).toBe(422);
    await dieWith(id);
    expect(await retry()).toBe(422);
    await letTimePass(id);
    expect(await retry()).toBe(202);
    await work();
    expect(await statusOf(id)).toBe('ready');

    const other = (await create('other.md')).body.id as string;
    await boss.deleteJob(JOB_NAMES.INGEST_DOCUMENT, (await fetchJob())!.id);
    expect((await call('POST', `/v1/documents/${other}/retry`)).status).toBe(202);
    await work();
    expect(await statusOf(other)).toBe('ready');
  });

  it('fails in the end when it stops every worker that takes it', async () => {
    const id = (await create()).body.id as string;
    for (let recovery = 1; recovery <= 3; recovery += 1) {
      await dieWith(id);
      await letTimePass(id);
      expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([id]);
    }
    await dieWith(id);
    await letTimePass(id);
    expect(await recoverStuckDocuments(pool, boss)).toEqual({ requeued: [], failed: [id] });
    expect(await statusOf(id)).toBe('failed');
    // The person who owns it can still ask for another try.
    expect((await call('POST', `/v1/documents/${id}/retry`)).status).toBe(202);
    await work();
    expect(await statusOf(id)).toBe('ready');
  });
});
