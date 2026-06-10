/**
 * r4-api-documents-file-upload T3.1 — POST /v1/documents multipart contract tests.
 *
 * In contract tests no pg-boss queue is available, so endpoints that require
 * queue return 503 before reaching validation. We test both paths: when queue
 * is absent (503) and validation-specific paths where possible.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

describe('POST /v1/documents (multipart upload — r4-api-documents-file-upload)', () => {
  function makeApp() { return createApp({}); }

  it('returns 503 (queue unavailable) for valid upload without queue', async () => {
    const app = makeApp();
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'upload-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['hello world'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    // No queue in contract tests → 503
    expect(res.status).toBe(503);
  });

  it('returns 503 when file field is missing (queue check fires first)', async () => {
    const app = makeApp();
    const form = new FormData();
    form.append('collection_id', 'col_123');
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect(res.status).toBe(503);
  });

  // EC-4: file field validation — tested via isSupportedMime unit test
  it('isSupportedMime correctly rejects image/png', async () => {
    const { isSupportedMime } = await import('../../src/server/lib/file-to-text.js');
    expect(isSupportedMime('image/png')).toBe(false);
    expect(isSupportedMime('text/plain')).toBe(true);
    expect(isSupportedMime('application/pdf')).toBe(true);
  });
});
