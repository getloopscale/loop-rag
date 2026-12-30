/** A file that needs OCR is read by the worker, and not in the upload (#540). With the real OCR. */
import { readFileSync } from 'node:fs';

import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createWaitingFiles, readWaitingFile, type WaitingFiles } from '../../src/server/ingest/waiting-files.js';
import { createWaitingStorage } from '../../src/server/originals/original-storage.js';
import { sweepOriginals } from '../../src/server/originals/originals.js';
import type { IngestJobData } from '../../src/server/queue/ingest-jobs.js';
import { holdIngestLease, recoverStuckDocuments } from '../../src/server/queue/ingest-recovery.js';
import { ensureQueues, JOB_NAMES } from '../../src/server/queue/queue.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { makePdf } from '../support/pdf.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createWorkspaceClient, seedWorkspaceCollection, type TestCall, type TestResponse } from './_helpers/documents.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_scans';
const SILENT = { info: () => undefined, error: () => undefined };
const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));

describeIntegration('a file that needs OCR', () => {
  setupCleanDb({ beforeEach, afterAll });
  const embedder = createStubEmbedder({ dimensions: 1536 });
  let pool: Pool;
  let boss: PgBoss;
  let files: WaitingFiles;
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
    pool = await getPool();
    await pool.query('DELETE FROM pgboss.job WHERE name = ANY ($1)', [[JOB_NAMES.INGEST_DOCUMENT, JOB_NAMES.INGEST_SCAN]]);
    await pool.query('DELETE FROM original_files');
    await seedWorkspaceCollection(WS, COL);
    files = createWaitingFiles(pool, undefined);
    call = await createWorkspaceClient(WS, { queue: boss, embedder, waitingFiles: files });
  });

  const upload = (
    name = 'scanned-image-only.pdf',
    fields: Record<string, string> = {},
    to: [string, string] = ['POST', '/v1/documents'],
  ): Promise<TestResponse> => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(name === 'blank.pdf' ? makePdf([[]]) : fixture(name))], name, { type: 'application/pdf' }));
    for (const [key, value] of Object.entries({ collection_id: COL, ...fields })) form.set(key, value);
    return call(...to, form);
  };
  const documentOf = async (id: string): Promise<TestResponse['body']> => (await call('GET', `/v1/documents/${id}`)).body;
  const bytesLeft = async (): Promise<number> =>
    (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM waiting_file_contents')).rows[0]!.n;
  const fetchJob = async (queue: string): Promise<PgBoss.Job<IngestJobData> | undefined> =>
    (await boss.fetch<IngestJobData>(queue))[0];
  /** Does the next job of a queue as the worker does. `beforeReading` runs once the document is claimed. */
  const work = async (queue: string = JOB_NAMES.INGEST_SCAN, beforeReading: () => Promise<unknown> = () => Promise.resolve()): Promise<void> => {
    const job = await fetchJob(queue);
    if (job === undefined) throw new Error(`the queue ${queue} is empty`);
    const documents = createPostgresDocumentsRepository(pool);
    await createIngestJobHandler({
      docsRepo: documents,
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({ pool, env: {}, logger: SILENT, embedder }),
      logger: SILENT,
      holdLease: (workspaceId, documentId) => holdIngestLease(pool, workspaceId, documentId, () => undefined),
      readWaitingFile: async (doc) => {
        await beforeReading();
        await readWaitingFile({ documents, files }, doc);
      },
    })(job).finally(() => boss.complete(queue, job.id));
  };

  it('is accepted without its text, and the worker gives it the text and lets go of the file', async () => {
    const { status, body } = await upload();

    expect(status, JSON.stringify(body)).toBe(202);
    expect(body).toMatchObject({ status: 'pending', metadata: { waiting_file: true, content_type: 'text' } });
    expect(await fetchJob(JOB_NAMES.INGEST_DOCUMENT), 'the scans have a queue of their own').toBeUndefined();
    expect(await bytesLeft()).toBe(1);
    await work();

    const done = await documentOf(body.id as string);
    expect(done).toMatchObject({ status: 'ready' });
    expect(done.metadata).not.toHaveProperty('waiting_file');
    const { rows } = await pool.query<{ text: string }>('SELECT text FROM chunks WHERE document_id = $1', [body.id]);
    expect(rows.map(({ text }) => text).join(' ')).toMatch(/\w{4,}/);
    expect(await sweepOriginals(pool, createWaitingStorage(pool))).toBe(1);
    expect(await bytesLeft()).toBe(0);
  });

  it('answers at once for fifty scanned pages, and then has the text of each page once', async () => {
    const before = performance.now();
    const { status, body } = await upload('fifty-scans.pdf');
    expect(performance.now() - before).toBeLessThan(2000);
    expect(status).toBe(202);
    await work();

    expect(await documentOf(body.id as string)).toMatchObject({ status: 'ready' });
    expect((await documentOf(body.id as string)).metadata).not.toHaveProperty('ocr_gap');
    const text = (await call('GET', `/v1/documents/${body.id}/content`)).body.content as string;
    const words = [...text.matchAll(/secret word of this page is (\w+)/g)].map(([, word]) => word);
    expect(words).toHaveLength(50);
    expect(new Set(words).size).toBe(50);
    expect([words[0], words[49]]).toEqual(['apple', 'barrel']);
  }, 300_000);

  it('ends ready after its worker was killed while it read the file', async () => {
    const id = (await upload()).body.id as string;
    const job = await fetchJob(JOB_NAMES.INGEST_SCAN);
    (await holdIngestLease(pool, WS, id, () => undefined)).stop();
    await createPostgresDocumentsRepository(pool).update(WS, id, { status: 'processing', job_id: job!.id });
    await pool.query(
      `UPDATE documents SET updated_at = updated_at - interval '2 minutes', ingest_lease_until = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    await pool.query(`UPDATE pgboss.job SET started_on = started_on - interval '2 minutes' WHERE id = $1`, [job!.id]);

    expect(await recoverStuckDocuments(pool, boss)).toEqual({ requeued: [id], failed: [] });
    await work();
    expect(await documentOf(id)).toMatchObject({ status: 'ready' });
  });

  it('does not write over a text that arrived while the file was read', async () => {
    const id = (await upload()).body.id as string;
    await work(JOB_NAMES.INGEST_SCAN, () => call('PUT', `/v1/documents/${id}/raw`, { content: 'typed by a person' }));
    await work(JOB_NAMES.INGEST_DOCUMENT);

    expect(await documentOf(id)).toMatchObject({ status: 'ready', version: 2 });
    expect((await call('GET', `/v1/documents/${id}/content`)).body.content).toBe('typed by a person');
    expect(await sweepOriginals(pool, createWaitingStorage(pool))).toBe(1);
  });

  it('reads the new file of a document that is replaced', async () => {
    const { body } = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'note', content: 'the text before' });
    await work(JOB_NAMES.INGEST_DOCUMENT);
    expect((await upload(undefined, {}, ['PUT', `/v1/documents/${body.id}/file`])).status).toBe(202);
    await work();

    expect(await documentOf(body.id as string)).toMatchObject({ status: 'ready', version: 2 });
    expect((await call('GET', `/v1/documents/${body.id}/content`)).body.content).not.toContain('the text before');
  });

  it('fails with the reason when OCR finds no text, and keeps the file for a retry', async () => {
    const { status, body } = await upload('blank.pdf');
    expect(status).toBe(202);
    await expect(work()).rejects.toThrow('no text');

    expect(await documentOf(body.id as string)).toMatchObject({ status: 'failed', failure: { code: 'no_text' } });
    expect((await call('POST', `/v1/documents/${body.id}/retry`)).status).toBeLessThan(300);
    expect((await fetchJob(JOB_NAMES.INGEST_SCAN))?.data.doc_id).toBe(body.id);
  });

  it('is the same document when it is sent again, and a file with text does not wait', async () => {
    const first = await upload();
    expect(await upload()).toMatchObject({ status: 200, body: { id: first.body.id } });

    const text = await upload('text-layer.pdf', { metadata: JSON.stringify({ waiting_file: true, team: 'legal' }) });
    expect(text.body.metadata).toMatchObject({ team: 'legal' });
    expect(text.body.metadata).not.toHaveProperty('waiting_file');
    expect((await fetchJob(JOB_NAMES.INGEST_DOCUMENT))?.data.doc_id).toBe(text.body.id);
  });
});
