import { describe, expect, it } from 'vitest';
import { makeId } from '../../_shared/id.js';
import {
  CreateWebhookEndpointParamsSchema,
  WebhookUrlSchema,
} from '../endpoint.js';
import { WebhookPayloadSchema } from '../payload.js';

describe('WebhookUrlSchema (EC-20)', () => {
  it.each([['https://example.com/hook'], ['http://localhost:3000/x']])(
    'accepts %s',
    (u) => {
      expect(WebhookUrlSchema.safeParse(u).success).toBe(true);
    },
  );
  it.each([['javascript:alert(1)'], ['file:///etc/passwd'], ['ftp://x.y/z']])(
    'rejects non-http(s) scheme %s',
    (u) => {
      expect(WebhookUrlSchema.safeParse(u).success).toBe(false);
    },
  );
  it('rejects > 2083 chars', () => {
    expect(WebhookUrlSchema.safeParse('https://x.y/' + 'a'.repeat(2100)).success).toBe(false);
  });
});

describe('CreateWebhookEndpointParamsSchema', () => {
  it('requires url and name', () => {
    expect(
      CreateWebhookEndpointParamsSchema.safeParse({ url: 'https://x.y/hook' }).success,
    ).toBe(false);
    expect(
      CreateWebhookEndpointParamsSchema.safeParse({
        name: 'prod-hook',
        url: 'https://x.y/hook',
      }).success,
    ).toBe(true);
  });
  it('defaults active=true', () => {
    const parsed = CreateWebhookEndpointParamsSchema.parse({
      name: 'p',
      url: 'https://x.y/hook',
    });
    expect(parsed.active).toBe(true);
  });
});

describe('WebhookPayloadSchema (D12 strict mode)', () => {
  const occurred_at = new Date().toISOString();

  it('parses document.status_changed payload', () => {
    const p = {
      event_id: 'evt_x',
      event_type: 'document.status_changed',
      data: {
        document_id: makeId('doc'),
        collection: 'docs',
        old_status: 'processing',
        new_status: 'ready',
        occurred_at,
      },
    };
    expect(WebhookPayloadSchema.safeParse(p).success).toBe(true);
  });

  it('REJECTS extra current_step in document.status_changed.data (EC-6 MUST FIX)', () => {
    const p = {
      event_id: 'evt_x',
      event_type: 'document.status_changed',
      data: {
        document_id: makeId('doc'),
        collection: 'docs',
        old_status: 'processing',
        new_status: 'ready',
        occurred_at,
        current_step: 'indexing', // LEAK
      },
    };
    expect(WebhookPayloadSchema.safeParse(p).success).toBe(false);
  });

  it('rejects unknown event_type literal', () => {
    expect(
      WebhookPayloadSchema.safeParse({
        event_id: 'evt_x',
        event_type: 'garbage',
        data: {},
      }).success,
    ).toBe(false);
  });

  it('accepts reserved event_type with opaque data (EC-21)', () => {
    expect(
      WebhookPayloadSchema.safeParse({
        event_id: 'evt_x',
        event_type: 'reserved',
        data: { whatever: 1 },
      }).success,
    ).toBe(true);
  });

  it('parses collection.limit_exceeded payload', () => {
    const p = {
      event_id: 'evt_x',
      event_type: 'collection.limit_exceeded',
      data: {
        collection: 'docs',
        limit: 'pages_hosted',
        limit_value: 1000,
        current_value: 1001,
        occurred_at,
      },
    };
    expect(WebhookPayloadSchema.safeParse(p).success).toBe(true);
  });
});
