/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
/**
 * R4.1.6 T2.2 — Postgres-backed WebhookEndpointsRepository smoke tests.
 *
 * UNIT-LEVEL only (no real pg). Full integration tests against real pgvector
 * land in T6.1 (the Goal SMART gate) — that test exercises create + listActive
 * + recordDelivery + markDelivered end-to-end against LOOPKNOWLEDGE_PG_URI.
 *
 * Here we verify the FACTORY shape + the type contract — the in-memory
 * sibling's behavioral test suite (T2.1) covers the interface semantics.
 * The pg impl is a structural mirror — its behavior is the SAME because the
 * interface is the SAME (LSP).
 */
import { describe, expect, it } from 'vitest';

import { createPostgresWebhookEndpointsRepository } from './webhook-endpoints-store-pg.js';

describe('createPostgresWebhookEndpointsRepository — factory shape (R4.1.6 T2.2)', () => {
  it('returns an object with every WebhookEndpointsRepository method', () => {
    // Cast to Pool — no methods are invoked, factory just stores the ref.
     
    const fakePool = {} as any;
    const repo = createPostgresWebhookEndpointsRepository(fakePool);
    expect(typeof repo.create).toBe('function');
    expect(typeof repo.getById).toBe('function');
    expect(typeof repo.getInternalById).toBe('function');
    expect(typeof repo.list).toBe('function');
    expect(typeof repo.listActive).toBe('function');
    expect(typeof repo.update).toBe('function');
    expect(typeof repo.delete).toBe('function');
    expect(typeof repo.recordDelivery).toBe('function');
    expect(typeof repo.listDeliveries).toBe('function');
    expect(typeof repo.markDelivered).toBe('function');
    expect(typeof repo.markFailed).toBe('function');
  });
});
