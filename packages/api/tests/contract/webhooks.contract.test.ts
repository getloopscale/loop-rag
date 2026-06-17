/**
 * R4.1.6 T4.1 + T4.2 — contract tests for /v1/webhook_endpoints CRUD +
 * /v1/webhook_deliveries audit endpoint.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * Goal sub-goals 1-3 exercised here:
 * - sub-goal 1: secret returned ONCE at POST; subsequent reads `secret: null`
 * - sub-goal 2: CRUD endpoints work; 404/422 paths
 * - sub-goal 3: audit endpoint paginated; EC-8 unknown filter → 200 empty
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store.js';

describe('POST /v1/webhook_endpoints (R4.1.6 T4.1)', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp({
      webhookEndpointsRepository: createInMemoryWebhookEndpointsRepository(),
    });
  });

  it('201 returns id (wh_*) + secret (base64url, 20+ chars) ONCE — sub-goal 1', async () => {
    const res = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'e1', url: 'https://r.test/w', active: true }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; secret: string; active: boolean };
    expect(body.id).toMatch(/^wh_/);
    expect(body.secret).toMatch(/^[a-zA-Z0-9_-]{20,}$/);
    expect(body.active).toBe(true);
  });

  it('422 on invalid URL (non-http(s))', async () => {
    const res = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'e1', url: 'ftp://x.test', active: true }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_webhook_endpoint_params');
  });

  it('422 on missing required name', async () => {
    const res = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://r.test' }),
    });
    expect(res.status).toBe(422);
  });

  it('422 on unknown key (strict() rejects "secret" — server-generated only)', async () => {
    const res = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'e', url: 'https://r.test', secret: 'should-be-rejected' }),
    });
    expect(res.status).toBe(422);
  });
});

describe('GET /v1/webhook_endpoints (list + by_id) — secret hidden (sub-goal 1)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: ReturnType<typeof createInMemoryWebhookEndpointsRepository>;

  beforeEach(() => {
    repo = createInMemoryWebhookEndpointsRepository();
    app = createApp({ webhookEndpointsRepository: repo });
  });

  it('GET /v1/webhook_endpoints/:id returns secret:null (redaction invariant)', async () => {
    const { id } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const res = await app.request(`/v1/webhook_endpoints/${id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; secret: string | null };
    expect(body.id).toBe(id);
    expect(body.secret).toBeNull();
  });

  it('GET /v1/webhook_endpoints/:id returns 404 for unknown id', async () => {
    const res = await app.request('/v1/webhook_endpoints/wh_does_not_exist');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('webhook_endpoint_not_found');
  });

  it('GET /v1/webhook_endpoints paginates (?limit&cursor)', async () => {
    for (let i = 0; i < 5; i++) {
      await repo.create('default', { name: `n${i}`, url: `https://r${i}.test` });
    }
    const res1 = await app.request('/v1/webhook_endpoints?limit=2');
    expect(res1.status).toBe(200);
    const page1 = (await res1.json()) as { items: Array<{ id: string; secret: null }>; next_cursor: string | null };
    expect(page1.items.length).toBe(2);
    expect(page1.next_cursor).not.toBeNull();
    expect(page1.items[0]!.secret).toBeNull();
    const res2 = await app.request(`/v1/webhook_endpoints?limit=2&cursor=${page1.next_cursor}`);
    const page2 = (await res2.json()) as { items: Array<{ id: string }> };
    expect(page2.items.length).toBe(2);
    expect(page2.items[0]!.id > page1.items[1]!.id).toBe(true);
  });
});

describe('PATCH + DELETE /v1/webhook_endpoints (sub-goal 2)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: ReturnType<typeof createInMemoryWebhookEndpointsRepository>;

  beforeEach(() => {
    repo = createInMemoryWebhookEndpointsRepository();
    app = createApp({ webhookEndpointsRepository: repo });
  });

  it('PATCH 200 applies partial changes; secret still null', async () => {
    const { id } = await repo.create('default', { name: 'old', url: 'https://r.test', active: true });
    const res = await app.request(`/v1/webhook_endpoints/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'new', active: false }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { name: string; active: boolean; secret: null };
    expect(body.name).toBe('new');
    expect(body.active).toBe(false);
    expect(body.secret).toBeNull();
  });

  it('PATCH 404 on unknown id', async () => {
    const res = await app.request('/v1/webhook_endpoints/wh_x', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: false }),
    });
    expect(res.status).toBe(404);
  });

  it('DELETE 204 on success', async () => {
    const { id } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const res = await app.request(`/v1/webhook_endpoints/${id}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
    const check = await app.request(`/v1/webhook_endpoints/${id}`);
    expect(check.status).toBe(404);
  });

  it('DELETE 404 on unknown id', async () => {
    const res = await app.request('/v1/webhook_endpoints/wh_x', { method: 'DELETE' });
    expect(res.status).toBe(404);
  });
});

describe('GET /v1/webhook_deliveries (T4.2 audit endpoint — sub-goal 3 + EC-8)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: ReturnType<typeof createInMemoryWebhookEndpointsRepository>;

  beforeEach(() => {
    repo = createInMemoryWebhookEndpointsRepository();
    app = createApp({ webhookEndpointsRepository: repo });
  });

  it('200 returns paginated list filtered by endpoint_id', async () => {
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    await repo.recordDelivery({
      endpoint_id: epId,
      event_type: 'document.created',
      payload: {
        event_id: 'evt_1',
        event_type: 'document.created',
        data: { document_id: 'd1', collection: 'c1', occurred_at: '2026-06-08T00:00:00.000Z' },
      },
    });
    const res = await app.request(`/v1/webhook_deliveries?endpoint_id=${epId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ endpoint_id: string }> };
    expect(body.items.length).toBe(1);
    expect(body.items[0]!.endpoint_id).toBe(epId);
  });

  it('EC-8: unknown endpoint_id filter → 200 + empty list (NOT 404)', async () => {
    const res = await app.request('/v1/webhook_deliveries?endpoint_id=wh_does_not_exist');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; next_cursor: string | null };
    expect(body.items).toEqual([]);
    expect(body.next_cursor).toBeNull();
  });

  it('200 without endpoint_id returns all deliveries', async () => {
    const { id: a } = await repo.create('default', { name: 'a', url: 'https://r.test' });
    const { id: b } = await repo.create('default', { name: 'b', url: 'https://r.test' });
    await repo.recordDelivery({
      endpoint_id: a,
      event_type: 'document.created',
      payload: { event_id: 'e1', event_type: 'document.created', data: { document_id: 'd', collection: 'c', occurred_at: '2026-06-08T00:00:00.000Z' } },
    });
    await repo.recordDelivery({
      endpoint_id: b,
      event_type: 'document.created',
      payload: { event_id: 'e2', event_type: 'document.created', data: { document_id: 'd', collection: 'c', occurred_at: '2026-06-08T00:00:00.000Z' } },
    });
    const res = await app.request('/v1/webhook_deliveries');
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items.length).toBe(2);
  });
});
