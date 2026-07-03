/**
 * M12 connector-foundation (T4.3) — connector routes contract tests.
 * connect stores an encrypted credential scoped to the workspace (no token in
 * the response); both routes are rag:write; sync enqueues CONNECTOR_SYNC.
 */
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryConnectionsRepository } from '../../src/server/store/connections-store.js';

function makeFakeQueue(): PgBoss {
  return { send: vi.fn(() => Promise.resolve('job-1')), cancel: vi.fn(() => Promise.resolve()) } as unknown as PgBoss;
}

async function connect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
  return app.request('/v1/connectors/google-drive/connect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('connectors routes (M12 T4.3)', () => {
  it('connect stores an encrypted credential scoped to the workspace; response has no token', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository });
    const res = await connect(app, { collection_id: 'col_1', refresh_token: 'ya29.super-secret-refresh' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    // the token NEVER appears in the response
    expect(JSON.stringify(body)).not.toContain('super-secret');
    expect(body['provider_id']).toBe('google-drive');
    expect(body['workspace_id']).toBe('default');
    // it was persisted encrypted (the stored blob is not the plaintext)
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('super-secret');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('connect rejects a missing refresh_token (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await connect(app, { collection_id: 'col_1' });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
  });

  it('sync route enqueues a CONNECTOR_SYNC job for an existing connection', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const queue = makeFakeQueue();
    const app = createApp({ queue, connectionsRepository });
    const created = (await (await connect(app, { collection_id: 'col_1', refresh_token: 'r' })).json()) as { id: string };

    const res = await app.request(`/v1/connectors/${created.id}/sync`, { method: 'POST' });
    expect(res.status).toBe(202);
    expect(queue.send).toHaveBeenCalledWith('connector_sync', { connection_id: created.id, workspace_id: 'default' });
  });

  it('sync route 404s for an unknown connection', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await app.request('/v1/connectors/conn_nope/sync', { method: 'POST' });
    expect(res.status).toBe(404);
  });
});
