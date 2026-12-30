/** What a webhook endpoint hears about a document, over HTTP and on the real database (#350). */
import { WebhookPayloadSchema, type WebhookPayload } from 'looprag-contract/webhook';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { createRecordingQueue, createWorkspaceClient, seedWorkspaceCollection, type TestCall } from './_helpers/documents.js';
import { describeIntegration } from './_helpers/env.js';

const WS = 'default';
const COL = 'col_events';

describeIntegration('the events of a document', () => {
  setupCleanDb({ beforeEach, afterAll });
  let pool: Pool;
  let call: TestCall;

  const addEndpoint = async (id: string, workspace: string, active: boolean): Promise<void> => {
    await pool.query('INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING', [workspace]);
    await pool.query(
      `INSERT INTO webhook_endpoints (id, workspace_id, name, url, secret, active) VALUES ($1, $2, $1, 'https://example.com', 's', $3)`,
      [id, workspace, active],
    );
  };
  /** The events written since the last call, in the order they leave. */
  const heard = async (): Promise<WebhookPayload[]> => {
    const { rows } = await pool.query<{ endpoint_id: string; payload: unknown }>(
      `WITH gone AS (DELETE FROM webhook_deliveries RETURNING *) SELECT endpoint_id, payload FROM gone ORDER BY created_at`,
    );
    expect(rows.every((row) => row.endpoint_id === 'whe_here')).toBe(true);
    return rows.map((row) => WebhookPayloadSchema.parse(row.payload));
  };
  const types = async (): Promise<string[]> => (await heard()).map((event) => event.event_type);
  const create = async (): Promise<string> => {
    const created = await call('POST', '/v1/documents/raw', { collection_id: COL, name: 'a.txt', content: 'five days' });
    expect(created.status).toBe(202);
    return created.body.id as string;
  };

  beforeEach(async () => {
    await seedWorkspaceCollection(WS, COL);
    pool = await getPool();
    call = await createWorkspaceClient(WS, { queue: createRecordingQueue().queue });
    await pool.query('DELETE FROM webhook_endpoints');
    await addEndpoint('whe_here', WS, true);
    await addEndpoint('whe_off', WS, false);
    await addEndpoint('whe_other', 'ws_other', true);
  });

  it('are one for its creation and one for its removal', async () => {
    const id = await create();
    expect(await heard()).toMatchObject([
      { event_type: 'document.created', data: { document_id: id, collection: COL } },
    ]);
    expect((await call('DELETE', `/v1/documents/${id}`)).status).toBe(204);
    expect(await types()).toEqual(['document.deleted']);
  });

  it('tell the way of a page through the trash once', async () => {
    const page = await call('POST', '/v1/wiki/pages', { collection_id: COL, name: 'a.md', content: 'five days' });
    const id = page.body.id as string;
    expect(await types()).toEqual(['document.created']);
    await call('DELETE', `/v1/documents/${id}`);
    expect(await types()).toEqual(['document.deleted']);
    await call('DELETE', `/v1/documents/${id}?permanent=true`);
    expect(await types()).toEqual([]);
  });

  it('carry the reason of a failure, which the document also shows until it is retried', async () => {
    const id = await create();
    const documents = createPostgresDocumentsRepository(pool);
    const failure = { code: 'no_text', message: 'The document has no text to index.' } as const;
    await documents.update(WS, id, { status: 'processing' });
    await heard();
    await documents.update(WS, id, { status: 'failed', failure });

    expect(await heard()).toMatchObject([
      { event_type: 'document.status_changed', data: { old_status: 'processing', new_status: 'failed' } },
      { event_type: 'document.failed', data: { document_id: id, failure } },
    ]);
    expect((await call('GET', `/v1/documents/${id}`)).body.failure).toEqual(failure);

    expect((await call('POST', `/v1/documents/${id}/retry`)).status).toBe(202);
    expect((await call('GET', `/v1/documents/${id}`)).body.failure).toBeNull();
  });

  it('are not written when the change is undone', async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO documents (id, workspace_id, collection_id, name, source_type, status) VALUES ('doc_undone', $1, $2, 'x', 'raw', 'pending')`,
      [WS, COL],
    );
    await client.query('ROLLBACK');
    client.release();
    expect(await types()).toEqual([]);
  });
});
