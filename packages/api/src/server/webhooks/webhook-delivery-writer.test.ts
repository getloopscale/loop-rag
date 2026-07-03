/**
 * R4.1.6 T3.2 — concrete WebhookDeliveryWriter tests.
 *
 * Verifies: (a) recordStatusTransition calls enqueueWebhookDelivery
 * for active endpoints, (b) enqueue failure does NOT propagate (best-effort
 * per ADR D3), (c) no-transition (from === to) is no-op.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createWebhookDeliveryWriter,
  statusTransitionToEventTypes,
} from './webhook-delivery-writer.js';

function makeStubDeps() {
  return {
    queue: { send: vi.fn().mockResolvedValue('job-1') },
    repo: {
      listActive: vi.fn().mockResolvedValue([
        {
          id: 'wh_a', name: 'a', url: 'https://r.test',
          collection_pattern: null, active: true, secret: 's',
          created_at: '2026', updated_at: '2026',
        },
      ]),
      recordDelivery: vi.fn().mockResolvedValue({ id: 'whd_a' }),
      stampEnqueued: vi.fn().mockResolvedValue(undefined),
    },
    logger: { warn: vi.fn() },
    payloadIdGen: () => 'evt_test_1',
  };
}

describe('createWebhookDeliveryWriter (R4.1.6 T3.2 / ADR D7)', () => {
  it('enqueues on status transition (pending → processing)', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    await writer.recordStatusTransition({
      doc_id: 'doc_1', workspace_id: 'default', from: 'pending', to: 'processing', at: new Date('2026-06-08'),
    });
    expect(deps.queue.send).toHaveBeenCalledTimes(1);
    expect(deps.repo.recordDelivery).toHaveBeenCalledTimes(1);
  });

  it('enqueue failure does NOT propagate (best-effort per ADR D3)', async () => {
    const deps = makeStubDeps();
    deps.queue.send.mockRejectedValueOnce(new Error('queue down'));
    const writer = createWebhookDeliveryWriter(deps);
    // MUST NOT throw:
    await expect(
      writer.recordStatusTransition({
        doc_id: 'doc_1', workspace_id: 'default', from: 'pending', to: 'processing', at: new Date(),
      }),
    ).resolves.toBeUndefined();
    expect(deps.logger.warn).toHaveBeenCalled();
  });

  it('no-op when from === to (no real transition)', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    await writer.recordStatusTransition({
      doc_id: 'doc_1', workspace_id: 'default', from: 'processing', to: 'processing', at: new Date(),
    });
    expect(deps.queue.send).not.toHaveBeenCalled();
  });

  it('no-op when from is empty (guard)', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    await writer.recordStatusTransition({
      doc_id: 'doc_1', workspace_id: 'default', from: '', to: 'processing', at: new Date(),
    });
    expect(deps.queue.send).not.toHaveBeenCalled();
  });

  it('LSP preserved: interface method signature unchanged', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    // The interface expects this exact shape — compile-time check:
    const fn: (args: { doc_id: string; workspace_id: string; from: string; to: string; at: Date }) => Promise<void> =
      writer.recordStatusTransition.bind(writer);
    expect(typeof fn).toBe('function');
  });
});

describe('M11 granular lifecycle events (ADR D3)', () => {
  it('processing → ready maps to status_changed AND document.ready', () => {
    expect(statusTransitionToEventTypes('processing', 'ready')).toEqual([
      'document.status_changed',
      'document.ready',
    ]);
  });

  it('processing → failed maps to status_changed AND document.failed', () => {
    expect(statusTransitionToEventTypes('processing', 'failed')).toEqual([
      'document.status_changed',
      'document.failed',
    ]);
  });

  it('pending → processing maps to status_changed ONLY (no granular event)', () => {
    expect(statusTransitionToEventTypes('pending', 'processing')).toEqual([
      'document.status_changed',
    ]);
  });

  it('non-transition (from === to) maps to nothing', () => {
    expect(statusTransitionToEventTypes('ready', 'ready')).toEqual([]);
  });

  it('a → ready transition enqueues TWO deliveries (status_changed + document.ready)', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    await writer.recordStatusTransition({
      doc_id: 'doc_1', workspace_id: 'default', from: 'processing', to: 'ready', at: new Date('2026-06-08'),
    });
    // one endpoint × two event types = two deliveries
    expect(deps.repo.recordDelivery).toHaveBeenCalledTimes(2);
    const eventTypes = deps.repo.recordDelivery.mock.calls.map(
      (call) => (call[0] as { payload: { event_type: string } }).payload.event_type,
    );
    expect(eventTypes).toContain('document.status_changed');
    expect(eventTypes).toContain('document.ready');
  });

  it('a → failed transition enqueues status_changed + document.failed', async () => {
    const deps = makeStubDeps();
    const writer = createWebhookDeliveryWriter(deps);
    await writer.recordStatusTransition({
      doc_id: 'doc_1', workspace_id: 'default', from: 'processing', to: 'failed', at: new Date('2026-06-08'),
    });
    expect(deps.repo.recordDelivery).toHaveBeenCalledTimes(2);
    const eventTypes = deps.repo.recordDelivery.mock.calls.map(
      (call) => (call[0] as { payload: { event_type: string } }).payload.event_type,
    );
    expect(eventTypes).toContain('document.status_changed');
    expect(eventTypes).toContain('document.failed');
  });
});
