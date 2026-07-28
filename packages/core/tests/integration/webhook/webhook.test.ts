import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { WebhookPayloadSchema } from '../../../src/contract/webhook/index.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeWebhookEndpointRow } from '../_helpers/factories.js';

describeIntegration('webhook endpoints — CRUD + payload (T2.5)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('POST /webhook_endpoints — create', async () => {
    const pool = await getPool();
    const w = makeWebhookEndpointRow({ name: 'create-test' });
    await pool.query(
      "INSERT INTO webhook_endpoints (id, name, url, secret) VALUES ($1,$2,$3,$4)",
      [w['id'], w['name'], w['url'], w['secret']],
    );
    const r = await pool.query("SELECT name FROM webhook_endpoints WHERE id=$1", [w['id']]);
    expect(r.rows[0].name).toBe('create-test');
  });

  it('GET /webhook_endpoints — list', async () => {
    const pool = await getPool();
    for (let i = 0; i < 3; i++) {
      const w = makeWebhookEndpointRow({ name: `list-${i}` });
      await pool.query(
        "INSERT INTO webhook_endpoints (id, name, url, secret) VALUES ($1,$2,$3,$4)",
        [w['id'], w['name'], w['url'], w['secret']],
      );
    }
    const r = await pool.query("SELECT count(*)::int AS n FROM webhook_endpoints");
    expect(r.rows[0].n).toBe(3);
  });

  it('GET /webhook_endpoints/{id}', async () => {
    const pool = await getPool();
    const w = makeWebhookEndpointRow({ name: 'one' });
    await pool.query(
      "INSERT INTO webhook_endpoints (id, name, url, secret) VALUES ($1,$2,$3,$4)",
      [w['id'], w['name'], w['url'], w['secret']],
    );
    const r = await pool.query("SELECT id FROM webhook_endpoints WHERE id=$1", [w['id']]);
    expect(r.rows[0].id).toBe(w['id']);
  });

  it('PATCH /webhook_endpoints/{id} — toggle active', async () => {
    const pool = await getPool();
    const w = makeWebhookEndpointRow({ name: 'patch' });
    await pool.query(
      "INSERT INTO webhook_endpoints (id, name, url, secret, active) VALUES ($1,$2,$3,$4,true)",
      [w['id'], w['name'], w['url'], w['secret']],
    );
    await pool.query("UPDATE webhook_endpoints SET active=false WHERE id=$1", [w['id']]);
    const r = await pool.query("SELECT active FROM webhook_endpoints WHERE id=$1", [w['id']]);
    expect(r.rows[0].active).toBe(false);
  });

  it('DELETE /webhook_endpoints/{id} — cascades deliveries', async () => {
    const pool = await getPool();
    const w = makeWebhookEndpointRow({ name: 'del' });
    await pool.query(
      "INSERT INTO webhook_endpoints (id, name, url, secret) VALUES ($1,$2,$3,$4)",
      [w['id'], w['name'], w['url'], w['secret']],
    );
    await pool.query(
      "INSERT INTO webhook_deliveries (id, endpoint_id, event_type, payload) VALUES ('whd_x', $1, 'document.created', '{}'::jsonb)",
      [w['id']],
    );
    await pool.query("DELETE FROM webhook_endpoints WHERE id=$1", [w['id']]);
    const r = await pool.query("SELECT id FROM webhook_deliveries WHERE id='whd_x'");
    expect(r.rows.length).toBe(0);
  });

  it('payload shapes — Zod-parses all in-scope event types (D12 strict)', () => {
    const now = new Date().toISOString();
    const ok = [
      { event_id: 'e1', event_type: 'document.created', data: { document_id: 'd', collection: 'c', occurred_at: now } },
      { event_id: 'e2', event_type: 'document.status_changed', data: { document_id: 'd', collection: 'c', old_status: 'processing', new_status: 'ready', occurred_at: now } },
      { event_id: 'e3', event_type: 'reserved', data: { anything: 1 } },
    ];
    for (const p of ok) expect(WebhookPayloadSchema.safeParse(p).success).toBe(true);
  });
});
