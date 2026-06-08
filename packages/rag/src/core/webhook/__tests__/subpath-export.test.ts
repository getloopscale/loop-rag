/**
 * R4.1.6 T0.1 — regression-pin test for the `@usetheo/rag/contract/webhook`
 * subpath export.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (SHA 9724c040...)
 *
 * Why this test exists: T0.1 reduces to a regression pin because the inventory
 * step verified `./contract/webhook` is already registered in
 * packages/rag/package.json (subpath exports map points to
 * src/core/webhook/index.ts). Without this test, a future refactor that
 * removes the subpath registration would silently break `handlers/webhooks.ts`
 * (T4.1) at api build time without any rag-side failure to warn first.
 *
 * The test uses the SELF-IMPORT pattern (same as
 * tests/integration/pipeline/e2e.test.ts and the rc.14 answers subpath test)
 * so the contract is exercised end-to-end through package.json exports — NOT
 * via the relative './endpoint.js' path which would bypass the subpath
 * registration.
 */
import { describe, expect, it } from 'vitest';

import {
  CreateWebhookEndpointParamsSchema,
  EventTypeSchema,
  UpdateWebhookEndpointParamsSchema,
  WebhookEndpointSchema,
  WebhookPayloadSchema,
  WebhookUrlSchema,
  type WebhookEndpoint,
  type WebhookPayload,
} from '@usetheo/rag/contract/webhook';

describe('@usetheo/rag/contract/webhook subpath (R4.1.6 T0.1)', () => {
  it('exports WebhookEndpointSchema as a Zod schema', () => {
    expect(WebhookEndpointSchema).toBeDefined();
    expect(typeof WebhookEndpointSchema.parse).toBe('function');
  });

  it('exports CreateWebhookEndpointParamsSchema as a strict Zod schema', () => {
    expect(CreateWebhookEndpointParamsSchema).toBeDefined();
    expect(typeof CreateWebhookEndpointParamsSchema.parse).toBe('function');
    // strict() rejects unknown keys — the secret MUST NOT be settable from
    // the public Create body (server generates it).
    const withUnknownKey = CreateWebhookEndpointParamsSchema.safeParse({
      name: 'n',
      url: 'https://r.test',
      active: true,
      secret: 'should-be-rejected',
    });
    expect(withUnknownKey.success).toBe(false);
  });

  it('exports UpdateWebhookEndpointParamsSchema as a Zod schema', () => {
    expect(UpdateWebhookEndpointParamsSchema).toBeDefined();
    expect(typeof UpdateWebhookEndpointParamsSchema.parse).toBe('function');
  });

  it('exports WebhookUrlSchema rejecting non-http(s) URLs', () => {
    expect(WebhookUrlSchema.safeParse('https://x.test').success).toBe(true);
    expect(WebhookUrlSchema.safeParse('http://x.test').success).toBe(true);
    expect(WebhookUrlSchema.safeParse('ftp://x.test').success).toBe(false);
    expect(WebhookUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
  });

  it('exports EventTypeSchema with all 8 first-class events + reserved', () => {
    expect(EventTypeSchema.safeParse('document.created').success).toBe(true);
    expect(EventTypeSchema.safeParse('document.status_changed').success).toBe(true);
    expect(EventTypeSchema.safeParse('document.deleted').success).toBe(true);
    expect(EventTypeSchema.safeParse('collection.created').success).toBe(true);
    expect(EventTypeSchema.safeParse('collection.updated').success).toBe(true);
    expect(EventTypeSchema.safeParse('collection.deleted').success).toBe(true);
    expect(EventTypeSchema.safeParse('collection.limit_exceeded').success).toBe(true);
    expect(EventTypeSchema.safeParse('reserved').success).toBe(true);
    expect(EventTypeSchema.safeParse('not.a.real.event').success).toBe(false);
  });

  it('exports WebhookPayloadSchema as a discriminated union over event_type', () => {
    expect(WebhookPayloadSchema).toBeDefined();
    expect(typeof WebhookPayloadSchema.parse).toBe('function');
    const valid = WebhookPayloadSchema.safeParse({
      event_id: 'evt_abc123',
      event_type: 'document.created',
      data: {
        document_id: 'doc_x',
        collection: 'c1',
        occurred_at: '2026-06-08T00:00:00.000Z',
      },
    });
    expect(valid.success).toBe(true);
  });

  it('exported type aliases are usable as TypeScript types (compile-time check)', () => {
    // Proves type exports resolve via the subpath at TS typecheck time.
    // Body uses type annotations in a no-op shape — schema-shape validation
    // owned by webhook.test.ts (R0.1 contract tests).
    const _payloadMarker: WebhookPayload | undefined = undefined;
    const _endpointMarker: WebhookEndpoint | undefined = undefined;
    expect(_payloadMarker).toBeUndefined();
    expect(_endpointMarker).toBeUndefined();
  });
});
