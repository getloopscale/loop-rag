/** PostgreSQL keeps no null character, and the text of some files has one between words that are fine (#589). */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { selectEmbedder } from '../../src/server/providers/embedder-selection.js';
import { createDispatchingRetriever } from '../../src/server/providers/retriever-selection.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { createRecordingQueue, createWorkspaceClient, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';
import { createRolesDatabase, type RolesDatabase } from './_helpers/roles-db.js';

const WS = 'ws_null';
const COL = 'col_null';
const logger = { info: () => undefined, error: () => undefined };

describeIntegration('a null character', () => {
  let db: RolesDatabase;
  let call: TestCall;

  const send = (fields: object) =>
    call('POST', '/v1/documents/raw', { collection_id: COL, name: 'pump.txt', content: 'The pump stops.', ...fields });

  async function index(id: string): Promise<void> {
    const handle = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(db.worker), checkpointsRepo: createPostgresCheckpointsRepository(db.worker),
      executeStage: buildDefaultStageExecutor({ pool: db.worker, env: {}, embedder: selectEmbedder({ env: {} }), logger }), logger,
    });
    await handle({ id: `job_of_${id}`, data: { doc_id: id, workspace_id: WS } });
  }

  const found = async (query: string): Promise<string[]> =>
    ((await call('POST', '/v1/retrievals', { collection_id: COL, query, strategy: 'keyword' })).body.results as { text: string }[])
      .map(({ text }) => text);

  beforeAll(async () => {
    db = await createRolesDatabase('rag_null');
  }, 120_000);
  afterAll(() => db?.drop());

  beforeEach(async () => {
    vi.stubEnv('LOOPRAG_ANALYTICS', 'off');
    await db.owner.query('TRUNCATE workspaces CASCADE');
    await db.owner.query('INSERT INTO workspaces (id, name) VALUES ($1, $1)', [WS]);
    await db.owner.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [COL, WS]);
    call = await createWorkspaceClient(WS, {
      pool: db.api, queue: createRecordingQueue().queue,
      retriever: createDispatchingRetriever({ pool: db.api, embedder: selectEmbedder({ env: {} }) }),
    });
  });

  it('in a text becomes a space, and the words around it are found', async () => {
    const sent = await send({ content: 'The pump\u0000stops at noon.' });
    expect(sent.status).toBe(202);
    await index(sent.body.id as string);

    expect(await found('stops')).toEqual(['The pump stops at noon.']);
    expect((await call('GET', `/v1/documents/${sent.body.id}`)).body.status).toBe('ready');
  });

  it('in the passages that a file gave becomes a space too, and a text that only names it stays', async () => {
    const { body } = await send({});
    const chunks = [{ text: 'The pump\u0000stops at night.' }, { text: String.raw`The code \u0000 is a null character.` }];
    const documents = createPostgresDocumentsRepository(db.worker);
    await documents.update(WS, body.id as string, {
      metadata: { raw_content: chunks.map(({ text }) => text).join('\n\n'), loaded_chunks: JSON.stringify(chunks), ingest_mode: 'hi_res' },
    });
    await index(body.id as string);

    expect(await found('night')).toEqual([`The pump stops at night.\n\n${chunks[1]!.text}`]);
  });

  it.each([
    ['name', () => send({ name: 'pump\u0000.txt' })],
    ['metadata', () => send({ metadata: { team: 'pumps\u0000' } })],
    ['external_id', () => send({ external_id: 'pump\u0000' })],
    ['query', () => call('POST', '/v1/retrievals', { collection_id: COL, query: 'pump\u0000', strategy: 'hybrid' })],
    ['filter of a search by meaning', () => call('POST', '/v1/retrievals', { collection_id: COL, query: 'pump', filter: { team: 'pumps\u0000' } })],
    ['filter', () => call('POST', '/v1/retrievals', { collection_id: COL, query: 'pump', strategy: 'keyword', filter: { team: 'pumps\u0000' } })],
  ])('in another field is refused, and the answer says why: %s', async (_field, request) => {
    const { status, body } = await request();
    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain('null character');
  });
});
