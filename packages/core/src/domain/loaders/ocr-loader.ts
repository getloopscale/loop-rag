/**
 * OCR loader — extracts text from images (png/jpg) via `tesseract.js`
 * (M8 blueprint ADR D2: best-effort + worker-terminated).
 *
 * The `recognize` seam is injectable so unit tests stay deterministic. The
 * default impl lazy-imports tesseract.js, creates a worker, recognizes, and
 * ALWAYS terminates it (finally) — no leak in the long-running ingest worker.
 * Best-effort: a failed/empty recognition yields NO chunk + a stderr warning,
 * never throws, so one bad scan does not fail a multi-file ingest.
 */

import type { LoadOptions, LoadedChunk, Loader } from './types.js';

export interface OcrLoaderOptions {
  /** Buffer → recognized text. Default lazy-imports tesseract.js
   * (createWorker → recognize → terminate). Injected in tests. */
  recognize?: (input: Buffer) => Promise<string>;
  /** Tesseract language (default 'eng'). */
  language?: string;
}

/** Default tesseract.js recognition — worker is ALWAYS terminated (finally). */
async function defaultRecognize(input: Buffer, language: string): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(language);
  try {
    const ret = await worker.recognize(input);
    return ret.data.text;
  } finally {
    await worker.terminate();
  }
}

export function createOcrLoader(opts: OcrLoaderOptions = {}): Loader<Buffer> {
  const language = opts.language ?? 'eng';
  const recognize = opts.recognize ?? ((input: Buffer) => defaultRecognize(input, language));
  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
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
