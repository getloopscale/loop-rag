/**
 * #321 — the API had no request body limit, so one request could hand a handler an
 * arbitrarily large body. The limit is checked before auth and before any handler.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { MAX_REQUEST_BODY_BYTES } from '../../src/server/middleware/request-body-limit.js';

function post(app: ReturnType<typeof createApp>, body: string): Promise<Response> {
  return Promise.resolve(app.request('/v1/collections', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
}

describe('request body limit', () => {
  it('answers 413 with a typed error when the body is over the limit', async () => {
    const app = createApp({ maxRequestBodyBytes: 1_024 });
    const res = await post(app, JSON.stringify({ name: 'x'.repeat(2_048) }));
    expect(res.status).toBe(413);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'request_body_too_large' });
  });

  it('answers 413 from a declared Content-Length without reading the body', async () => {
    const app = createApp({ maxRequestBodyBytes: 1_024 });
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '2048' },
      body: JSON.stringify({ name: 'small' }),
    });
    expect(res.status).toBe(413);
  });

  it('lets a body under the limit reach the handler', async () => {
    const app = createApp({ maxRequestBodyBytes: 1_024 });
    const res = await post(app, JSON.stringify({ name: 'small' }));
    expect(res.status).toBe(201);
  });

  it('applies a limit by default, above the 10 MiB document content cap', async () => {
    expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(10_485_760);
    const res = await post(createApp(), 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1));
    expect(res.status).toBe(413);
  });
});
