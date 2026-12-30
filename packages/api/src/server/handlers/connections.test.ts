/**
 * M21 T0.2 — connection-management routes (list/get/delete).
 * RED-first: status-code contract + per-verb scope + workspace isolation + D4 409-on-syncing,
 * against the in-memory ConnectionsRepository (no DB — the pg path is proven at dogfood).
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';
import { createInMemoryConnectionItems } from '../store/connection-items.js';
import { createInMemoryConnectionsRepository, type ConnectionsRepository } from '../store/connections-store.js';

import { registerConnectionsRoutes } from './connections.js';

const cred = { encrypted_credentials: 'enc', credentials_iv: 'iv', credentials_tag: 'tag' };

function appWith(
  principal: Principal,
  repo: ConnectionsRepository,
  items = createInMemoryConnectionItems(),
): OpenAPIHono<{ Variables: { principal: Principal } }> {
  const app = new OpenAPIHono<{ Variables: { principal: Principal } }>();
  app.use('*', async (c, next) => {
    c.set('principal', principal);
    await next();
  });
  registerConnectionsRoutes(app as unknown as OpenAPIHono, { connectionsRepo: repo, itemsOf: () => items });
  return app;
}

const rw: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read', 'rag:write', 'rag:delete'] };

describe('connection-management routes (M21 T0.2)', () => {
  it('GET /v1/connectors lists this workspace connections (200)', async () => {
    const repo = createInMemoryConnectionsRepository();
    await repo.create('ws1', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    await repo.create('ws2', { collection_id: 'c2', provider_id: 'gmail', ...cred });
    const res = await appWith(rw, repo).request('/v1/connectors');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string; provider_id: string }[] };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.provider_id).toBe('dropbox');
    // never leaks the credential
    expect(JSON.stringify(body)).not.toContain('enc');
  });

  it('GET /v1/connectors/:id returns 200 for own, 404 for unknown', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws1', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    const app = appWith(rw, repo);
    expect((await app.request(`/v1/connectors/${conn.id}`)).status).toBe(200);
    expect((await app.request('/v1/connectors/conn_unknown')).status).toBe(404);
  });

  it('DELETE /v1/connectors/:id returns 204 then GET → 404', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws1', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    const app = appWith(rw, repo);
    expect((await app.request(`/v1/connectors/${conn.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await app.request(`/v1/connectors/${conn.id}`)).status).toBe(404);
  });

  it('DELETE returns 409 when the connection is syncing (D4)', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws1', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    await repo.claimForSync('ws1', conn.id); // status → syncing
    const res = await appWith(rw, repo).request(`/v1/connectors/${conn.id}`, { method: 'DELETE' });
    expect(res.status).toBe(409);
    expect(await repo.get('ws1', conn.id)).toBeDefined(); // row preserved
  });

  it('enforces per-verb scope: 403 without the required scope', async () => {
    const repo = createInMemoryConnectionsRepository();
    const conn = await repo.create('ws1', { collection_id: 'c1', provider_id: 'dropbox', ...cred });
    const noRead: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:write'] };
    const noDelete: Principal = { workspaceId: 'ws1', userId: 'u1', role: 'member', scopes: ['rag:read'] };
    expect((await appWith(noRead, repo).request('/v1/connectors')).status).toBe(403);
    expect((await appWith(noDelete, repo).request(`/v1/connectors/${conn.id}`, { method: 'DELETE' })).status).toBe(403);
  });

  it('/v1/connectors/:id does not crash on a provider-like id (no route shadow)', async () => {
    const repo = createInMemoryConnectionsRepository();
    // 'dropbox' is a valid single segment for :id → treated as an unknown id → 404, not a 500
    expect((await appWith(rw, repo).request('/v1/connectors/dropbox')).status).toBe(404);
  });
});
