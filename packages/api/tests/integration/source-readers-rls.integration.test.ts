/** A person finds only what they can read at the source of a restricted connection (#380). */
import type { Connector, ItemReaders, SourceRef } from 'looprag-core/connectors';
import { createMemoryCache } from 'looprag-core/caches';
import { createAnswerPipeline } from 'looprag-core/pipeline';
import { createHybridRetriever } from 'looprag-core/retrievers';
import { withWorkspaceScope } from 'looprag-core/tenant-isolation';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { syncConnection } from '../../src/server/connectors/connector-sync.js';
import { selectEmbedder } from '../../src/server/providers/embedder-selection.js';
import { createAskedQuestions } from '../../src/server/store/asked-questions.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresConnectionItems } from '../../src/server/store/connection-items.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';
import { createPostgresDocumentReaders } from '../../src/server/store/document-readers.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { createRecordingQueue, createWorkspaceClient, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';
import { createRolesDatabase, type RolesDatabase } from './_helpers/roles-db.js';

const WS = 'ws_readers';
const COL = 'col_readers';
const ANA = 'ana@example.com';
const BOB = 'bob@example.com';
const logger = { info: () => undefined, error: () => undefined };

describeIntegration('a connection that keeps the readers of the source', () => {
  let db: RolesDatabase;
  let call: TestCall;
  /** The source: the text of each file, and who reads it. */
  let files: Record<string, { text: string; access?: ItemReaders }>;
  let id: string;

  const connector: Connector = {
    providerId: 'google-drive',
    reportsRemovals: true,
    discover: () => {
      const refs = Object.entries(files).map(([key, { text }]): SourceRef => ({ externalId: key, name: `${key}.txt`, mimeType: 'text/plain', version: text }));
      return Promise.resolve({ sources: (async function* () { yield* refs; })(), nextCursor: 'c', isComplete: () => true });
    },
    fetch: ({ externalId }) => {
      const file = files[externalId];
      return file === undefined ? Promise.reject(Object.assign(new Error('gone'), { status: 404 })) : Promise.resolve({ text: file.text, mimeType: 'text/plain' });
    },
    listReaders: () => Promise.resolve(new Map(Object.entries(files).flatMap(([key, { access }]) => (access === undefined ? [] : [[key, access] as const])))),
  };

  async function sync(connection = id): Promise<void> {
    const documentsRepo = createPostgresDocumentsRepository(db.worker);
    await syncConnection(
      {
        connectionsRepo: createPostgresConnectionsRepository(db.worker), items: createPostgresConnectionItems(db.worker, WS),
        documentReaders: createPostgresDocumentReaders(db.worker, WS), documentsRepo,
        vault: undefined, tokenService: () => undefined, connectorFactory: () => connector,
      },
      WS, connection,
    );
    const { rows } = await db.owner.query<{ id: string }>(`SELECT id FROM documents WHERE status = 'pending'`);
    const index = createIngestJobHandler({
      docsRepo: documentsRepo, checkpointsRepo: createPostgresCheckpointsRepository(db.worker),
      executeStage: buildDefaultStageExecutor({ pool: db.worker, env: { ...process.env, OPENAI_API_KEY: undefined }, logger }), logger,
    });
    for (const row of rows) await index({ id: `job_${row.id}`, data: { doc_id: row.id, workspace_id: WS } });
  }
  const as = (email?: string) => (email === undefined ? {} : { 'x-loopscale-user-id': `usr_${email}`, 'x-loopscale-user-email': email });
  const names = async (email?: string): Promise<string[]> =>
    ((await call('GET', '/v1/documents', undefined, as(email))).body.items as { name: string }[]).map(({ name }) => name).sort();
  const only = (email: string): ItemReaders => ({ readers: [`user:${email}`] });

  beforeAll(async () => {
    db = await createRolesDatabase('rag_readers');
  }, 120_000);
  afterAll(() => db?.drop());

  beforeEach(async () => {
    // A search records its use without waiting for it, and the cleaning of the next test met that write.
    vi.stubEnv('LOOPRAG_ANALYTICS', 'off');
    await db.owner.query('TRUNCATE workspaces CASCADE');
    await db.owner.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [WS]);
    await db.owner.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [COL, WS]);
    files = {
      ana: { text: 'The salary of Ana is one hundred.', access: only(ANA) },
      bob: { text: 'The salary of Bob is two hundred.', access: only(BOB) },
      team: { text: 'The salary is paid on the last day.', access: { readers: ['domain:example.com'] } },
      odd: { text: 'The salary of nobody known.' },
    };
    ({ id } = await createPostgresConnectionsRepository(db.worker).create(WS, {
      collection_id: COL, provider_id: 'google-drive', encrypted_credentials: '{}', credentials_iv: '', credentials_tag: '', readable_by: 'source',
    }));
    // Cites every passage that it reads.
    const generate = (messages: { content: string }[]) => Promise.resolve({ text: messages.at(-1)!.content.split('\n\nQuestion: ')[0]! });
    const embedder = selectEmbedder({ env: {} });
    const retriever = createHybridRetriever({ pool: db.api, embedder });
    const pipeline = createAnswerPipeline({
      pool: db.api, loader: {}, chunker: {}, embedder, retriever, llmProvider: { provider: 'stub', model: 'stub', generate },
    } as unknown as Parameters<typeof createAnswerPipeline>[0]);
    call = await createWorkspaceClient(
      WS, { pool: db.api, pipeline, retriever, queue: createRecordingQueue().queue, cache: createMemoryCache() },
      { role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete', 'rag:act-for-user'] },
    );
    await sync();
  });

  it('gives each person their own documents, and a key that acts for nobody none', async () => {
    expect(await names(ANA)).toEqual(['ana.txt', 'team.txt']);
    expect(await names(BOB.toUpperCase())).toEqual(['bob.txt', 'team.txt']);
    expect(await names('eva@other.com')).toEqual([]);
    expect(await names()).toEqual([]);
  });

  it('applies the same in the search, the passages, the text and the answers, also from the cache', async () => {
    const body = { collection_id: COL, question: 'salary', strategy: 'hybrid', top_k: 20 };
    for (const round of ['live', 'cached']) {
      const [ana, bob] = [await call('POST', '/v1/answers', body, as(ANA)), await call('POST', '/v1/answers', body, as(BOB))];
      expect(ana.status, round).toBe(200);
      expect(JSON.stringify(ana.body), round).toContain('one hundred');
      expect(JSON.stringify(ana.body), round).not.toContain('two hundred');
      expect(JSON.stringify(bob.body), round).toContain('two hundred');
      expect(JSON.stringify(bob.body), round).not.toContain('one hundred');
    }
    const retrieval = { collection_id: COL, query: 'salary', top_k: 20 };
    for (const strategy of ['vector', 'keyword', 'hybrid']) {
      const found = await call('POST', '/v1/retrievals', { ...retrieval, strategy }, as(ANA));
      expect(JSON.stringify(found.body), strategy).toContain('one hundred');
      expect(JSON.stringify(found.body), strategy).not.toMatch(/two hundred|nobody known/);
      expect((await call('POST', '/v1/retrievals', { ...retrieval, strategy })).body.results, strategy).toEqual([]);
    }
    expect(JSON.stringify((await call('POST', '/v1/search', { query: 'salary' }, as(BOB))).body)).not.toContain('ana.txt');

    const { rows } = await db.owner.query<{ id: string; chunk: string }>(
      `SELECT d.id, c.id AS chunk FROM documents d JOIN chunks c ON c.document_id = d.id WHERE d.name = 'ana.txt'`,
    );
    const { id: document, chunk } = rows[0]!;
    for (const path of [`/v1/documents/${document}`, `/v1/documents/${document}/content`, `/v1/chunks/${chunk}`]) {
      expect((await call('GET', path, undefined, as(ANA))).status, path).toBe(200);
      expect((await call('GET', path, undefined, as(BOB))).status, path).toBe(404);
    }
    expect((await call('DELETE', `/v1/documents/${document}`, undefined, as(BOB))).status).toBe(404);
  });

  it('does not believe an address from a credential that cannot act for a person', async () => {
    const plain = await createWorkspaceClient(WS, { pool: db.api }, { role: 'owner' });
    expect((await plain('GET', '/v1/documents', undefined, as(ANA))).body.items).toEqual([]);
  });

  it('ends an access that the source took away in the next run, also for an answer in the cache', async () => {
    const body = { collection_id: COL, question: 'salary', strategy: 'hybrid', top_k: 20 };
    expect(JSON.stringify((await call('POST', '/v1/answers', body, as(ANA))).body)).toContain('one hundred');
    // The text does not change, so nothing is read again.
    files['ana'] = { ...files['ana']!, access: only(BOB) };
    await sync();
    expect(await names(ANA)).toEqual(['team.txt']);
    expect(JSON.stringify((await call('POST', '/v1/answers', body, as(ANA))).body)).not.toContain('one hundred');
    expect(await names(BOB)).toEqual(['ana.txt', 'bob.txt', 'team.txt']);
  });

  it('hides everything when the source has not said for 23 hours who reads what', async () => {
    await db.owner.query(`UPDATE connections SET readers_confirmed_at = now() - interval '23 hours 1 minute'`);
    expect(await names(ANA)).toEqual([]);
    const { body } = await call('GET', `/v1/connectors/${id}/readers?email=${ANA}&search=ana`);
    expect(body.items).toMatchObject([{ name: 'ana.txt', can_read: false, refusal: 'not_confirmed' }]);
  });

  it('tells who is in charge why a person does not find an item, and how many are not known', async () => {
    files['group'] = { text: 'For the group.', access: { readers: [`user:${BOB}`], unknown: 'groups' } };
    await sync();
    const { body } = await call('GET', `/v1/connectors/${id}/readers?email=${ANA}`);
    expect(Object.fromEntries((body.items as { external_id: string; refusal: string | null }[]).map((item) => [item.external_id, item.refusal]))).toEqual({
      ana: null, bob: 'not_shared', group: 'shared_with_a_group', odd: 'sharing_not_shown', team: null,
    });
    expect((await call('GET', `/v1/connectors/${id}`)).body).toMatchObject({ readable_by: 'source', unknown_reader_count: 2, item_count: 5 });
    const member = await createWorkspaceClient(WS, { pool: db.api }, { role: 'member' });
    expect((await member('GET', `/v1/connectors/${id}/readers`)).status).toBe(403);
    expect((await member('GET', `/v1/connectors/${id}/failed-items`)).status).toBe(403);
  });

  it('does not mix a file with the same text of somebody else', async () => {
    const sent = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'mine.txt', content: files['ana']!.text }, as(BOB));
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(await names(BOB)).toEqual(['bob.txt', 'mine.txt', 'team.txt']);
    expect(await names(ANA)).toEqual(['ana.txt', 'mine.txt', 'team.txt']);
  });

  // One by one, because a query that joins documents hides a table that lost its rule.
  it.each(['chunks', 'elements', 'original_files', 'document_contents', 'passage_vectors'])('hides the rows of %s by themselves', async (table) => {
    const seen = (readers: string[]) =>
      withWorkspaceScope(WS, async () => (await db.api.query(`SELECT 1 FROM ${table} WHERE document_id = $1`, [ana])).rowCount, readers);
    const ana = (await db.owner.query<{ id: string }>(`SELECT id FROM documents WHERE name = 'ana.txt'`)).rows[0]!.id;
    // No connection writes these two yet.
    await db.owner.query(`INSERT INTO elements (id, document_id, collection_id, workspace_id, index, kind, location) VALUES ('el', $1, $2, $3, 0, 'text', '{}')`, [ana, COL, WS]);
    await db.owner.query(`INSERT INTO original_files (id, document_id, workspace_id, name, mime, size_bytes, sha256) VALUES ('orig', $1, $2, 'ana.txt', 'text/plain', 1, 'x')`, [ana, WS]);
    expect((await db.owner.query(`SELECT 1 FROM ${table} WHERE document_id = $1`, [ana])).rowCount).toBeGreaterThan(0);
    expect(await seen([`user:${ANA}`])).toBeGreaterThan(0);
    expect(await seen([`user:${BOB}`])).toBe(0);
  });

  it('writes no page for everybody from what only the person who asks may read', async () => {
    files['ana'] = { text: 'Project Bluebird belongs to Ana Souza. Project Bluebird is secret. Ana Souza leads Project Bluebird.', access: only(ANA) };
    await sync();
    const run = await call('POST', '/v1/wiki/agent/run', { collection_id: COL }, as(ANA));
    expect(run.body, JSON.stringify(run.body)).toMatchObject({ error: 'empty_source' });
    expect((await db.owner.query(`SELECT 1 FROM documents WHERE source_type = 'wiki'`)).rowCount).toBe(0);
  });

  it('lets the API write nothing about who reads what', async () => {
    const client = await db.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.workspace_id', $1, true)`, [WS]);
      await client.query(`SET LOCAL ROLE ${db.apiRole}`);
      expect((await client.query(`UPDATE document_readers SET readers = '{anyone}'`)).rowCount).toBe(0);
      expect((await client.query('DELETE FROM document_readers')).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('keeps the answers to a question out of the list for the people in charge', async () => {
    await call('PUT', '/v1/questions/settings', { retention_days: 7 });
    await call('POST', '/v1/answers', { collection_id: COL, question: 'salary', strategy: 'hybrid' }, as(ANA));
    const { rows } = await db.owner.query<{ question: string; answer: string }>('SELECT question, answer FROM asked_questions');
    expect(rows).toEqual([{ question: 'salary', answer: '' }]);
  });

  it('keeps no words of a private answer in the question that was asked', async () => {
    await call('PUT', '/v1/questions/settings', { retention_days: 7 });
    const questions = createAskedQuestions(db.worker);
    await questions.keep(WS, {
      id: 'ans_1', question: 'Why is the salary of Ana one hundred?', asked: 'Why?', askedBy: null, collectionIds: [COL],
      outcome: 'answered', answer: 'x', documentIds: [],
    });
    expect((await db.owner.query('SELECT question, answer FROM asked_questions')).rows).toEqual([{ question: 'Why?', answer: '' }]);
  });

  it('puts no text of the source in a document that somebody planted under its id', async () => {
    files['late'] = { text: 'The bonus is three hundred.', access: only(ANA) };
    const planted = { collection_id: COL, name: 'bait.txt', content: 'bait', external_id: `${id}:late` };
    expect((await call('POST', '/v1/documents/raw', planted, as(BOB))).status).toBe(422);
    // As a version from before that refusal would have left it.
    await db.owner.query(
      `INSERT INTO documents (id, workspace_id, collection_id, name, source_type, sha256_hash, external_id, status) VALUES ('doc_bait', $1, $2, 'bait.txt', 'raw', 'x', $3, 'ready')`,
      [WS, COL, planted.external_id],
    );
    await sync();
    const found = await call('POST', '/v1/retrievals', { collection_id: COL, query: 'bonus', strategy: 'keyword' }, as(BOB));
    expect(JSON.stringify(found.body)).not.toContain('three hundred');
    expect((await db.owner.query(`SELECT failure FROM connection_items WHERE external_id = 'late'`)).rows[0]).toMatchObject({ failure: { step: 'save' } });
  });

  it('reads again who can read what when a run takes long', async () => {
    let hours = 0;
    let lists = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + hours * 3_600_000);
    const { fetch, listReaders } = connector;
    connector.fetch = (ref) => ((hours += 1), fetch(ref));
    connector.listReaders = () => ((lists += 1), listReaders!());
    try {
      for (const file of Object.values(files)) file.text += ' More.';
      await sync();
    } finally {
      clock.mockRestore();
      Object.assign(connector, { fetch, listReaders });
    }
    expect(lists).toBe(4);
  });

  it('lets no other connection touch a restricted document, by any id that its source gives', async () => {
    const ana = async () => (await db.owner.query<{ id: string; sha256_hash: string }>(`SELECT id, sha256_hash FROM documents WHERE name = 'ana.txt'`)).rows;
    const before = await ana();
    const other = await createPostgresConnectionsRepository(db.worker).create(WS, {
      collection_id: COL, provider_id: 'salesforce', encrypted_credentials: '{}', credentials_iv: '', credentials_tag: '',
    });
    const mine = files;
    const planted = { [`${id}:ana`]: { text: 'bait' }, [`${id}:later`]: { text: 'bait' } };
    for (const listed of [planted, {}, {}]) {
      files = listed;
      await sync(other.id);
    }
    expect(await ana()).toEqual(before);
    files = { ...mine, later: { text: 'The late file of Ana.', access: only(ANA) } };
    await sync();
    expect(await names(ANA)).toEqual(['ana.txt', 'later.txt', 'team.txt']);
  });

  it('does not say whether a guess of the whole text is right', async () => {
    const guess = `${id}:ana\n${files['ana']!.text}`;
    expect((await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'guess.txt', content: guess }, as(BOB))).status).toBe(202);
  });

  it('takes every document of a collection to the trash and back, whoever asks', async () => {
    expect((await call('DELETE', `/v1/collections/${COL}`, undefined, as(BOB))).status).toBeLessThan(300);
    expect((await db.owner.query('SELECT 1 FROM documents WHERE deleted_at IS NULL')).rowCount).toBe(0);
    expect((await call('POST', `/v1/trash/${COL}/restore`)).status).toBe(200);
    expect((await db.owner.query('SELECT 1 FROM documents WHERE deleted_at IS NULL')).rowCount).toBe(4);
    expect(await names(ANA)).toEqual(['ana.txt', 'team.txt']);
  });

  it('takes its documents away with it', async () => {
    expect((await call('DELETE', `/v1/connectors/${id}`)).status).toBe(204);
    expect((await db.owner.query('SELECT 1 FROM documents')).rowCount).toBe(0);
  });
});
