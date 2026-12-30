/**
 * OCR loader: reads the text of an image (png/jpg).
 *
 * Best effort: an image that cannot be read gives no chunk and a warning on stderr, so one bad
 * scan does not fail an ingest of many files.
 *
 * The `recognize` seam is injectable so unit tests can skip the engine.
 */

import { pictureReader } from './picture-reader.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

export interface OcrLoaderOptions {
  /** Buffer → recognized text. Default: the tesseract.js engine. Injected in tests. */
  recognize?: (input: Buffer) => Promise<string>;
}

export function createOcrLoader(opts: OcrLoaderOptions = {}): Loader<Buffer> {
  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      const recognize = opts.recognize ?? pictureReader(loadOpts?.sourceUri ?? 'memory://buffer');
      let text = '';
      try {
        text = await recognize(input);
      } catch (err) {
        // Best-effort (ADR D2): a bad scan must not fail the ingest.
        // eslint-disable-next-line no-console -- stderr warning; OCR failure is non-fatal
        console.error(
          `[ocr-loader] OCR failed (${loadOpts?.sourceUri ?? 'memory://buffer'}), skipping:`,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      if (text.trim().length === 0) return;
      yield {
        text,
        meta: {
          sourceUri: loadOpts?.sourceUri ?? 'memory://buffer',
          chunkIndex: 0,
          // ROADMAP-v2 M0 — OCR output is image-derived; tag the modality so it
          // is persisted in chunks.content_type and filterable as `image`.
          contentType: 'image',
        },
      };
    },
  };
}
