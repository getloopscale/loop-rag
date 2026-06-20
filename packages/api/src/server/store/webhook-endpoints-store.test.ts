/**
 * R4.1.6 T2.1 — in-memory WebhookEndpointsRepository unit tests.
 *
 * Mirror of `collections-store.test.ts` shape; secret-redaction invariant
 * is the key new assertion vs collections.
 */
import { describe, expect, it } from 'vitest';

import { createInMemoryWebhookEndpointsRepository } from './webhook-endpoints-store.js';

describe('createInMemoryWebhookEndpointsRepository — endpoints (R4.1.6 T2.1)', () => {
  it('create returns id (wh_*) + secret (base64url ≥20 chars)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const result = await repo.create('default', { name: 'n1', url: 'https://r.test', active: true });
    expect(result.id).toMatch(/^wh_/);
    expect(result.secret).toMatch(/^[a-zA-Z0-9_-]{20,}$/);
    expect(result.active).toBe(true);
  });

  it('getById returns redacted (secret: null) — secret invariant', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id } = await repo.create('default', { name: 'n1', url: 'https://r.test' });
    const got = await repo.getById('default', id);
    expect(got).not.toBeNull();
    expect(got!.id).toBe(id);
    expect(got!.secret).toBeNull();
  });

  it('getById returns null for missing id', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    expect(await repo.getById('default', 'wh_does_not_exist')).toBeNull();
  });

  it('getInternalById returns FULL row with secret (delivery-worker path)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id, secret } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const internal = await repo.getInternalById(id);
    expect(internal).not.toBeNull();
    expect(internal!.secret).toBe(secret);
  });

  it('list paginates with stable cursor (id-sorted)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    for (let i = 0; i < 5; i++) {
      await repo.create('default', { name: `n${i}`, url: `https://r${i}.test` });
    }
    const page1 = await repo.list('default', { limit: 2 });
    expect(page1.items.length).toBe(2);
    expect(page1.next_cursor).not.toBeNull();
    const page2 = await repo.list('default', { limit: 2, cursor: page1.next_cursor });
    expect(page2.items.length).toBe(2);
    expect(page2.items[0]!.id > page1.items[1]!.id).toBe(true);
  });

  it('listActive returns INTERNAL rows (with secret) for active=true only', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const a = await repo.create('default', { name: 'active', url: 'https://r.test', active: true });
    await repo.create('default', { name: 'inactive', url: 'https://r.test', active: false });
    const active = await repo.listActive('default');
    expect(active.length).toBe(1);
    expect(active[0]!.id).toBe(a.id);
    expect(active[0]!.secret).toBe(a.secret);
  });

  it('update returns redacted endpoint with changes applied', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id } = await repo.create('default', { name: 'old', url: 'https://r.test' });
    const updated = await repo.update('default', id, { name: 'new', active: false });
    expect(updated).not.toBeNull();
    expect(updated!.name).toBe('new');
    expect(updated!.active).toBe(false);
    expect(updated!.secret).toBeNull();
  });

  it('update returns null for missing id', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    expect(await repo.update('default', 'wh_x', { active: false })).toBeNull();
  });

  it('delete returns true when found, false when not', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    expect(await repo.delete('default', id)).toBe(true);
    expect(await repo.delete('default', id)).toBe(false);
    expect(await repo.getById('default', id)).toBeNull();
  });
});

describe('createInMemoryWebhookEndpointsRepository — deliveries (R4.1.6 T2.1)', () => {
  it('recordDelivery returns id (whd_*)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const { id: dId } = await repo.recordDelivery({
      endpoint_id: epId,
      event_type: 'document.created',
      payload: { event_id: 'evt_1' },
    });
    expect(dId).toMatch(/^whd_/);
  });

  it('listDeliveries filters by endpoint_id; unknown id → empty list (EC-8)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    await repo.recordDelivery({ endpoint_id: epId, event_type: 'document.created', payload: {} });
    const filtered = await repo.listDeliveries('default', { endpoint_id: epId });
    expect(filtered.items.length).toBe(1);
    const unknown = await repo.listDeliveries('default', { endpoint_id: 'wh_unknown' });
    expect(unknown.items).toEqual([]);
    expect(unknown.next_cursor).toBeNull();
  });

  it('markDelivered sets delivered_at + increments attempt_count', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const { id: dId } = await repo.recordDelivery({
      endpoint_id: epId,
      event_type: 'document.created',
      payload: {},
    });
    const ok = await repo.markDelivered(dId, new Date('2026-06-08T00:00:00.000Z'));
    expect(ok).toBe(true);
    const list = await repo.listDeliveries('default', { endpoint_id: epId });
    expect(list.items[0]!.delivered_at).toBe('2026-06-08T00:00:00.000Z');
    expect(list.items[0]!.attempt_count).toBe(1);
  });

  it('markFailed sets failed_at + attempt_count + optional next_retry_at', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const { id: dId } = await repo.recordDelivery({
      endpoint_id: epId,
      event_type: 'document.created',
      payload: {},
    });
    const ok = await repo.markFailed(dId, {
      at: new Date('2026-06-08T00:00:30.000Z'),
      attempt_count: 2,
      next_retry_at: new Date('2026-06-08T00:00:34.000Z'),
    });
    expect(ok).toBe(true);
    const list = await repo.listDeliveries('default', { endpoint_id: epId });
    expect(list.items[0]!.failed_at).toBe('2026-06-08T00:00:30.000Z');
    expect(list.items[0]!.attempt_count).toBe(2);
    expect(list.items[0]!.next_retry_at).toBe('2026-06-08T00:00:34.000Z');
  });

  it('delete endpoint cascades — its deliveries are dropped (mirror FK ON DELETE CASCADE)', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const { id: dId } = await repo.recordDelivery({
      endpoint_id: epId,
      event_type: 'document.created',
      payload: {},
    });
    await repo.delete('default', epId);
    const list = await repo.listDeliveries('default', { endpoint_id: epId });
    expect(list.items).toEqual([]);
    expect(await repo.markDelivered(dId, new Date())).toBe(false);
  });

  // r6-api-webhook-outbox T2.1 — in-memory claim/stamp (orphan-predicate business logic).
  it('claim_returns_only_orphaned_rows — delivered/failed/enqueued rows are excluded', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const mk = async () =>
      (await repo.recordDelivery({ endpoint_id: epId, event_type: 'document.created', payload: {} })).id;
    const delivered = await mk();
    const failed = await mk();
    const enqueued = await mk();
    const orphan = await mk();
    await repo.markDelivered(delivered, new Date());
    await repo.markFailed(failed, { at: new Date(), attempt_count: 1 });
    await repo.stampEnqueued(enqueued, new Date());

    const future = new Date(Date.now() + 60_000);
    const claimed = await repo.claimOrphanedDeliveries({ limit: 10, olderThan: future });
    const ids = claimed.map((c) => c.id);
    expect(ids).toEqual([orphan]); // only the pending, never-enqueued row
  });

  it('stamp_enqueued_sets_timestamp — a stamped row is no longer claimable', async () => {
    const repo = createInMemoryWebhookEndpointsRepository();
    const { id: epId } = await repo.create('default', { name: 'n', url: 'https://r.test' });
    const { id } = await repo.recordDelivery({ endpoint_id: epId, event_type: 'document.created', payload: {} });
    const future = new Date(Date.now() + 60_000);

    expect((await repo.claimOrphanedDeliveries({ limit: 10, olderThan: future })).map((c) => c.id)).toEqual([id]);
    await repo.stampEnqueued(id, new Date());
    expect(await repo.claimOrphanedDeliveries({ limit: 10, olderThan: future })).toEqual([]); // stamped → excluded
  });
});
