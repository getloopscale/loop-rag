import { describe, expect, it } from 'vitest';

import {
  itemsToText,
  orderReadingColumns,
  type PdfTextItem,
  stripRunningHeaders,
} from './pdf-layout.js';

/** Build a PdfTextItem; width defaults to a rough char-width estimate. */
function item(str: string, x: number, y: number, width = str.length * 5, hasEOL = false): PdfTextItem {
  return { str, x, y, width, height: 10, hasEOL };
}

/** A page: a header line at top (y=780), a body line lower (y=400). */
function page(headerStr: string, bodyStr: string): PdfTextItem[] {
  return [item(headerStr, 50, 780), item(bodyStr, 50, 400)];
}

describe('stripRunningHeaders (M1)', () => {
  it('test_strip_running_headers_removes_repeated_top_line', () => {
    const pages = [page('CONFIDENTIAL', 'body one'), page('CONFIDENTIAL', 'body two'), page('CONFIDENTIAL', 'body three'), page('CONFIDENTIAL', 'body four')];
    const cleaned = stripRunningHeaders(pages);
    const flat = cleaned.flat().map((i) => i.str);
    expect(flat).not.toContain('CONFIDENTIAL'); // repeated on 4/4 pages → stripped
    expect(flat).toContain('body one'); // body kept
  });

  it('test_strip_keeps_single_occurrence_body_text', () => {
    const pages = [
      [item('unique clause', 50, 780), item('body a', 50, 400)], // 'unique clause' only on page 1
      page('body b header', 'body b'),
      page('body c header', 'body c'),
    ];
    const cleaned = stripRunningHeaders(pages);
    expect(cleaned.flat().map((i) => i.str)).toContain('unique clause'); // single occurrence → kept
  });

  it('test_strip_removes_page_numbers', () => {
    const pages = [
      [item('Page 1', 50, 780), item('body a', 50, 400)],
      [item('Page 2', 50, 780), item('body b', 50, 400)],
      [item('Page 3', 50, 780), item('body c', 50, 400)],
    ];
    const flat = stripRunningHeaders(pages).flat().map((i) => i.str);
    expect(flat.some((s) => /Page \d/.test(s))).toBe(false); // per-page numbers normalize + strip
    expect(flat).toContain('body a');
  });

  it('test_strip_short_doc_never_strips', () => {
    const pages = [page('CONFIDENTIAL', 'body one'), page('CONFIDENTIAL', 'body two')]; // only 2 pages
    const flat = stripRunningHeaders(pages).flat().map((i) => i.str);
    expect(flat.filter((s) => s === 'CONFIDENTIAL')).toHaveLength(2); // < 3 pages → nothing stripped
  });

  it('test_empty_input_no_throw', () => {
    expect(stripRunningHeaders([])).toEqual([]);
  });
});

describe('orderReadingColumns (M1)', () => {
  it('test_order_reading_columns_two_columns', () => {
    // Left column x≈50, right column x≈350; input interleaved (stream order).
    const items = [
      item('L-top', 50, 700),
      item('R-top', 350, 700),
      item('L-bot', 50, 500),
      item('R-bot', 350, 500),
    ];
    const ordered = orderReadingColumns(items).map((i) => i.str);
    // Reading order: whole left column (top→bottom) then whole right column.
    expect(ordered).toEqual(['L-top', 'L-bot', 'R-top', 'R-bot']);
  });

  it('test_order_single_column_is_noop', () => {
    // All x≈50 (no column gap), already top→bottom → order preserved.
    const items = [item('line 1', 50, 700), item('line 2', 50, 600), item('line 3', 50, 500)];
    expect(orderReadingColumns(items)).toEqual(items);
  });

  it('test_order_empty_input_no_throw', () => {
    expect(orderReadingColumns([])).toEqual([]);
  });
});

describe('itemsToText (M1)', () => {
  it('test_items_to_text_newline_on_eol_space_otherwise', () => {
    const items: PdfTextItem[] = [
      item('hello', 50, 700, 25, true), // hasEOL → newline after
      item('world', 50, 700),
      item('again', 200, 700), // same line → space
    ];
    expect(itemsToText(items)).toBe('hello\nworld again');
  });
  it('test_items_to_text_empty_is_empty', () => {
    expect(itemsToText([])).toBe('');
  });
});
