import { describe, expect, it, vi } from 'vitest';
import type PgBoss from 'pg-boss';

import { createApp } from '../../src/server/app.js';
import { createInMemoryWebhookEndpointsRepository } from '../../src/server/store/webhook-endpoints-store.js';
import { queueDatabase } from '../support/queue-database.js';

interface CollectionBody {
  id: string;
  name: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface ListBody {
  items: CollectionBody[];
}

interface NotFoundBody {
  error: string;
  id: string;
}

async function postCollection(app: ReturnType<typeof createApp>, body: object = {}): Promise<CollectionBody> {
  const res = await app.request('/v1/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as CollectionBody;
}

describe('POST /v1/collections: R4.1 minimal-slice contract', () => {
  it('returns 201 with body { id: col_<cuid2>, name: null, created_at: ISO }', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as CollectionBody;
    expect(body.id).toMatch(/^col_[a-z0-9]+$/);
    expect(body.id.length).toBeGreaterThanOrEqual(8);
    expect(body.name).toBeNull();
    expect(() => new Date(body.created_at).toISOString()).not.toThrow();
  });

  it('echoes a provided name', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'docs-internal' }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as CollectionBody;
    expect(body.name).toBe('docs-internal');
  });

  it('two consecutive calls return DIFFERENT ids (cuid2 wired, not hard-coded)', async () => {
    const app = createApp();

    const res1 = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res2 = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    const body1 = (await res1.json()) as { id: string };
    const body2 = (await res2.json()) as { id: string };
    expect(body1.id).not.toBe(body2.id);
  });

  it('responds 201 even with no body / no content-type', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', { method: 'POST' });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    expect(body.id).toMatch(/^col_/);
  });
});

describe('GET /v1/collections — list (R4.1.1 close-out)', () => {
  it('returns 200 with empty items array on a fresh app', async () => {
    const app = createApp();
    const res = await app.request('/v1/collections');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListBody;
    expect(body.items).toEqual([]);
  });

  it('returns 200 with created collections in created_at DESC order (newest first — issue #110)', async () => {
    const app = createApp();
    const a = await postCollection(app, { name: 'alpha' });
    const b = await postCollection(app, { name: 'bravo' });

    const res = await app.request('/v1/collections');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListBody;
    expect(body.items).toHaveLength(2);
    // Newest-first: the last-created collection is at the top.
    expect(body.items[0]?.id).toBe(b.id);
    expect(body.items[1]?.id).toBe(a.id);
  });

  it('paginates newest-first with X-Total-Count so a new collection stays visible on page 1 (issue #110)', async () => {
    const app = createApp();
    const a = await postCollection(app, { name: 'first' });
    const b = await postCollection(app, { name: 'second' });
    const c = await postCollection(app, { name: 'third' });

    // Page 1 with limit=2 must be the TWO NEWEST (third, second) — never the two
    // oldest. Under the old asc+cap behavior, a freshly-created collection past
    // the default window was invisible on page 1 (the #110 dogfood flake).
    const page1 = await app.request('/v1/collections?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.headers.get('X-Total-Count')).toBe('3');
    const p1 = (await page1.json()) as ListBody;
    expect(p1.items.map((i) => i.id)).toEqual([c.id, b.id]);

    // Page 2 (offset=2) has the remaining oldest.
    const page2 = await app.request('/v1/collections?limit=2&offset=2');
    const p2 = (await page2.json()) as ListBody;
    expect(p2.items.map((i) => i.id)).toEqual([a.id]);
  });
});

describe('GET /v1/collections/:id — by_id (R4.1.1 close-out)', () => {
  it('returns 200 with the matching collection', async () => {
    const app = createApp();
    const created = await postCollection(app, { name: 'lookup-target' });

    const res = await app.request(`/v1/collections/${created.id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as CollectionBody;
    expect(body.id).toBe(created.id);
    expect(body.name).toBe('lookup-target');
  });

  it('returns 404 with { error, id } on unknown id', async () => {
    const app = createApp();
    const res = await app.request('/v1/collections/col_unknown_xxx');
    expect(res.status).toBe(404);
    const body = (await res.json()) as NotFoundBody;
    expect(body.error).toBe('collection_not_found');
    expect(body.id).toBe('col_unknown_xxx');
  });
});

describe('PATCH /v1/collections/:id — update (R4.1.1 close-out)', () => {
  it('returns 200 with updated name on partial body', async () => {
    const app = createApp();
    const created = await postCollection(app, { name: 'original' });

    const res = await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'renamed' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CollectionBody;
    expect(body.id).toBe(created.id);
    expect(body.name).toBe('renamed');
  });

  it('preserves untouched fields when body is empty {}', async () => {
    const app = createApp();
    const created = await postCollection(app, { name: 'unchanged', metadata: { tag: 'x' } });

    const res = await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CollectionBody;
    expect(body.name).toBe('unchanged');
    expect(body.metadata).toEqual({ tag: 'x' });
  });

  it('returns 404 on unknown id', async () => {
    const app = createApp();
    const res = await app.request('/v1/collections/col_does_not_exist', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'whatever' }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as NotFoundBody;
    expect(body.error).toBe('collection_not_found');
  });
});

describe('DELETE /v1/collections/:id — delete (R4.1.1 close-out)', () => {
  it('returns 204 with no body on success and removes from list', async () => {
    const app = createApp();
    const created = await postCollection(app, { name: 'to-delete' });

    const res = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');

    const listRes = await app.request('/v1/collections');
    const list = (await listRes.json()) as ListBody;
    expect(list.items.find((c) => c.id === created.id)).toBeUndefined();
  });

  it('returns 404 on unknown id', async () => {
    const app = createApp();
    const res = await app.request('/v1/collections/col_never_existed', { method: 'DELETE' });
    expect(res.status).toBe(404);
    const body = (await res.json()) as NotFoundBody;
    expect(body.error).toBe('collection_not_found');
  });

  it('is idempotent for the operator: second DELETE on same id returns 404', async () => {
    const app = createApp();
    const created = await postCollection(app, {});

    const res1 = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(res1.status).toBe(204);

    const res2 = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(res2.status).toBe(404);
  });
});

// F-tests-3 fix: collection webhook emission contract tests (sub-goal 5)
describe('POST/PATCH/DELETE /v1/collections — webhook emission (R4.1.6 T5.1 / F-tests-3)', () => {
  function makeQueueAndApp() {
    const queue = { ...queueDatabase, send: vi.fn().mockResolvedValue('job-1') } as unknown as PgBoss;
    const webhookRepo = createInMemoryWebhookEndpointsRepository();
    const app = createApp({ queue, webhookEndpointsRepository: webhookRepo });
    return { queue, webhookRepo, app };
  }

  it('POST /v1/collections emits collection.created to active endpoints', async () => {
    const { queue, webhookRepo, app } = makeQueueAndApp();
    await webhookRepo.create('default', { name: 'receiver', url: 'https://r.test', active: true });
    await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'test-col' }),
    });
    const sendMock = queue.send as ReturnType<typeof vi.fn>;
    expect(sendMock).toHaveBeenCalled();
    const [, jobData] = sendMock.mock.calls[0]!;
    expect(jobData.payload.event_type).toBe('collection.created');
  });

  it('PATCH /v1/collections/:id emits collection.updated', async () => {
    const { queue, webhookRepo, app } = makeQueueAndApp();
    await webhookRepo.create('default', { name: 'receiver', url: 'https://r.test', active: true });
    const created = await postCollection(app, { name: 'old' });
    const sendMock = queue.send as ReturnType<typeof vi.fn>;
    sendMock.mockClear();
    await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'new' }),
    });
    expect(sendMock).toHaveBeenCalled();
    const [, jobData] = sendMock.mock.calls[0]!;
    expect(jobData.payload.event_type).toBe('collection.updated');
  });

  it('DELETE /v1/collections/:id emits collection.deleted', async () => {
    const { queue, webhookRepo, app } = makeQueueAndApp();
    await webhookRepo.create('default', { name: 'receiver', url: 'https://r.test', active: true });
    const created = await postCollection(app, { name: 'to-delete' });
    const sendMock = queue.send as ReturnType<typeof vi.fn>;
    sendMock.mockClear();
    await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(sendMock).toHaveBeenCalled();
    const [, jobData] = sendMock.mock.calls[0]!;
    expect(jobData.payload.event_type).toBe('collection.deleted');
  });

  it('best-effort: queue.send failure does NOT fail the collection handler', async () => {
    const { queue, webhookRepo, app } = makeQueueAndApp();
    await webhookRepo.create('default', { name: 'receiver', url: 'https://r.test', active: true });
    (queue.send as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('queue down'));
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'resilient' }),
    });
    expect(res.status).toBe(201);
  });
});
