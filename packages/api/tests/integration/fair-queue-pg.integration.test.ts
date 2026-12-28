/** The order in which the documents of several workspaces are indexed, and what a passing failure does (#422). */
import { createStubEmbedder, type Embedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { reachTurn, type IngestJobData } from '../../src/server/queue/ingest-jobs.js';
import { recoverStuckDocuments, retryIngestLater } from '../../src/server/queue/ingest-recovery.js';
import { ensureQueues, JOB_NAMES } from '../../src/server/queue/queue.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const SILENT = { info: () => undefined, error: () => undefined };
const stub = createStubEmbedder({ dimensions: 1536 });

describeIntegration('the queue of documents', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let boss: PgBoss;

  beforeAll(async () => {
    boss = new PgBoss({ connectionString: requireDbUrl(), supervise: false, schedule: false });
    await boss.start();
    await ensureQueues(boss);
  });
  afterAll(async () => {
    await boss.stop({ graceful: false });
  });
  beforeEach(async () => {
    pool = await getPool();
    await pool.query('DELETE FROM pgboss.job WHERE name = $1', [JOB_NAMES.INGEST_DOCUMENT]);
    await pool.query('DELETE FROM ingest_turns');
  });

  const customer = async (workspace: string): Promise<{ call: TestCall; collection: string }> => {
    const collection = `col_${workspace}`;
    await seedWorkspaceCollection(workspace, collection);
    return { call: await createWorkspaceClient(workspace, { queue: boss, embedder: stub }), collection };
  };
  type Customer = Awaited<ReturnType<typeof customer>>;
  const importFiles = async ({ call, collection }: Customer, from: number, to: number): Promise<void> => {
    for (let i = from; i < to; i += 1) {
      const res = await call('POST', '/v1/documents/raw', { collection_id: collection, name: `f${i}`, content: `file ${i}` });
      expect(res.status).toBe(202);
    }
  };
  const newPage = async ({ call, collection }: Customer, name: string): Promise<string> => {
    const res = await call('POST', '/v1/wiki/pages', { collection_id: collection, name, content: `text of ${name}` });
    expect(res.status).toBe(202);
    return res.body.id as string;
  };
  /** Takes the next jobs, as workers do, and says whose they are. */
  const serve = async (count: number): Promise<string[]> => {
    const order: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const [job] = await boss.fetch<IngestJobData>(JOB_NAMES.INGEST_DOCUMENT);
      if (job === undefined) break;
      await reachTurn(pool, job.data);
      order.push(`${job.data.lane}:${job.data.workspace_id}`);
    }
    return order;
  };

  it('takes a page before the import another customer started earlier', async () => {
    const [big, small] = [await customer('big'), await customer('small')];
    await importFiles(big, 0, 30);
    await newPage(small, 'hello.md');
    expect(await serve(2)).toEqual(['edit:small', 'import:big']);
  });

  it('takes turns between two imports, also when one starts in the middle of the other', async () => {
    const [first, second] = [await customer('first'), await customer('second')];
    await importFiles(first, 0, 30);
    await serve(10);
    await importFiles(second, 0, 10);
    const order = await serve(20);
    // Neither waits for the other, and the late one does not go through at once either.
    for (let i = 0; i < 20; i += 4) {
      expect(order.slice(i, i + 4).sort()).toEqual(['import:first', 'import:first', 'import:second', 'import:second']);
    }
  });

  it('does not let the pages of one customer hold back the pages or the imports of the others', async () => {
    const [flood, small, other] = [await customer('flood'), await customer('small'), await customer('other')];
    for (let i = 0; i < 40; i += 1) await newPage(flood, `p${i}.md`);
    await importFiles(other, 0, 5);
    await newPage(small, 'hello.md');
    const order = await serve(35);
    expect(order.indexOf('edit:small')).toBeLessThan(3);
    expect(order.filter((job) => job === 'edit:flood')).toHaveLength(20);
    // The 20 pages over the places of the customer take turns with the import.
    expect(order.slice(21, 31).filter((job) => job === 'import:other')).toHaveLength(5);
    // The customer has its places again once those pages went through.
    await newPage(flood, 'later.md');
    expect(await serve(1)).toEqual(['edit:flood']);
  });

  it('gives a customer a place for each page it waited for, however long the service runs', async () => {
    const one = await customer('one');
    for (let round = 0; round < 25; round += 1) {
      await newPage(one, `r${round}.md`);
      expect(await serve(1)).toEqual(['edit:one']);
    }
  });

  it('tries again by itself after a failure of the provider that passes', async () => {
    const one = await customer('one');
    const id = await newPage(one, 'hello.md');
    let embedder: Embedder = {
      ...stub,
      embedBatch: () => Promise.reject(Object.assign(new Error('try later'), { status: 503 })),
    };
    const work = async (): Promise<void> => {
      const [job] = await boss.fetch<IngestJobData>(JOB_NAMES.INGEST_DOCUMENT);
      if (job === undefined) throw new Error('the queue is empty');
      await createIngestJobHandler({
        docsRepo: createPostgresDocumentsRepository(pool),
        checkpointsRepo: createPostgresCheckpointsRepository(pool),
        executeStage: buildDefaultStageExecutor({ pool, env: {}, logger: SILENT, embedder }),
        logger: SILENT,
        retryLater: (failed) => retryIngestLater(pool, boss, failed),
      })(job).finally(() => boss.complete(JOB_NAMES.INGEST_DOCUMENT, job.id));
    };
    const status = async (): Promise<unknown> => (await one.call('GET', `/v1/documents/${id}`)).body.status;
    const wait = async (): Promise<number> => {
      const { rows } = await pool.query<{ seconds: number }>(
        `UPDATE pgboss.job SET start_after = now() - interval '1 s' WHERE state = 'created'
         RETURNING round(extract(epoch FROM (SELECT j.start_after - j.created_on FROM pgboss.job j WHERE j.id = job.id)))::int AS seconds`,
      );
      return rows[0]!.seconds;
    };

    await work();
    expect(await status()).toBe('pending');
    // It waits, and meanwhile nothing takes it for a stuck document.
    expect(await serve(1)).toEqual([]);
    await pool.query(`UPDATE documents SET updated_at = now() - interval '1 hour'`);
    expect((await recoverStuckDocuments(pool, boss)).requeued).toEqual([]);

    expect(await wait()).toBe(15);
    await work();
    expect(await wait()).toBe(60);
    embedder = stub;
    await work();
    expect(await status()).toBe('ready');
  });

  it('fails at once when trying again would change nothing, and in the end when the provider never comes back', async () => {
    const one = await customer('one');
    const docsRepo = createPostgresDocumentsRepository(pool);
    const failWith = async (error: Error): Promise<void> => {
      const [job] = await boss.fetch<IngestJobData>(JOB_NAMES.INGEST_DOCUMENT);
      await createIngestJobHandler({
        docsRepo,
        checkpointsRepo: createPostgresCheckpointsRepository(pool),
        executeStage: () => Promise.reject(error),
        logger: SILENT,
        retryLater: (failed) => retryIngestLater(pool, boss, failed),
      })(job!).catch(() => undefined);
      await pool.query(`UPDATE pgboss.job SET start_after = now() - interval '1 s' WHERE state = 'created'`);
    };
    const refused = await newPage(one, 'refused.md');
    await failWith(Object.assign(new Error('bad input'), { status: 400 }));
    expect((await docsRepo.get('one', refused))?.status).toBe('failed');

    const unlucky = await newPage(one, 'unlucky.md');
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect((await docsRepo.get('one', unlucky))?.status).toBe('pending');
      await failWith(Object.assign(new Error('away'), { status: 503 }));
    }
    expect((await docsRepo.get('one', unlucky))?.status).toBe('failed');
  });
});
