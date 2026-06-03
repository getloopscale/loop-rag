import { extractText } from 'unpdf';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

/**
 * PDF loader powered by `unpdf` (Mozilla pdfjs under the hood).
 *
 * Per plan r1-1-loaders v1.1 ADR D3: confirmed via blueprint Q9 — the only
 * candidate compatible with the Node ≥20 floor + ESM + runtime-agnostic + MIT.
 *
 * Behaviour:
 * - One yielded chunk per non-empty page.
 * - `pageNumber` is 1-indexed (aligned with UX/PDF convention).
 * - `chunkIndex` is monotonic across emitted chunks, NOT tied to `pageNumber`
 *   (so a whitespace-only page is skipped without leaving a hole in the index).
 * - Empty input (0 bytes) raises a LoaderError; this is a real fail-fast path
 *   because a 0-byte buffer is never a valid PDF.
 * - Encrypted / corrupted PDFs: `unpdf` throws, we rewrap in LoaderError with
 *   `cause` preserved (Inquebrável Rule 8).
 */
export function createUnpdfLoader(): Loader<Buffer> {
  return {
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      if (input.length === 0) {
        throw new LoaderError('PDF input is empty (0 bytes)', undefined, {
          byteLength: 0,
        });
      }
      let result: { text: string | string[]; totalPages: number };
      try {
        result = await extractText(new Uint8Array(input));
      } catch (err) {
        throw new LoaderError('unpdf extractText failed', err, {
          byteLength: input.length,
        });
      }
      const pages = Array.isArray(result.text) ? result.text : [result.text];
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      let chunkIndex = 0;
      for (let i = 0; i < pages.length; i++) {
        const raw = pages[i] ?? '';
        const text = raw.trim();
        if (text.length === 0) continue;
        yield {
          text,
          meta: { sourceUri, chunkIndex, pageNumber: i + 1 },
        };
        chunkIndex++;
      }
    },
  };
}
