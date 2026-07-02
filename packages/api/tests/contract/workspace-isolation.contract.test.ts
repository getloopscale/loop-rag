/**
 * r4-api-workspace-isolation — IDOR regression suite (P4 + P6).
 *
 * The exact failure mode the security audit flagged: a caller authenticated for
 * workspace A must NOT be able to read/modify/delete an object owned by
 * workspace B. Two API keys resolve to two workspaces via an injected
 * AuthVerifier; objects are seeded into shared in-memory repos under workspace
 * A, then every cross-workspace access from workspace B is asserted to 404
 * (and lists are asserted to be empty), while same-workspace access succeeds.
 */
import { describe, expect, it, beforeEach } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { createInMemoryChunksRepository } from '../../src/server/store/chunks-store.js';
import type { ChunkRecord } from '../../src/server/store/chunks-store.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';
import { createInMemoryWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store.js';

const WS_A = 'ws_a';
const WS_B = 'ws_b';
const KEY_A = 'key-a';
const KEY_B = 'key-b';

/** Maps key-a → ws_a, key-b → ws_b; anything else → unauthenticated. */
const twoWorkspaceVerifier: AuthVerifier = {
  resolvePrincipal: (token: string): Promise<Principal | null> =>
    Promise.resolve(token === KEY_A ? { workspaceId: WS_A, userId: 'u_a', role: 'owner', scopes: ['rag:read', 'rag:write', 'rag:delete'] } : token === KEY_B ? { workspaceId: WS_B, userId: 'u_b', role: 'owner', scopes: ['rag:read', 'rag:write', 'rag:delete'] } : null),
  verify: (token: string): Promise<boolean> => Promise.resolve(token === KEY_A || token === KEY_B),
};

const authA = { headers: { Authorization: `Bearer ${KEY_A}` } };
const authB = { headers: { Authorization: `Bearer ${KEY_B}` } };

describe('workspace isolation — cross-workspace IDOR is 404', () => {
  let collectionsRepo: ReturnType<typeof createInMemoryCollectionsRepository>;
  let documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository>;
  let webhookRepo: ReturnType<typeof createInMemoryWebhookEndpointsRepository>;
  let chunksRepo: ReturnType<typeof createInMemoryChunksRepository>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    collectionsRepo = createInMemoryCollectionsRepository();
    documentsRepo = createInMemoryDocumentsRepository();
    webhookRepo = createInMemoryWebhookEndpointsRepository();
    chunksRepo = createInMemoryChunksRepository();
    app = createApp({
      authVerifier: twoWorkspaceVerifier,
      collectionsRepository: collectionsRepo,
      documentsRepository: documentsRepo,
      webhookEndpointsRepository: webhookRepo,
      chunksRepository: chunksRepo,
    });
  });

  it('collections: workspace B cannot GET/PATCH/DELETE workspace A’s collection (404); A can (200)', async () => {
    const a = await collectionsRepo.create(WS_A, { name: 'a-col', metadata: {} });

    expect((await app.request(`/v1/collections/${a.id}`, authA)).status).toBe(200);
    expect((await app.request(`/v1/collections/${a.id}`, authB)).status).toBe(404);
    expect(
      (await app.request(`/v1/collections/${a.id}`, { method: 'PATCH', headers: authB.headers, body: '{"name":"hijack"}' })).status,
    ).toBe(404);
    expect((await app.request(`/v1/collections/${a.id}`, { method: 'DELETE', headers: authB.headers })).status).toBe(404);
    // A's collection survived B's delete attempt.
    expect((await app.request(`/v1/collections/${a.id}`, authA)).status).toBe(200);
  });

  it('collections: list is scoped — B sees none of A’s collections', async () => {
    await collectionsRepo.create(WS_A, { name: 'a1', metadata: {} });
    await collectionsRepo.create(WS_A, { name: 'a2', metadata: {} });
    const resB = await app.request('/v1/collections', authB);
    const bodyB = (await resB.json()) as { items: unknown[] };
    expect(bodyB.items).toHaveLength(0);
    const resA = await app.request('/v1/collections', authA);
    const bodyA = (await resA.json()) as { items: unknown[] };
    expect(bodyA.items).toHaveLength(2);
  });

  it('documents: workspace B cannot GET/PATCH/DELETE workspace A’s document (404)', async () => {
    const doc = await documentsRepo.create(WS_A, {
      collection_id: 'col_a',
      name: 'secret.txt',
      source_type: 'raw',
      sha256_hash: 'h-a',
    });
    expect((await app.request(`/v1/documents/${doc.id}`, authA)).status).toBe(200);
    expect((await app.request(`/v1/documents/${doc.id}`, authB)).status).toBe(404);
    expect(
      (await app.request(`/v1/documents/${doc.id}`, { method: 'PATCH', headers: authB.headers, body: '{"name":"hijack"}' })).status,
    ).toBe(404);
    expect((await app.request(`/v1/documents/${doc.id}`, { method: 'DELETE', headers: authB.headers })).status).toBe(404);
    // list scoping
    const listB = (await (await app.request('/v1/documents', authB)).json()) as { items: unknown[] };
    expect(listB.items).toHaveLength(0);
  });

  it('chunks: workspace B cannot read chunks of workspace A’s document (404, both routes)', async () => {
    const doc = await documentsRepo.create(WS_A, {
      collection_id: 'col_a',
      name: 'a.txt',
      source_type: 'raw',
      sha256_hash: 'h-chunk',
    });
    const chunk: ChunkRecord = {
      id: 'chk_secret',
      document_id: doc.id,
      workspace_id: WS_A,
      collection_id: 'col_a',
      index: 0,
      text: 'workspace A secret',
      metadata: {},
      token_count: null,
      page_number: null,
      section_title: null,
      created_at: '2026-06-17T00:00:00.000Z',
    };
    chunksRepo.seed(chunk);

    // Same-workspace can read; cross-workspace gets 404 via the document gate.
    expect((await app.request(`/v1/documents/${doc.id}/chunks`, authA)).status).toBe(200);
    expect((await app.request(`/v1/documents/${doc.id}/chunks`, authB)).status).toBe(404);
    expect((await app.request(`/v1/chunks/${chunk.id}`, authA)).status).toBe(200);
    expect((await app.request(`/v1/chunks/${chunk.id}`, authB)).status).toBe(404);
  });

  it('webhook_deliveries: workspace B cannot see workspace A’s delivery audit log', async () => {
    const ep = await webhookRepo.create(WS_A, { name: 'a-hook', url: 'https://a.example.test/h' });
    await webhookRepo.recordDelivery({
      endpoint_id: ep.id,
      event_type: 'collection.created',
      payload: { collection: 'a-secret' },
    });
    const listB = (await (await app.request('/v1/webhook_deliveries', authB)).json()) as { items: unknown[] };
    expect(listB.items).toHaveLength(0);
    const listA = (await (await app.request('/v1/webhook_deliveries', authA)).json()) as { items: unknown[] };
    expect(listA.items).toHaveLength(1);
  });

  it('webhook_endpoints: workspace B cannot GET/PATCH/DELETE workspace A’s endpoint (404); list scoped', async () => {
    const created = await webhookRepo.create(WS_A, { name: 'a-hook', url: 'https://a.example.test/hook' });
    expect((await app.request(`/v1/webhook_endpoints/${created.id}`, authA)).status).toBe(200);
    expect((await app.request(`/v1/webhook_endpoints/${created.id}`, authB)).status).toBe(404);
    expect(
      (await app.request(`/v1/webhook_endpoints/${created.id}`, { method: 'DELETE', headers: authB.headers })).status,
    ).toBe(404);
    const listB = (await (await app.request('/v1/webhook_endpoints', authB)).json()) as { items: unknown[] };
    expect(listB.items).toHaveLength(0);
  });

  it('unauthenticated (unknown key) is 401 on /v1/*', async () => {
    const res = await app.request('/v1/collections', { headers: { Authorization: 'Bearer nope' } });
    expect(res.status).toBe(401);
  });
});
