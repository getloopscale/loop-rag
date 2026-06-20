/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
/**
 * R4.1.6 T1.4 — webhook-enqueuer unit tests.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (ADR D3)
 *
 * - Fans out to all active endpoints (best-effort per ADR D3)
 * - Payload validates via lib's WebhookPayloadSchema BEFORE the loop
 * - EC-6 absorbed: occurred_at MUST be ISO string (Zod rejects Date object)
 * - Per-endpoint failure does NOT halt the fan-out
 */
import { describe, expect, it, vi } from 'vitest';

import { enqueueWebhookDelivery } from './webhook-enqueuer.js';

function makeStubRepo(opts: {
  endpoints?: { id: string; secret: string; active: boolean }[];
  recordError?: Error;
} = {}) {
  const endpoints = (opts.endpoints ?? []).map((e, i) => ({
    id: e.id,
    name: `n${i}`,
    url: `https://r${i}.test`,
    collection_pattern: null,
    active: e.active,
    secret: e.secret,
    created_at: '2026-06-08T00:00:00.000Z',
    updated_at: '2026-06-08T00:00:00.000Z',
  }));
  return {
    listActive: vi.fn().mockResolvedValue(endpoints.filter((e) => e.active)),
    recordDelivery: vi.fn().mockImplementation((input) => {
      if (opts.recordError) return Promise.reject(opts.recordError);
      return Promise.resolve({ id: `whd_${input.endpoint_id}` });
    }),
    // r6-api-webhook-outbox: stamp enqueued_at after a successful send.
    stampEnqueued: vi.fn().mockResolvedValue(undefined),
  };
}

function makeStubQueue(opts: { sendError?: Error } = {}) {
  return {
    send: vi.fn().mockImplementation((name: string, _data: unknown, _options: unknown) => {
      if (opts.sendError) return Promise.reject(opts.sendError);
      return Promise.resolve(`job-${name}`);
    }),
  };
}

const SAMPLE_DATA = {
  document_id: 'doc_abc123',
  collection: 'c1',
  occurred_at: '2026-06-08T00:00:00.000Z',
};

describe('enqueueWebhookDelivery (R4.1.6 T1.4 / ADR D3)', () => {
  it('iterates all active endpoints and enqueues one job per endpoint', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({
      endpoints: [
        { id: 'wh_a', secret: 'sa', active: true },
        { id: 'wh_b', secret: 'sb', active: true },
      ],
    });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_test_1',
    });
    expect(repo.listActive).toHaveBeenCalledTimes(1);
    expect(queue.send).toHaveBeenCalledTimes(2);
    expect(repo.recordDelivery).toHaveBeenCalledTimes(2);
  });

  it('no-op when no active endpoints', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [] });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_1',
    });
    expect(queue.send).not.toHaveBeenCalled();
    expect(repo.recordDelivery).not.toHaveBeenCalled();
  });

  it('passes WEBHOOK_DELIVERY_SEND_OPTIONS to boss.send (retryLimit 5 etc.)', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_1',
    });
    const [name, data, options] = queue.send.mock.calls[0]!;
    expect(name).toBe('webhook_delivery');
    expect(data).toMatchObject({
      delivery_id: 'whd_wh_a', // F-arch-1 fix: delivery_id now in job data
      endpoint_id: 'wh_a',
      payload: {
        event_id: 'evt_1',
        event_type: 'document.created',
        data: SAMPLE_DATA,
      },
    });
    expect(options).toMatchObject({
      retryLimit: 5,
      retryDelay: 2,
      retryBackoff: true,
      expireInSeconds: 60,
      deadLetter: 'webhook_delivery_dlq',
    });
  });

  it('best-effort: per-endpoint queue.send failure does NOT halt fan-out', async () => {
    const queue = {
      send: vi
        .fn()
        .mockRejectedValueOnce(new Error('queue down for first'))
        .mockResolvedValueOnce('job-2'),
    };
    const repo = makeStubRepo({
      endpoints: [
        { id: 'wh_a', secret: 'sa', active: true },
        { id: 'wh_b', secret: 'sb', active: true },
      ],
    });
    await expect(
      enqueueWebhookDelivery({
        queue,
        repo,
      workspaceId: 'default',
        eventType: 'document.created',
        data: SAMPLE_DATA,
        payloadIdGen: () => 'evt_1',
      }),
    ).resolves.toBeUndefined();
    expect(queue.send).toHaveBeenCalledTimes(2);
  });

  it('best-effort: repo.recordDelivery failure does NOT halt fan-out', async () => {
    const queue = makeStubQueue();
    const repo = {
      listActive: vi.fn().mockResolvedValue([
        { id: 'wh_a', name: 'a', url: 'https://r.test', collection_pattern: null, active: true, secret: 's', created_at: '2026', updated_at: '2026' },
        { id: 'wh_b', name: 'b', url: 'https://r.test', collection_pattern: null, active: true, secret: 's', created_at: '2026', updated_at: '2026' },
      ]),
      recordDelivery: vi
        .fn()
        .mockRejectedValueOnce(new Error('db hiccup'))
        .mockResolvedValueOnce({ id: 'whd_b' }),
      stampEnqueued: vi.fn().mockResolvedValue(undefined),
    };
    await expect(
      enqueueWebhookDelivery({
        queue,
        repo,
      workspaceId: 'default',
        eventType: 'document.created',
        data: SAMPLE_DATA,
        payloadIdGen: () => 'evt_1',
      }),
    ).resolves.toBeUndefined();
    expect(repo.recordDelivery).toHaveBeenCalledTimes(2);
  });

  it('payload validates via WebhookPayloadSchema BEFORE the loop — invalid schema throws', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    // Missing required `document_id` for document.created
    await expect(
      enqueueWebhookDelivery({
        queue,
        repo,
      workspaceId: 'default',
        eventType: 'document.created',
        // Intentional: missing document_id — Zod parse upfront catches it.
        data: { collection: 'c1', occurred_at: '2026-06-08T00:00:00.000Z' },
        payloadIdGen: () => 'evt_1',
      }),
    ).rejects.toThrow();
    expect(queue.send).not.toHaveBeenCalled();
    expect(repo.listActive).not.toHaveBeenCalled();
  });

  it('EC-6 absorbed: occurred_at MUST be ISO string, not Date object', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    await expect(
      enqueueWebhookDelivery({
        queue,
        repo,
      workspaceId: 'default',
        eventType: 'document.created',
        // Intentional: Date object instead of ISO string — Zod rejects upfront.
        data: { document_id: 'doc_1', collection: 'c1', occurred_at: new Date() },
        payloadIdGen: () => 'evt_1',
      }),
    ).rejects.toThrow();
  });

  // r6-api-webhook-outbox T3.1 — stamp + singletonKey.
  it('enqueuer_stamps_enqueued_on_success — stampEnqueued called with delivery id after send', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_1',
      now: () => new Date('2026-06-19T00:00:00.000Z'),
    });
    expect(repo.stampEnqueued).toHaveBeenCalledWith('whd_wh_a', new Date('2026-06-19T00:00:00.000Z'));
  });

  it('enqueuer_does_not_stamp_on_send_failure — send throws → row stays orphan (stampEnqueued not called)', async () => {
    const queue = makeStubQueue({ sendError: new Error('boss down') });
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_1',
    });
    expect(repo.recordDelivery).toHaveBeenCalledTimes(1); // row written
    expect(repo.stampEnqueued).not.toHaveBeenCalled(); // but NOT stamped → reconciler recovers
  });

  it('enqueuer_sends_with_singletonkey — send options carry singletonKey=delivery_id', async () => {
    const queue = makeStubQueue();
    const repo = makeStubRepo({ endpoints: [{ id: 'wh_a', secret: 's', active: true }] });
    await enqueueWebhookDelivery({
      queue,
      repo,
      workspaceId: 'default',
      eventType: 'document.created',
      data: SAMPLE_DATA,
      payloadIdGen: () => 'evt_1',
    });
    expect(queue.send).toHaveBeenCalledTimes(1);
    expect(queue.send.mock.calls[0]?.[2]).toMatchObject({ singletonKey: 'whd_wh_a' });
  });
});
