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
    // Reading order: left column before right, despite right coming first in stream order.
    expect(chunks[0]!.text).toBe('alpha uno');
    expect(chunks[1]!.text).toBe('beta dos');
    expect(chunks[2]!.text).toBe('gamma tres');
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
