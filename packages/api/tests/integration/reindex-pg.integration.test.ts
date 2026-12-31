/** What search finds while a saved page is indexed again, and what that costs (#346). */
import { createStubEmbedder, type Embedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresCollectionsRepository } from '../../src/server/store/collections-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler, type ExecuteStageFn } from '../../src/worker.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_reindex';
const SILENT = { info: () => undefined, error: () => undefined };
/** Of a size that makes it one passage: two do not fit in the same one. */
const paragraph = (topic: string): string => `The ${topic} rule applies to every order of the store. `.repeat(15).trim();

describeIntegration('a page that is indexed again', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let call: TestCall;
  let queue: ReturnType<typeof createRecordingQueue>;
  let sentToProvider: string[];
  let provider: Embedder;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    queue = createRecordingQueue();
    const stub = createStubEmbedder({ dimensions: 1536 });
    sentToProvider = [];
    provider = {
      ...stub,
      embedBatch: (texts, options) => {
        sentToProvider.push(...texts);
        return stub.embedBatch(texts, options);
      },
    };
    call = await createWorkspaceClient(WS, { queue: queue.queue, embedder: stub });
  });

  /** Runs the last job sent, as the worker does. */
  const work = async (wrap: (execute: ExecuteStageFn) => ExecuteStageFn = (execute) => execute): Promise<void> => {
    const job = queue.sent[queue.sent.length - 1]!;
    const handler = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      collectionsRepo: createPostgresCollectionsRepository(pool),
      executeStage: wrap(buildDefaultStageExecutor({ pool, env: {}, logger: SILENT, embedder: provider })),
      logger: SILENT,
    });
    await handler({ id: job.id, data: { doc_id: job.docId, workspace_id: WS } });
  };
  const create = async (content: string): Promise<string> => {
    const created = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'rules.md', content });
    await work();
    return created.body.id as string;
  };
  const save = async (id: string, content: string): Promise<void> => {
    expect((await call('PUT', `/v1/wiki/pages/${id}`, { content }, { 'if-match': '*' })).status).toBe(202);
  };
  const finds = async (word: string): Promise<boolean> => {
    const res = await call('POST', '/v1/retrievals', { query: word, collection_id: COL, strategy: 'keyword', top_k: 5 });
    return (res.body.results as unknown[]).length > 0;
  };
  const passages = async (id: string): Promise<{ id: string; text: string }[]> =>
    (await pool.query<{ id: string; text: string }>('SELECT id, text FROM chunks WHERE document_id = $1 ORDER BY index', [id])).rows;

  it('is found by its previous text until the new one is ready', async () => {
    const id = await create('about refunds');
    await save(id, 'about warranties');
    expect([await finds('refunds'), await finds('warranties')]).toEqual([true, false]);
    await work();
    expect([await finds('refunds'), await finds('warranties')]).toEqual([false, true]);
  });

  it('keeps its previous passages when the new text cannot be indexed', async () => {
    const id = await create('about refunds');
    await save(id, 'about warranties');
    provider = { ...provider, embedBatch: () => Promise.reject(new Error('provider away')) };
    await expect(work()).rejects.toThrow();
    expect((await call('GET', `/v1/documents/${id}`)).body.status).toBe('failed');
    expect(await finds('refunds')).toBe(true);
  });

  it('sends the provider only the passages that changed, and the others keep their id', async () => {
    const topics = Array.from({ length: 20 }, (_, i) => `topic${String(i)}`);
    const id = await create(topics.map(paragraph).join('\n\n'));
    const before = await passages(id);
    expect(before.length).toBe(20);

    sentToProvider.length = 0;
    await save(id, topics.map((topic) => paragraph(topic === 'topic7' ? 'changed' : topic)).join('\n\n'));
    await work();

    const after = await passages(id);
    // The page has no title of its own, so its passages carry its name.
    expect(sentToProvider).toEqual([`rules\n\n${paragraph('changed')}`]);
    expect(after.map((passage) => passage.text)).toEqual(
      before.map((passage, i) => (i === 7 ? paragraph('changed') : passage.text)),
    );
    expect(after.filter((passage, i) => passage.id !== before[i]?.id).map((passage) => passage.text)).toEqual([
      paragraph('changed'),
    ]);
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM passage_vectors WHERE document_id = $1',
      [id],
    );
    expect(rows[0]?.n).toBe(after.length);
  });

  it('leaves no passage of a longer text behind', async () => {
    const id = await create(['a', 'b', 'c', 'd'].map(paragraph).join('\n\n'));
    await save(id, 'short');
    await work();
    expect((await passages(id)).map((passage) => passage.text)).toEqual(['short']);
  });

  it('stores nothing from a job that a save overtook', async () => {
    const id = await create('about refunds');
    await save(id, 'about warranties');
    await work((execute) => async (stage, doc, ctx, options) => {
      // The save lands after the worker looked at the page and before it stores the passages.
      if (stage === 'storing') await save(id, 'about shipping');
      return execute(stage, doc, ctx, options);
    });
    expect(await finds('warranties')).toBe(false);
    await work();
    expect([await finds('refunds'), await finds('warranties'), await finds('shipping')]).toEqual([false, false, true]);
  });
});
