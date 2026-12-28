/**
 * #104 T1.1 — the shared binary-connector extractor reads a scanned PDF, flags one it
 * cannot read via ocr_gap, and leaves text / text-layer PDFs clean. Proven over the committed #103 fixtures.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { extractConnectorSource } from './_connector-extract.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/${name}`, import.meta.url)));

describe('extractConnectorSource (#104)', () => {
  it('reads a scanned PDF with OCR (#471)', async () => {
    const out = await extractConnectorSource(fixture('scanned-image-only.pdf'), 'application/pdf', 'scan.pdf');
    expect(out.ocr_gap).toBeUndefined();
    expect(out.text).toContain('Ada Lovelace and Charles Babbage');
    // OCR takes a second alone, and several when every processor is busy with other test files.
  }, 30_000);

  it('flags a PDF whose picture has no words with ocr_gap', async () => {
    const out = await extractConnectorSource(fixture('picture-without-words.pdf'), 'application/pdf', 'photo.pdf');
    expect(out.ocr_gap).toBe(true);
    expect(out.mimeType).toBe('application/pdf');
  }, 30_000);

  it('does not flag a text-layer PDF', async () => {
    const out = await extractConnectorSource(fixture('text-layer.pdf'), 'application/pdf', 'doc.pdf');
    expect(out.ocr_gap).toBeUndefined();
    expect(out.text.length).toBeGreaterThan(0);
  });

  it('does not flag a plain-text source', async () => {
    const out = await extractConnectorSource(Buffer.from('hello world, some content'), 'text/plain', 'note.txt');
    expect(out.ocr_gap).toBeUndefined();
  });
});
