/**
 * r4-api-documents-file-upload T3.1 — POST /v1/documents multipart contract tests.
 *
 * In contract tests no pg-boss queue is available, so endpoints that require
 * queue return 503 before reaching validation. We test both paths: when queue
 * is absent (503) and validation-specific paths where possible.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { queueDatabase } from '../support/queue-database.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const sampleDocx = (): Buffer =>
  readFileSync(fileURLToPath(new URL('../../../core/tests/integration/loaders/fixtures/sample.docx', import.meta.url)));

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

  it('returns 422 when metadata field is malformed JSON (code review #60)', async () => {
    const app = makeApp();
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });

    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'bad-meta-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    form.append('metadata', 'not{valid json');
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_metadata');
  });

  it('returns 422 when metadata field is empty string (EC-3)', async () => {
    const app = makeApp();
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });

    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'empty-meta-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    form.append('metadata', '');
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    // Empty string metadata should be treated as no metadata (not error)
    // The guard skips empty strings, so it proceeds normally
    expect([200, 201, 202, 503]).toContain(res.status);
  });

  // M8 EC-2: the 422 body's `supported` list MUST derive from the dispatch map
  // (SUPPORTED_MIMES) — drift guard at the HTTP boundary, not just module level.
  it('returns 422 unsupported_file_type whose supported list == SUPPORTED_MIMES', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });
    const { SUPPORTED_MIMES } = await import('../../src/server/ingest/file-to-text.js');

    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'unsupported-mime-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['PK...'], { type: 'application/zip' }), 'a.zip');
    form.append('collection_id', col.id);
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; supported: string[] };
    expect(body.error).toBe('unsupported_file_type');
    expect([...body.supported].sort()).toEqual([...SUPPORTED_MIMES].sort());
    // the new M8 formats are advertised as supported
    expect(body.supported).toContain('text/csv');
    expect(body.supported).toContain('image/png');
    // ROADMAP-v2 M1 — audio ingest is advertised at the HTTP boundary
    expect(body.supported).toContain('audio/mpeg');
    // ROADMAP-v2 M2 — video ingest is advertised at the HTTP boundary
    expect(body.supported).toContain('video/mp4');
  });

  // ROADMAP-v2 M2 — an invalid `video_mode` is rejected at the boundary (422) BEFORE
  // any loader runs (plan T2.2 AC). The safeParse fails ahead of fileToText, so this
  // needs no ffmpeg/Whisper — a bogus mode on a video upload short-circuits to 422.
  it('returns 422 invalid_video_mode for an unknown video_mode value', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });

    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'bad-video-mode-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['fake-mp4'], { type: 'video/mp4' }), 'clip.mp4');
    form.append('collection_id', col.id);
    form.append('video_mode', 'sideways'); // not audio_only|video_only|audio_video
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('invalid_video_mode');
  });

  // ROADMAP-v2 M2 — a valid `video_mode` on a NON-video upload is ignored (the override
  // only applies when mimeToContentType(mime) === 'video'); the text file proceeds normally.
  it('ignores video_mode for a non-video file (text upload is unaffected)', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });

    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'video-mode-on-text-test' }),
    });
    const col = (await colRes.json()) as { id: string };

    const form = new FormData();
    form.append('file', new Blob(['hello world'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    form.append('video_mode', 'audio_only'); // valid mode, but MIME is text → ignored
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    // proceeds past video-mode handling; not a 422 for the mode
    expect([200, 201, 202, 503]).toContain(res.status);
  });

  // ROADMAP-v2 M4 — `hi_res` is now an accepted ingest tier (was 422 pre-M4). On a
  // non-hi-res MIME it degrades to the normal path (EC-1), never a mode rejection.
  it('accepts ingest_mode=hi_res on a text upload and degrades (EC-1, not 422)', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });
    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'hi-res-text-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob(['hello world'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    form.append('ingest_mode', 'hi_res');
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 201, 202, 503]).toContain(res.status); // NOT 422 mode_not_supported
  });

  // ROADMAP-v2 M4 — an invalid ingest_mode is rejected at the boundary (EC-2).
  it('returns 422 invalid_ingest_mode for an unknown ingest_mode value', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const appWithQueue = createApp({ queue: mockQueue as never });
    const colRes = await appWithQueue.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'bad-ingest-mode-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    form.append('ingest_mode', 'turbo'); // not fast|hi_res
    const res = await appWithQueue.request('/v1/documents', { method: 'POST', body: form });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_ingest_mode');
  });

  // ROADMAP-v2 M4 — hi_res on a real docx routes through the structured path (fileToChunks),
  // persisting metadata.loaded_chunks for the worker's replay loader (HTTP routing proof).
  it('hi_res on a real docx upload routes to structured extraction (loaded_chunks persisted)', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const app = createApp({ queue: mockQueue as never });
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'hi-res-docx-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob([sampleDocx()], { type: DOCX_MIME }), 'sample.docx');
    form.append('collection_id', col.id);
    form.append('ingest_mode', 'hi_res');
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ingest_mode']).toBe('hi_res');
    expect(typeof doc.metadata['loaded_chunks']).toBe('string'); // structured routing reached
    expect((doc.metadata['loaded_chunks'] as string).length).toBeGreaterThan(0);
  });

  it('fast (default) on a real docx upload is text-only (no loaded_chunks)', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const app = createApp({ queue: mockQueue as never });
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'fast-docx-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob([sampleDocx()], { type: DOCX_MIME }), 'sample.docx');
    form.append('collection_id', col.id);
    // no ingest_mode → default fast
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ingest_mode']).toBe('fast');
    expect(doc.metadata['loaded_chunks']).toBeUndefined(); // text-only, no structured sidecar
  });

  // SECURITY (M4 review M4-DOM-01) — a caller cannot smuggle server-owned loaded_chunks
  // via the multipart metadata JSON; the server strips it before setting its own.
  it('strips a caller-supplied loaded_chunks from multipart metadata (no injection)', async () => {
    const mockQueue = { ...queueDatabase, send: async () => 'job_1' };
    const app = createApp({ queue: mockQueue as never });
    const colRes = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'metadata-smuggle-test' }),
    });
    const col = (await colRes.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob(['hello world'], { type: 'text/plain' }), 'test.txt');
    form.append('collection_id', col.id);
    // attacker tries to inject structured table chunks via the metadata field, in fast mode
    form.append('metadata', JSON.stringify({ loaded_chunks: JSON.stringify([{ text: 'FORGED', meta: { contentType: 'table' } }]) }));
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    // fast text upload → the server set no loaded_chunks, and the caller's was stripped
    expect(doc.metadata['loaded_chunks']).toBeUndefined();
  });

  // EC-4: file field validation — tested via isSupportedMime unit test
  // M8: image/png is now SUPPORTED (OCR loader); assert a still-unsupported type.
  it('isSupportedMime correctly rejects an unsupported type', async () => {
    const { isSupportedMime } = await import('../../src/server/ingest/file-to-text.js');
    expect(isSupportedMime('application/zip')).toBe(false);
    expect(isSupportedMime('text/plain')).toBe(true);
    expect(isSupportedMime('application/pdf')).toBe(true);
  });
});
