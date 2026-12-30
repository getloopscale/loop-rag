/**
 * OCR loader: reads the text of an image (png/jpg) with `tesseract.js`.
 *
 * Best effort: an image that cannot be read gives no chunk and a warning on stderr, so one bad
 * scan does not fail an ingest of many files. The language files come from npm packages, so
 * reading an image needs no network (#460).
 *
 * The `recognize` seam is injectable so unit tests can skip the engine.
 */

import { mkdtemp, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';

/** The languages the search knows. Each one is a dependency, `@tesseract.js-data/<language>`. */
const OCR_LANGUAGES = ['por', 'eng', 'spa'] as const;

export interface OcrLoaderOptions {
  /** Buffer → recognized text. Default: the tesseract.js engine. Injected in tests. */
  recognize?: (input: Buffer) => Promise<string>;
}

/** The engine takes one folder for all the languages, and each package has its own. */
async function linkLanguageFiles(): Promise<string> {
  const { resolve } = createRequire(import.meta.url);
  const folder = await mkdtemp(join(tmpdir(), 'looprag-ocr-'));
  for (const language of OCR_LANGUAGES) {
    const file = `${language}.traineddata.gz`;
    await symlink(resolve(`@tesseract.js-data/${language}/4.0.0_best_int/${file}`), join(folder, file));
  }
  return folder;
}

let languageFolder: Promise<string> | undefined;

/** The text of a picture, and from 0 to 100 how sure the engine is of its words. */
export async function readWithTesseract(input: Buffer): Promise<{ text: string; confidence: number }> {
  const { createWorker, OEM } = await import('tesseract.js');
  languageFolder ??= linkLanguageFiles();
  const langPath = await languageFolder;

  // Without `errorHandler` the engine throws inside an event of its thread, which no `catch` sees
  // and which stops the whole process. And when it fails to start, `createWorker` never settles:
  // only this promise tells.
  let fail: (reason: Error) => void = () => undefined;
  const failure = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  failure.catch(() => undefined);

  const worker = await Promise.race([
    createWorker([...OCR_LANGUAGES], OEM.LSTM_ONLY, {
      langPath,
      cacheMethod: 'none',
      errorHandler: (reason: unknown) => {
        fail(new Error(String(reason)));
      },
    }),
    failure,
  ]);
  try {
    const { data } = await worker.recognize(input);
    return { text: data.text, confidence: data.confidence };
  } finally {
    await worker.terminate();
  }
}

export function createOcrLoader(opts: OcrLoaderOptions = {}): Loader<Buffer> {
  const recognize = opts.recognize ?? (async (input) => (await readWithTesseract(input)).text);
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
