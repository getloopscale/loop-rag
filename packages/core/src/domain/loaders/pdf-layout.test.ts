import { describe, expect, it } from 'vitest';

import {
  type PdfTextItem,
  readingText,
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

const LEFT = ['the company bought a winery', 'and it paid the whole price', 'in cash to the shareholders', 'before the end of the year'];
const RIGHT = ['a second purchase came later', 'with a loan of a local bank', 'which was paid back in time', 'without any other condition'];
/** Two columns of prose, line by line, as many files store them. */
const columns = (top: number, left = LEFT, right = RIGHT): PdfTextItem[] =>
  left.flatMap((line, k) => [item(line, 50, top - 12 * k), item(right[k]!, 330, top - 12 * k)]);

describe('readingText', () => {
  it('keeps the label and the figures of a table row on one line', () => {
    const table = [
      item('Current assets', 50, 700), item('$', 300, 700), item('513,782', 310, 700),
      item('Property, plant and equipment', 50, 688), item('438,140', 310, 688),
      item('Current liabilities', 50, 676), item('310,919', 310, 676),
    ];
    expect(readingText(table).split('\n').map((l) => l.replace(/\s+/g, ' '))).toEqual([
      'Current assets $ 513,782', 'Property, plant and equipment 438,140', 'Current liabilities 310,919',
    ]);
  });

  it('keeps the cells of a row apart', () => {
    expect(readingText([item('Total', 50, 700), item('2015', 300, 700), item('2014', 360, 700)])).toBe('Total   2015   2014');
  });

  it('reads two columns of prose one after the other', () => {
    expect(readingText(columns(700)).split('\n')).toEqual([...LEFT, ...RIGHT]);
  });

  it('reads a title over both columns first, and a line under them last', () => {
    const title = item('Notes to the consolidated financial statements of the company and its parts', 50, 730);
    const foot = item('The notes above are a part of the statements of the company, as a whole', 50, 640);
    expect(readingText([...columns(700), foot, title]).split('\n')).toEqual([title.str, ...LEFT, ...RIGHT, foot.str]);
  });

  it('keeps the rows of a table that stands in one of two columns', () => {
    const more = ['the loan had a fixed rate for', 'the first two years, and then', 'it followed the market again'];
    const rows = [['Goodwill', '634,203'], ['Trademarks', '138,000'], ['Total', '772,203']];
    const items = [
      ...columns(700),
      ...rows.flatMap(([label, figure], k) => [item(label!, 50, 652 - 12 * k), item(figure!, 220, 652 - 12 * k)]),
      ...more.map((line, k) => item(line, 330, 652 - 12 * k)),
    ];
    expect(readingText(items).split('\n')).toEqual([
      ...LEFT, 'Goodwill   634,203', 'Trademarks   138,000', 'Total   772,203', ...RIGHT, ...more,
    ]);
  });

  it('keeps the rows of a table that is as wide as the page, above two columns', () => {
    const rows = [['Balance at the end of the first year', '4,935'], ['Balance at the end of the second year', '3,052'], ['Balance at the end of the third year', '5,236']];
    const table = rows.flatMap(([label, figure], k) => [item(label!, 50, 760 - 12 * k), item(figure!, 400, 760 - 12 * k)]);
    expect(readingText([...table, ...columns(700)]).split('\n')).toEqual([...rows.map((row) => row.join('   ')), ...LEFT, ...RIGHT]);
  });

  it('writes a gap in place of the dots that lead to a figure', () => {
    expect(readingText([item('Net sales . . . . . . . . . . . . .', 50, 700), item('8,279', 300, 700)])).toBe('Net sales   8,279');
  });

  it('keeps a raised character in its word', () => {
    expect(readingText([item('on the 30', 50, 700), { ...item('th', 95, 704, 6), height: 6 }, item('day', 105, 700)])).toBe('on the 30th day');
  });

  it('gives nothing for a page without text', () => {
    expect(readingText([])).toBe('');
    expect(readingText([item('  ', 50, 700)])).toBe('');
  });
});
