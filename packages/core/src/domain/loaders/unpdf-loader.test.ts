import { describe, expect, it } from 'vitest';

import type { PdfTextItem } from './pdf-layout.js';
import { createUnpdfLoader } from './unpdf-loader.js';
import type { LoadedChunk } from './types.js';

/** Collect an async loader stream into an array (local, no I/O helper needed). */
async function collect(stream: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

function item(str: string, x: number, y: number): PdfTextItem {
  return { str, x, y, width: str.length * 5, height: 10, hasEOL: false };
}

/** Three pages: a repeated top header + a two-column body with distinct words per page. */
function pagesWithHeaderAndColumns(): PdfTextItem[][] {
  const leftWords = ['alpha', 'beta', 'gamma'];
  const rightWords = ['uno', 'dos', 'tres'];
  return leftWords.map((lw, i) => [
    item('CONFIDENTIAL', 50, 780), // repeated top header on all 3 pages
    item(rightWords[i]!, 350, 400), // right column FIRST in stream order (wrong reading order)
    item(lw, 50, 400), // left column second
  ]);
}

describe('createUnpdfLoader — M1 coordinate cleanup', () => {
  it('test_loader_applies_column_and_header_cleanup', async () => {
    const loader = createUnpdfLoader({
      extractTextItems: () => Promise.resolve(pagesWithHeaderAndColumns()),
      textOnly: true, // skip embedded-image OCR — isolate the text-cleanup path
    });
    const chunks = await collect(loader.load(Buffer.from('%PDF-stub')));

    expect(chunks).toHaveLength(3); // one per page
    for (const c of chunks) {
      expect(c.text).not.toContain('CONFIDENTIAL'); // running header stripped
    }
    // Left before right, although the right word comes first in the file.
    expect(chunks.map((c) => c.text)).toEqual(['alpha   uno', 'beta   dos', 'gamma   tres']);
  });

  it('test_hi_res_emits_reconstructed_table_chunk', async () => {
    // A single page with an aligned 3×2 grid → hi_res (textOnly:false) emits a content_type='table' chunk.
    const tablePage: PdfTextItem[] = [
      item('Name', 50, 700), item('Age', 300, 700),
      item('Alice', 50, 680), item('30', 300, 680),
      item('Bob', 50, 660), item('25', 300, 660),
    ];
    const loader = createUnpdfLoader({
      extractTextItems: () => Promise.resolve([tablePage]),
      textOnly: false, // hi_res → detect tables
      // avoid the real image path (no OCR): inject an empty image extractor
      openPictures: () => Promise.resolve({ isCovered: () => Promise.resolve(false), drawn: () => Promise.resolve(null), each: () => Promise.resolve([]) }),
    });
    const chunks = await collect(loader.load(Buffer.from('%PDF-stub')));
    const tableChunk = chunks.find((c) => c.meta.contentType === 'table');
    expect(tableChunk).toBeDefined();
    expect(tableChunk!.meta.table!.rows).toEqual([['Name', 'Age'], ['Alice', '30'], ['Bob', '25']]);
  });

  it('test_fast_tier_does_not_detect_tables', async () => {
    const tablePage: PdfTextItem[] = [
      item('Name', 50, 700), item('Age', 300, 700),
      item('Alice', 50, 680), item('30', 300, 680),
      item('Bob', 50, 660), item('25', 300, 660),
    ];
    const loader = createUnpdfLoader({
      extractTextItems: () => Promise.resolve([tablePage]),
      textOnly: true, // fast → NO table detection (unchanged latency/behavior)
    });
    const chunks = await collect(loader.load(Buffer.from('%PDF-stub')));
    expect(chunks.every((c) => c.meta.contentType !== 'table')).toBe(true);
  });

  it('test_loader_falls_back_to_extractText_on_items_failure', async () => {
    // A throwing extractTextItems must NOT fail the loader — it falls back to extractText (D3).
    // We assert the fallback is *reached* by making extractText the only path; since a stub buffer
    // is not a real PDF, extractText will itself throw → LoaderError (proving the fallback ran, not
    // the coordinate path). The real-PDF happy fallback is covered in the integration test.
    const loader = createUnpdfLoader({
      extractTextItems: () => Promise.reject(new Error('no coordinates')),
      textOnly: true,
    });
    await expect(collect(loader.load(Buffer.from('not a real pdf')))).rejects.toThrow(
      /extractText failed/,
    );
  });
});
