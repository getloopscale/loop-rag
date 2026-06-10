/**
 * r4-api-documents-file-upload T3.1 — PUT /v1/documents/:id/raw + /url contract tests.
 *
 * Queue check fires BEFORE doc lookup, so without queue all PUTs return 503.
 * We test the 503 path + the validation unit-level coverage.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

describe('PUT /v1/documents/:id/raw (r4-api-documents-file-upload)', () => {
  function makeApp() { return createApp({}); }

  it('returns 503 when queue is unavailable', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_123/raw', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'new content' }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('queue_unavailable');
  });

  it('returns 503 even for empty content (queue check first)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_123/raw', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '' }),
    });
    expect(res.status).toBe(503);
  });
});

describe('PUT /v1/documents/:id/url (r4-api-documents-file-upload)', () => {
  function makeApp() { return createApp({}); }

  it('returns 503 when queue is unavailable', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_123/url', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/file.txt' }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('queue_unavailable');
  });

  it('returns 503 even for missing url (queue check first)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_123/url', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(503);
  });
});
