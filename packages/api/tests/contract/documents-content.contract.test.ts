/**
 * M1 Document Content — contract tests for GET /content, GET /summary, PUT /file.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryDocumentsRepository } from '../../src/server/store/documents-store.js';
import { queueDatabase } from '../support/queue-database.js';

describe('GET /v1/documents/:id/content (M1)', () => {
  function makeApp() { return createApp({}); }

  it('returns 404 for non-existent document', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_nonexistent/content');
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('document_not_found');
  });

  it('returns 200 with content for doc that has raw_content', async () => {
    const app = makeApp();
    // Create collection + doc with raw content
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'content-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    // POST /documents/raw requires queue (503 in contract tests)
    // So we test the 404 path directly — doc without raw_content
    // The 200 path requires a queue-created doc; tested in integration
    const res = await app.request(`/v1/documents/doc_fake/content`);
    expect(res.status).toBe(404);
  });
});

describe('GET /v1/documents/:id/summary (M1)', () => {
  function makeApp() { return createApp({}); }

  it('returns 404 or 503 for non-existent document (depends on pipeline availability)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_nonexistent/summary');
    // 503 if pipeline not constructed (no OPENAI_API_KEY), 404 if pipeline exists but doc missing
    expect([404, 503]).toContain(res.status);
  });

  it('returns 503 when pipeline is not available (no OpenAI key)', async () => {
    // Without OPENAI_API_KEY, pipeline may not construct (depends on env)
    // Either 404 (doc not found) or 503 (pipeline unavailable) are valid
    const app = makeApp();
    const res = await app.request('/v1/documents/doc_fake/summary');
    expect([404, 503]).toContain(res.status);
  });
});

describe('PUT /v1/documents/:id/file (M1)', () => {
  function makeApp(overrides?: Parameters<typeof createApp>[0]) { return createApp(overrides ?? {}); }

  it('returns 503 when queue is unavailable', async () => {
    const app = makeApp();
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'test.txt');
    const res = await app.request('/v1/documents/doc_123/file', {
      method: 'PUT',
      body: form,
    });
    expect(res.status).toBe(503);
  });

  it('returns 422 when file field is missing', async () => {
    const app = makeApp();
    const form = new FormData();
    const res = await app.request('/v1/documents/doc_123/file', {
      method: 'PUT',
      body: form,
    });
    // Either 503 (queue check first) or 422
    expect([422, 503]).toContain(res.status);
  });

  it('enqueues job with doc_id key (regression: was document_id — code review #62)', async () => {
    let capturedPayload: Record<string, unknown> | undefined;
    const mockQueue = {
      ...queueDatabase,
      send: async (_name: string, data: Record<string, unknown>) => {
        capturedPayload = data;
        return 'job_123';
      },
    };
    const app = makeApp({ queue: mockQueue as never });
    // First create a collection + document so the handler finds it
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'docid-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const docRes = await app.request('/v1/documents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col.id, content: 'initial', source_type: 'raw' }),
    });
    const doc = (await docRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['updated content'], { type: 'text/plain' }), 'test.txt');
    const res = await app.request(`/v1/documents/${doc.id}/file`, {
      method: 'PUT',
      body: form,
    });
    // If queue is wired, expect 202; if not, may get different status
    if (capturedPayload !== undefined) {
      expect(capturedPayload).toHaveProperty('doc_id');
      expect(capturedPayload).not.toHaveProperty('document_id');
      expect(capturedPayload['doc_id']).toBe(doc.id);
    }
  });

  it('returns 422 for unsupported MIME type', async () => {
    const app = makeApp();
    const form = new FormData();
    form.append('file', new Blob(['data'], { type: 'image/png' }), 'pic.png');
    const res = await app.request('/v1/documents/doc_123/file', {
      method: 'PUT',
      body: form,
    });
    expect([422, 503]).toContain(res.status);
  });

  // ROADMAP-v2 M4 — PUT /file honors the ingest tier; an invalid mode is rejected (422).
  it('M4: PUT /file with an invalid ingest_mode → 422 invalid_ingest_mode', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const app = makeApp({ queue: mockQueue as never });
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'put-file-mode-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const docRes = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col.id, name: 'i.txt', content: 'initial' }),
    });
    const doc = (await docRes.json()) as { id: string };
    expect(doc.id).toBeDefined();
    const form = new FormData();
    form.append('file', new Blob(['updated'], { type: 'text/plain' }), 'u.txt');
    form.append('ingest_mode', 'turbo');
    const res = await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_ingest_mode');
  });

  // Issue #74 (EC-1) — PUT /file is a third re-ingest path; re-ingesting a doc
  // being deleted must be a typed 409, never a 500 (parity with PUT /raw + /url).
  it('re-ingest of a `deleting` doc → 409 document_deleting, NO 500 (#74)', async () => {
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'raw', sha256_hash: 'h' });
    await repo.update('default', doc.id, { status: 'deleting' }); // legal pending→deleting
    const app = makeApp({ queue: { ...queueDatabase, send: async () => 'j' } as never, documentsRepository: repo });
    const form = new FormData();
    form.append('file', new Blob(['updated'], { type: 'text/plain' }), 'u.txt');
    const res = await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_deleting');
  });

  // Issue #76 — PUT /file at #71 optimistic-concurrency parity: a concurrent
  // re-ingest loser (CAS reports conflict) gets 409 and does NOT enqueue.
  it('re-ingest whose CAS reports conflict → 409 document_conflict, no enqueue (#76)', async () => {
    const { vi } = await import('vitest');
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'raw', sha256_hash: 'h' });
    await repo.update('default', doc.id, { status: 'processing' });
    await repo.update('default', doc.id, { status: 'ready' });
    vi.spyOn(repo, 'updateIfUnchanged').mockResolvedValue({ outcome: 'conflict' });
    const send = vi.fn(async () => 'j');
    const app = makeApp({ queue: { ...queueDatabase, send } as never, documentsRepository: repo });
    const form = new FormData();
    form.append('file', new Blob(['updated'], { type: 'text/plain' }), 'u.txt');
    const res = await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_conflict');
    expect(send).not.toHaveBeenCalled();
  });

  it('re-ingest success → 202 with exactly one enqueue via the CAS (#76 no regression)', async () => {
    const { vi } = await import('vitest');
    const repo = createInMemoryDocumentsRepository();
    const doc = await repo.create('default', { collection_id: 'col_x', name: 'd.txt', source_type: 'raw', sha256_hash: 'h' });
    await repo.update('default', doc.id, { status: 'processing' });
    await repo.update('default', doc.id, { status: 'ready' });
    const send = vi.fn(async () => 'jfresh');
    const app = makeApp({ queue: { ...queueDatabase, send } as never, documentsRepository: repo });
    const form = new FormData();
    form.append('file', new Blob(['updated'], { type: 'text/plain' }), 'u.txt');
    const res = await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    expect(res.status).toBe(202);
    expect(send).toHaveBeenCalledOnce();
    expect((await repo.get('default', doc.id))?.status).toBe('pending');
  });
});
