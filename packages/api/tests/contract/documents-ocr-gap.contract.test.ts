/**
 * #103 — the ingest handler surfaces an observable `ocr_gap` signal for image-only PDFs
 * and treats the flag as server-authoritative. Proven end-to-end over TRACKED real PDF
 * fixtures (committed under tests/fixtures/, so the proof runs in CI — not a dev-only
 * gitignored reference): `scanned-image-only.pdf` (a page of text as a picture, which OCR reads),
 * `picture-without-words.pdf` (a title and a photo → ocr_gap) and `text-layer.pdf` (real text → clean).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { queueDatabase } from '../support/queue-database.js';

const mockQueue = { ...queueDatabase, send: async () => 'job_1' } as never;
const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
const SCANNED_PDF = (): Buffer => fixture('scanned-image-only.pdf');
const UNREADABLE_PDF = (): Buffer => fixture('picture-without-words.pdf');
const TEXT_LAYER_PDF = (): Buffer => fixture('text-layer.pdf');

async function newCollection(app: ReturnType<typeof createApp>, name: string): Promise<string> {
  const res = await app.request('/v1/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return ((await res.json()) as { id: string }).id;
}

async function uploadPdf(app: ReturnType<typeof createApp>, col: string, buf: Buffer, name: string): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buf)], { type: 'application/pdf' }), name);
  form.append('collection_id', col);
  const res = await app.request('/v1/documents', { method: 'POST', body: form });
  expect([200, 202]).toContain(res.status);
  return ((await res.json()) as { metadata: Record<string, unknown> }).metadata;
}

describe('POST /v1/documents — ocr_gap deterministic handler behavior (#103 T1.1)', () => {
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

// OCR takes a second alone, and several when every processor is busy with other test files.
describe('POST /v1/documents — ocr_gap real PDF fixtures (#103 T2.1, CI-tracked)', { timeout: 30_000 }, () => {
  it('reads a scanned PDF with OCR in the default mode (#471)', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-scanned');
    const metadata = await uploadPdf(app, col, SCANNED_PDF(), 'scanned.pdf');
    expect(metadata['ocr_gap']).toBeUndefined();
    const { items } = (await (await app.request(`/v1/documents?collection_id=${col}`)).json()) as { items: { id: string }[] };
    const document = await (await app.request(`/v1/documents/${items[0]!.id}`)).text();
    expect(document).toContain('Ada Lovelace and Charles Babbage');
  });

  it('flags a PDF whose picture has no words (ocr_gap:true)', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-picture');
    const metadata = await uploadPdf(app, col, UNREADABLE_PDF(), 'photo.pdf');
    expect(metadata['ocr_gap']).toBe(true);
  });

  it('does not flag a real text-layer PDF (377 chars/page → clean)', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-textpdf');
    const metadata = await uploadPdf(app, col, TEXT_LAYER_PDF(), 'text.pdf');
    expect(metadata['ocr_gap']).toBeUndefined();
  });

  it('flags ocr_gap on the re-ingest (PUT /file) path too', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-reingest');
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col, name: 'placeholder.txt', content: 'placeholder text content' }),
    });
    const doc = (await created.json()) as { id: string };
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(UNREADABLE_PDF())], { type: 'application/pdf' }), 'scanned.pdf');
    await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: form });
    const got = await app.request(`/v1/documents/${doc.id}`);
    const fetched = (await got.json()) as { metadata: Record<string, unknown> };
    expect(fetched.metadata['ocr_gap']).toBe(true);
  });

  it('clears a stale ocr_gap when a re-ingest now yields text', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-clear');
    // Create + re-ingest a scanned PDF so the doc carries ocr_gap:true...
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col, name: 'seed.txt', content: 'seed content' }),
    });
    const doc = (await created.json()) as { id: string };
    const scan = new FormData();
    scan.append('file', new Blob([new Uint8Array(UNREADABLE_PDF())], { type: 'application/pdf' }), 'scanned.pdf');
    await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: scan });
    const afterScan = (await (await app.request(`/v1/documents/${doc.id}`)).json()) as { metadata: Record<string, unknown> };
    expect(afterScan.metadata['ocr_gap']).toBe(true);
    // ...then re-ingest a text-layer PDF: the stale flag MUST clear (server-authoritative).
    const text = new FormData();
    text.append('file', new Blob([new Uint8Array(TEXT_LAYER_PDF())], { type: 'application/pdf' }), 'text.pdf');
    await app.request(`/v1/documents/${doc.id}/file`, { method: 'PUT', body: text });
    const afterText = (await (await app.request(`/v1/documents/${doc.id}`)).json()) as { metadata: Record<string, unknown> };
    expect(afterText.metadata['ocr_gap']).toBeUndefined();
  });
});

// #103 (review HIGH#1) — `ocr_gap` is server-authoritative on EVERY write surface, not
// only the multipart path: the raw/url create paths and PATCH must strip a caller value.
describe('ocr_gap is server-authoritative across write paths (#103 review-fix)', () => {
  it('POST /v1/documents/raw strips a caller-supplied ocr_gap', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-raw-spoof');
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col, name: 'n.txt', content: 'real text content', metadata: { ocr_gap: true } }),
    });
    const doc = (await res.json()) as { id: string };
    const got = (await (await app.request(`/v1/documents/${doc.id}`)).json()) as { metadata: Record<string, unknown> };
    expect(got.metadata['ocr_gap']).toBeUndefined();
  });

  it('PATCH /v1/documents/:id cannot set ocr_gap', async () => {
    const app = createApp({ queue: mockQueue });
    const col = await newCollection(app, 'ocr-gap-patch-spoof');
    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col, name: 'n.txt', content: 'real text content' }),
    });
    const doc = (await created.json()) as { id: string };
    await app.request(`/v1/documents/${doc.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { ocr_gap: true } }),
    });
    const got = (await (await app.request(`/v1/documents/${doc.id}`)).json()) as { metadata: Record<string, unknown> };
    expect(got.metadata['ocr_gap']).toBeUndefined();
  });
});
