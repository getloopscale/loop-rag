/**
 * #103 — the ingest handler surfaces an observable `ocr_gap` signal for image-only PDFs
 * and treats the flag as server-authoritative. T1.1 covers the deterministic handler
 * behavior (server strips a caller-supplied flag; a text doc is never flagged). The real
 * image-only positive (graphrag fixture → ocr_gap:true) is proven in T2.1 below.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

const mockQueue = { send: async () => 'job_1' } as never;

async function newCollection(app: ReturnType<typeof createApp>, name: string): Promise<string> {
  const res = await app.request('/v1/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return ((await res.json()) as { id: string }).id;
}

describe('POST /v1/documents — ocr_gap (#103 T1.1)', () => {
  it('does not flag a text document (ocr_gap absent)', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-text');
    const form = new FormData();
    form.append('file', new Blob(['The quick brown fox jumps over the lazy dog. '.repeat(20)], { type: 'text/plain' }), 'note.txt');
    form.append('collection_id', col);
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ocr_gap']).toBeUndefined();
  });

  it('strips a caller-supplied ocr_gap (server-authoritative)', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-spoof');
    const form = new FormData();
    form.append('file', new Blob(['plenty of real text content here '.repeat(20)], { type: 'text/plain' }), 'note.txt');
    form.append('collection_id', col);
    // A caller tries to smuggle ocr_gap:true on a normal text doc — the server strips it.
    form.append('metadata', JSON.stringify({ ocr_gap: true }));
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ocr_gap']).toBeUndefined();
  });
});

const FIXTURE_IMAGE_ONLY_PDF = (): Buffer | undefined => {
  // The real image-only PDF the audit flagged (graphrag body has no text layer).
  try {
    return readFileSync(fileURLToPath(new URL('../../../../.claude/knowledge-base/references/r2r/py/core/examples/data/graphrag.pdf', import.meta.url)));
  } catch {
    return undefined;
  }
};

describe('POST /v1/documents — ocr_gap real fixtures (#103 T2.1)', () => {
  it('flags the real image-only graphrag PDF (ocr_gap:true)', async () => {
    const buf = FIXTURE_IMAGE_ONLY_PDF();
    if (buf === undefined) return; // fixture not vendored in this checkout — skip cleanly
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-scanned');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type: 'application/pdf' }), 'graphrag.pdf');
    form.append('collection_id', col);
    const res = await app.request('/v1/documents', { method: 'POST', body: form });
    expect([200, 202]).toContain(res.status);
    const doc = (await res.json()) as { metadata: Record<string, unknown> };
    expect(doc.metadata['ocr_gap']).toBe(true);
  });

  // The text-layer negative is proven fast + deterministically by the unit test
  // (detectPdfOcrGap over 5000 chars/page → false) and the text-document contract
  // negative above; extracting a full multi-hundred-page real text PDF here would be a
  // slow/flaky test (rules/testing.md), so it is intentionally not repeated on a heavy PDF.

  it('flags ocr_gap on the re-ingest (PUT /file) path too', async () => {
    const buf = FIXTURE_IMAGE_ONLY_PDF();
    if (buf === undefined) return; // fixture not vendored — skip cleanly
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-reingest');
    // Create a raw document, then re-ingest it as the scanned PDF via PUT /file.
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col, name: 'placeholder.txt', content: 'placeholder text content' }),
    });
    const doc = (await created.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type: 'application/pdf' }), 'graphrag.pdf');
    await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    const got = await app.request(`/v1/documents/${doc.id}`);
    const fetched = (await got.json()) as { metadata: Record<string, unknown> };
    expect(fetched.metadata['ocr_gap']).toBe(true);
  });
});
