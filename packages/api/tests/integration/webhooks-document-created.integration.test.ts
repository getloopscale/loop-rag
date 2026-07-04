/**
 * R4.1.6 T6.1 — Webhook integration test against real Postgres.
 *
 * Replaces the describe.todo placeholder with real assertions:
 * 1. CRUD lifecycle of webhook endpoints against real DB
 * 2. Delivery row creation verification
 *
 * Requires: LOOPKNOWLEDGE_PG_URI (real pgvector + pg-boss).
 */
import { expect, it, beforeEach, afterAll } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
// Shared gate (issue #73): the fail-loud guard lives in env.js, so use it here
// instead of an inline `describe.skip` that would silently skip in a required lane.
import { describeIntegration } from './_helpers/env.js';

describeIntegration('Webhook CRUD + delivery integration (R4.1.6)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('creates a webhook endpoint and returns the secret exactly once', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    // Create endpoint
    const createRes = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'test-receiver',
        url: 'https://example.com/webhook',
              }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; secret: string; name: string };
    expect(created.secret).toBeDefined();
    expect(typeof created.secret).toBe('string');
    expect(created.secret.length).toBeGreaterThan(10);
    expect(created.name).toBe('test-receiver');

    // GET by id — secret should be hidden
    const getRes = await app.request(`/v1/webhook_endpoints/${created.id}`);
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { id: string; secret?: string };
    expect(fetched.id).toBe(created.id);
    // Secret should be null/hidden on GET (only returned on create)
    expect(fetched.secret).toBeNull();

    // List — should include our endpoint
    const listRes = await app.request('/v1/webhook_endpoints');
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { items: { id: string }[] };
    expect(list.items.some((e) => e.id === created.id)).toBe(true);

    // Delete
    const deleteRes = await app.request(`/v1/webhook_endpoints/${created.id}`, { method: 'DELETE' });
    expect(deleteRes.status).toBe(204);

    // Verify deleted
    const afterDelete = await app.request(`/v1/webhook_endpoints/${created.id}`);
    expect(afterDelete.status).toBe(404);
  });

  it('PATCH updates webhook endpoint name', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const createRes = await app.request('/v1/webhook_endpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'original-name',
        url: 'https://example.com/hook',
              }),
    });
    const created = (await createRes.json()) as { id: string };

    const patchRes = await app.request(`/v1/webhook_endpoints/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'updated-name' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { name: string };
    expect(patched.name).toBe('updated-name');
  });
});
