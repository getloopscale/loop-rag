/**
 * Integration test (r4-api-elements T2.2 / EC-1) — exercises the REAL
 * unpdf-backed PdfReader against a fixture PDF, so the MediaBox height
 * derivation in `createUnpdfReader` (`getViewport().height`, NOT `view[3]`)
 * is actually run end-to-end (the unit tests inject a stub and bypass it).
 * Proves native PDF bbox extraction works with no external service.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PdfElementExtractor } from '../../../src/domain/elements/pdf-extractor.js';

const SAMPLE_PDF = fileURLToPath(
  new URL('../loaders/fixtures/pdf/sample.pdf', import.meta.url),
);

describe('PdfElementExtractor + real unpdf reader (EC-1 integration)', () => {
  it('test_real_pdf_yields_bbox_elements_with_sane_coordinates', async () => {
    const bytes = new Uint8Array(readFileSync(SAMPLE_PDF));
    const els = await new PdfElementExtractor().extract({
      content: bytes,
      documentId: 'doc_pdf_real',
      format: 'pdf',
    });

    expect(els.length).toBeGreaterThan(0);
    for (const el of els) {
      expect(el.kind).toBe('text');
      expect(el.location.kind).toBe('bbox');
      if (el.location.kind === 'bbox') {
        const { page, x0, y0, x1, y1 } = el.location;
        expect(page).toBeGreaterThanOrEqual(1);
        // y-flip (D5) + EC-1 height: coords are finite, ordered, non-negative.
        expect(Number.isFinite(x0) && Number.isFinite(y0)).toBe(true);
        expect(x1).toBeGreaterThanOrEqual(x0);
        expect(y1).toBeGreaterThanOrEqual(y0);
        expect(y0).toBeGreaterThanOrEqual(0); // top-left origin: a regression to
        // `view[3]` instead of `view[3]-view[1]` on a non-zero-origin page would
        // push y0 negative for items near the top.
      }
    }
  });

  it('test_real_pdf_text_round_trips_into_elements', async () => {
    const bytes = new Uint8Array(readFileSync(SAMPLE_PDF));
    const els = await new PdfElementExtractor().extract({
      content: bytes,
      documentId: 'doc_pdf_real',
      format: 'pdf',
    });
    const joined = els.map((e) => (e.kind === 'text' ? e.text : '')).join(' ');
    expect(joined.trim().length).toBeGreaterThan(0);
  });
});
