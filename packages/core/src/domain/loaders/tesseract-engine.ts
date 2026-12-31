/**
 * Reads the text of a picture with `tesseract.js`. The language files come from npm packages, so
 * reading a picture needs no network (#460).
 */
import { mkdtemp, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { OcrEngine } from './ocr-engines.js';

/** The languages the search knows. Each one is a dependency, `@tesseract.js-data/<language>`. */
const OCR_LANGUAGES = ['por', 'eng', 'spa'] as const;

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

export async function startTesseract(): Promise<OcrEngine> {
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
  return {
    async read(picture) {
      const { data } = await worker.recognize(picture);
      return { text: data.text, confidence: data.confidence / 100 };
    },
    stop: () => worker.terminate(),
  };
}
