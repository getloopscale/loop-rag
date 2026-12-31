/** Files with the same text are documents of their own, and the text is embedded once (#546). */
import { createAnswerPipeline } from 'looprag-core/pipeline';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { selectEmbedder } from '../../src/server/providers/embedder-selection.js';
import { createDispatchingRetriever } from '../../src/server/providers/retriever-selection.js';
import { sendIngestAgain } from '../../src/server/queue/ingest-recovery.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { SameTextInProgressError } from '../../src/server/store/documents-store.js';
import { joinSamePassages } from '../../src/server/store/same-passage.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { createRecordingQueue, createWorkspaceClient, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';
import { createRolesDatabase, type RolesDatabase } from './_helpers/roles-db.js';

const WS = 'ws_equal';
const COL = 'col_equal';
const ANA = 'ana@example.com';
const POLICY = 'The refund of a flight takes nine days.';
const logger = { info: () => undefined, error: () => undefined };

describeIntegration('files with the same text', () => {
  let db: RolesDatabase;
  let call: TestCall;
  /** The texts that went to the provider. */
  let embedded: string[];

  const send = (name: string, content = POLICY, more: object = {}) =>
    call('POST', '/v1/documents/raw', { collection_id: COL, name, content, ...more });

  function handler(more: Partial<Parameters<typeof createIngestJobHandler>[0]> = {}) {
    const stub = selectEmbedder({ env: {} });
    const embedder = {
      ...stub,
      embedBatch: (texts: string[], options?: Parameters<typeof stub.embedBatch>[1]) => {
        embedded.push(...texts);
        return stub.embedBatch(texts, options);
      },
    };
    return createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(db.worker), checkpointsRepo: createPostgresCheckpointsRepository(db.worker),
      executeStage: buildDefaultStageExecutor({ pool: db.worker, env: {}, embedder, logger }), logger, ...more,
    });
  }

  async function index(): Promise<void> {
    const handle = handler();
    const { rows } = await db.owner.query<{ id: string }>(`SELECT id FROM documents WHERE status = 'pending' ORDER BY created_at`);
    for (const { id } of rows) await handle({ id: `job_of_${id}`, data: { doc_id: id, workspace_id: WS } });
  }

  const search = async (query: string, more: object = {}, headers = {}) =>
    (await call('POST', '/v1/retrievals', { collection_id: COL, query, strategy: 'keyword', top_k: 10, ...more }, headers)).body.results as
      { document_id: string; document_name: string; text: string; also_in?: { document_id: string; name: string; source_url?: string }[] }[];
  const citations = async (headers = {}) =>
    (await call('POST', '/v1/answers', { collection_id: COL, question: 'How long does the refund take?', strategy: 'hybrid', top_k: 10 }, headers)).body
      .citations as { document_id: string; also_in?: { document_id: string; name: string }[] }[];

  beforeAll(async () => {
    db = await createRolesDatabase('rag_equal');
  }, 120_000);
  afterAll(() => db?.drop());

  beforeEach(async () => {
    vi.stubEnv('LOOPRAG_ANALYTICS', 'off');
    embedded = [];
    await db.owner.query('TRUNCATE workspaces CASCADE');
    await db.owner.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [WS]);
    await db.owner.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [COL, WS]);
    // Cites every passage that it reads.
    const generate = (messages: { content: string }[]) => Promise.resolve({ text: messages.at(-1)!.content.split('\n\nQuestion: ')[0]! });
    const embedder = selectEmbedder({ env: {} });
    const retriever = joinSamePassages(createDispatchingRetriever({ pool: db.api, embedder }), db.api);
    const pipeline = createAnswerPipeline({
      pool: db.api, loader: {}, chunker: {}, embedder, retriever, llmProvider: { provider: 'stub', model: 'stub', generate },
    } as unknown as Parameters<typeof createAnswerPipeline>[0]);
    call = await createWorkspaceClient(
      WS, { pool: db.api, pipeline, retriever, queue: createRecordingQueue().queue },
      { role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete', 'rag:act-for-user'] },
    );
  });

  it('gives the second file a document of its own, that its name finds, and embeds the text once', async () => {
    const first = await send('policy-2025.txt');
    const second = await send('policy-current.txt');
    expect(second.status).toBe(202);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.name).toBe('policy-current.txt');
    await index();

    expect(embedded).toHaveLength(1);
    const [found, ...others] = await search('current');
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      document_id: second.body.id, text: POLICY, also_in: [{ document_id: first.body.id, name: 'policy-2025.txt' }],
    });
  });

  it('creates nothing for the same file with the same name, also when both arrive at once', async () => {
    const [one, two] = await Promise.all([send('policy.txt'), send('policy.txt')]);
    expect([one.status, two.status].sort()).toEqual([200, 202]);
    expect(one.body.id).toBe(two.body.id);
    expect((await send('policy.txt')).headers.get('x-idempotent')).toBe('cached');
    expect((await db.owner.query('SELECT 1 FROM documents')).rowCount).toBe(1);
  });

  it('keeps two items apart by their external_id, also with the same name', async () => {
    const [one, two] = [await send('policy.txt', POLICY, { external_id: 'a' }), await send('policy.txt', POLICY, { external_id: 'b' })];
    expect(two.body.id).not.toBe(one.body.id);
    expect((await send('policy.txt', POLICY, { external_id: 'b' })).body.id).toBe(two.body.id);
  });

  it('cites the text once with its other places, and removes it with the last one', async () => {
    const ids = [(await send('a.txt')).body.id as string, (await send('b.txt')).body.id as string];
    await index();
    const [cited, ...others] = await citations();
    expect(others).toEqual([]);
    expect([cited!.document_id, ...cited!.also_in!.map((place) => place.document_id)].sort()).toEqual([...ids].sort());

    await call('DELETE', `/v1/documents/${ids[0]!}`);
    expect(await citations()).toMatchObject([{ document_id: ids[1] }]);
    expect((await citations())[0]).not.toHaveProperty('also_in');
    await call('DELETE', `/v1/documents/${ids[1]!}`);
    expect(await search('refund')).toEqual([]);
  });

  it('never names a place that the person cannot read', async () => {
    const { id: connection } = await createPostgresConnectionsRepository(db.worker).create(WS, {
      collection_id: COL, provider_id: 'google-drive', encrypted_credentials: '{}', credentials_iv: '', credentials_tag: '', readable_by: 'source',
    });
    await db.owner.query('UPDATE connections SET readers_confirmed_at = now()');
    await send('open.txt');
    const { body: open } = await send('open.txt');
    const repository = createPostgresDocumentsRepository(db.worker);
    for (const [name, reader] of [['of-ana.txt', ANA], ['of-bob.txt', 'bob@example.com']] as const) {
      await repository.create(WS, {
        collection_id: COL, name, source_type: 'raw', external_id: name, sha256_hash: `restricted:${name}`, text_sha256: open.sha256_hash as string,
        metadata: { raw_content: POLICY }, restricted: { connection_id: connection, external_id: name, readers: [`user:${reader}`] },
      });
    }
    await index();
    expect(embedded).toHaveLength(1);

    const placesOf = (results: { document_name?: string; also_in?: { name: string }[] }[]) =>
      results.flatMap(({ also_in: places = [] }) => places.map(({ name }) => name));
    const ana = { 'x-loopscale-user-id': 'usr_ana', 'x-loopscale-user-email': ANA };
    expect(JSON.stringify([await search('refund', {}, ana), await citations(ana)])).toContain('of-ana.txt');
    expect(JSON.stringify([await search('refund', {}, ana), await citations(ana)])).not.toContain('of-bob.txt');
    expect(placesOf([...(await search('refund')), ...(await citations())])).toEqual([]);
  });

  it('fills the places of the copies with other passages', async () => {
    for (let n = 0; n < 6; n += 1) await send(`copy-${String(n)}.txt`);
    await send('hotel.txt', 'The refund of a hotel takes two days.');
    await send('train.txt', 'The refund of a train takes four days.');
    await index();
    for (const strategy of ['keyword', 'vector', 'hybrid']) {
      const found = await search('refund', { top_k: 3, strategy });
      expect(new Set(found.map(({ text }) => text)).size, strategy).toBe(3);
      expect(found.find(({ text }) => text === POLICY)?.also_in, strategy).toHaveLength(5);
    }
  });

  it('gives a text once also when it is in more places than a citation lists', async () => {
    await db.owner.query(
      `INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, sha256_hash, metadata)
       SELECT 'doc_many_' || n, $1, $2, 'pending', 'many-' || n || '.txt', 'raw', 'many', jsonb_build_object('raw_content', $3::text)
         FROM generate_series(1, 150) n`,
      [WS, COL, POLICY],
    );
    await send('hotel.txt', 'The refund of a hotel takes two days.');
    await index();
    expect(embedded).toHaveLength(2);
    for (const strategy of ['keyword', 'vector', 'hybrid']) {
      const found = await search('refund', { top_k: 5, strategy });
      expect(found.map(({ text }) => text).sort(), strategy).toEqual([POLICY, 'The refund of a hotel takes two days.']);
      expect(found.find(({ text }) => text === POLICY)?.also_in, strategy).toHaveLength(100);
    }
  });

  it('does not take the old text for a document that has another one now', async () => {
    const { body: document } = await send('policy.txt');
    await index();
    await call('PUT', `/v1/documents/${document.id as string}/raw`, { content: 'The refund takes one day.' });
    const again = await send('policy.txt');
    expect(again.status).toBe(202);
    expect(again.body.id).not.toBe(document.id);
    await index();
    expect((await search('refund')).every((passage) => passage.also_in === undefined)).toBe(true);
  });

  it('embeds the text once when two workers take its files at the same moment', async () => {
    const ids = [await send('a.txt'), await send('b.txt'), await send('c.txt')].map(({ body }) => body.id as string);
    const { queue, sent } = createRecordingQueue();
    const handle = handler({
      waitForSameText: (job) => sendIngestAgain(db.worker, queue, job, { startAfterSeconds: 3, retry: undefined }),
    });
    const jobOf = async (id: string) => {
      const { rows } = await db.owner.query<{ job: string }>('SELECT ingest_job_id AS job FROM documents WHERE id = $1', [id]);
      return { id: rows[0]!.job, data: { doc_id: id, workspace_id: WS } };
    };
    const jobs = await Promise.all(ids.map(jobOf));
    await Promise.all(jobs.map(handle));
    const statuses = async () =>
      (await db.owner.query<{ status: string }>('SELECT status FROM documents ORDER BY status')).rows.map(({ status }) => status);
    expect(await statuses()).toEqual(['pending', 'pending', 'ready']);
    expect(sent).toHaveLength(2);
    for (const { docId } of sent) await handle(await jobOf(docId));
    expect(await statuses()).toEqual(['ready', 'ready', 'ready']);
    expect(embedded).toHaveLength(1);
  });

  it('does not wait for a file that nobody is reading yet, nor when one is ready', async () => {
    const [first, second] = [await send('a.txt'), await send('b.txt')].map(({ body }) => body.id as string);
    const repository = createPostgresDocumentsRepository(db.worker);
    const claim = (id: string) => repository.update(WS, id, { status: 'processing', unless_same_text_in_progress: true });
    expect((await claim(second!))?.status).toBe('processing');
    await expect(claim(first!)).rejects.toThrow(SameTextInProgressError);
    await repository.update(WS, second!, { status: 'ready' });
    expect((await claim(first!))?.status).toBe('processing');
  });
});
