/** A cached answer does not outlive the text it came from (#349). */
import { createStubEmbedder } from 'looprag-core/embedders';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_epoch';

describeIntegration('the cached answers of a collection', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let call: TestCall;
  let pageId: string;

  const epoch = async (): Promise<number> =>
    (await pool.query<{ cache_epoch: number }>('SELECT cache_epoch FROM collections WHERE id = $1', [COL])).rows[0]!.cache_epoch;

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    call = await createWorkspaceClient(WS, {
      queue: createRecordingQueue().queue,
      embedder: createStubEmbedder({ dimensions: 1536 }),
    });
    pageId = (await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'refunds.md', content: 'five days' })).body.id as string;
    await pool.query(
      "INSERT INTO chunks (id, document_id, collection_id, workspace_id, index, text) VALUES ('chk_epoch', $1, $2, $3, 0, 'five days')",
      [pageId, COL, WS],
    );
  });

  it('are out of reach after a passage is edited', async () => {
    const before = await epoch();
    expect((await call('PATCH', '/v1/chunks/chk_epoch', { text: 'ten days' })).status).toBe(200);
    expect(await epoch()).toBeGreaterThan(before);
  });

  it('are out of reach after a connector removes a document', async () => {
    const before = await epoch();
    // The call of connector-sync.ts for a source that is gone.
    expect(await createPostgresDocumentsRepository(pool).delete(WS, pageId)).toBe(true);
    expect(await epoch()).toBeGreaterThan(before);
  });
});
