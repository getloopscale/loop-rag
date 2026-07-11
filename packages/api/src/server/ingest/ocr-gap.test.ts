/**
 * #103 T0.1 — image-only PDF detection (chars-per-page heuristic, fail-soft). The real
 * PDF page count is proven by pdf-images.test.ts (pdfPageCount); here the page count is
 * injected so the detection logic is deterministic without parsing a real PDF.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { detectPdfOcrGap } from './ocr-gap.js';

const ENV = 'LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE';
afterEach(() => {
  delete process.env[ENV];
});

describe('detectPdfOcrGap (#103 T0.1)', () => {
  it('flags an image-only PDF (chars-per-page below threshold)', async () => {
    // 5 chars over 14 pages ≈ 0.36 chars/page — far below the default 300.
    const gap = await detectPdfOcrGap({ mime: 'application/pdf', buf: Buffer.from('x'), text: 'Title', pageCount: 14 });
    expect(gap).toBe(true);
  });

  it('does NOT flag a text-layer PDF (dense text)', async () => {
    const gap = await detectPdfOcrGap({ mime: 'application/pdf', buf: Buffer.from('x'), text: 'x'.repeat(50000), pageCount: 10 });
    expect(gap).toBe(false);
  });

  it('never flags a non-PDF mime', async () => {
    const gap = await detectPdfOcrGap({ mime: 'text/plain', buf: Buffer.from('x'), text: '', pageCount: 5 });
    expect(gap).toBe(false);
  });

  it('does not flag (and never divides by zero) when pageCount is 0', async () => {
    const gap = await detectPdfOcrGap({ mime: 'application/pdf', buf: Buffer.from('x'), text: 'Title', pageCount: 0 });
    expect(gap).toBe(false);
  });

  it('is fail-soft: a throwing page-count proxy resolves false (never throws)', async () => {
    const gap = await detectPdfOcrGap({
      mime: 'application/pdf',
      buf: Buffer.from('x'),
      text: 'Title',
      getProxy: () => Promise.reject(new Error('malformed pdf')),
    });
    expect(gap).toBe(false);
  });

  it('honors the LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE override', async () => {
    // 50 chars over 1 page = 50 chars/page: flagged at the default 300, NOT flagged at 40.
    const input = { mime: 'application/pdf', buf: Buffer.from('x'), text: 'y'.repeat(50), pageCount: 1 } as const;
    expect(await detectPdfOcrGap(input)).toBe(true); // default 300
    process.env[ENV] = '40';
    expect(await detectPdfOcrGap(input)).toBe(false); // override 40 → 50 not < 40
  });
});
