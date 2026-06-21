import { describe, expect, it } from 'vitest';

import { PdfElementExtractor, type PdfPage, type PdfReader } from './pdf-extractor.js';

/** A stub reader returning hand-built pages so we test OUR math, not unpdf. */
function stubReader(pages: PdfPage[]): PdfReader {
  return { read: async () => pages };
}

async function extract(reader: PdfReader) {
  return new PdfElementExtractor(reader).extract({
    content: new Uint8Array([1, 2, 3]),
    documentId: 'doc_pdf',
    format: 'pdf',
  });
}

describe('PdfElementExtractor (T2.2)', () => {
  it('test_pdf_single_line_bbox_is_top_left_flipped', async () => {
    // page height 792; one line item at bottom-left y=700, height=12, x=72, width=40
    const reader = stubReader([
      { height: 792, items: [{ str: 'Hi', x: 72, y: 700, width: 40, height: 12, hasEOL: true }] },
    ]);
    const els = await extract(reader);
    expect(els).toHaveLength(1);
    const el = els[0]!;
    expect(el.kind).toBe('text');
    expect(el.location).toEqual({
      kind: 'bbox',
      page: 1,
      x0: 72,
      y0: 792 - (700 + 12), // 80
      x1: 72 + 40, // 112
      y1: 792 - 700, // 92
    });
  });

  it('test_pdf_nonzero_mediabox_y0_bbox_correct', async () => {
    // EC-1: page height is the FULL MediaBox height, supplied by the reader.
    // A reader that computed height = view[3]-view[1] passes the correct height here.
    const reader = stubReader([
      { height: 1000, items: [{ str: 'X', x: 10, y: 900, width: 5, height: 10, hasEOL: true }] },
    ]);
    const els = await extract(reader);
    expect(els[0]!.location).toEqual({ kind: 'bbox', page: 1, x0: 10, y0: 90, x1: 15, y1: 100 });
  });

  it('test_pdf_multipage_assigns_correct_page_numbers', async () => {
    const reader = stubReader([
      { height: 800, items: [{ str: 'p1', x: 0, y: 700, width: 10, height: 10, hasEOL: true }] },
      { height: 800, items: [{ str: 'p2', x: 0, y: 600, width: 10, height: 10, hasEOL: true }] },
    ]);
    const els = await extract(reader);
    expect(els.map((e) => (e.location.kind === 'bbox' ? e.location.page : -1))).toEqual([1, 2]);
    expect(els.map((e) => e.index)).toEqual([0, 1]);
  });

  it('test_pdf_groups_items_into_lines_by_eol', async () => {
    // two items on one line (no EOL on first), then EOL → one element with merged text + union bbox
    const reader = stubReader([
      {
        height: 800,
        items: [
          { str: 'foo ', x: 10, y: 700, width: 20, height: 10, hasEOL: false },
          { str: 'bar', x: 30, y: 700, width: 15, height: 10, hasEOL: true },
        ],
      },
    ]);
    const els = await extract(reader);
    expect(els).toHaveLength(1);
    const el = els[0]!;
    expect(el.kind === 'text' && el.text).toBe('foo bar');
    expect(el.location).toEqual({ kind: 'bbox', page: 1, x0: 10, y0: 90, x1: 45, y1: 100 });
  });

  it('test_pdf_empty_page_skipped', async () => {
    const reader = stubReader([{ height: 800, items: [] }]);
    expect(await extract(reader)).toEqual([]);
  });
});
