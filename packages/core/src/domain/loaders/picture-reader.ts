/** The OCR that the loaders use when nobody gives them another one. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { createOcrEngines, type OcrEngine } from './ocr-engines.js';
import { MODELS, modelFile } from './ppocr-engine.js';
import { startPpocr } from './ppocr-reader.js';
import { startTesseract } from './tesseract-engine.js';

const IDLE_MS = 5 * 60_000;
/** On 395 pages of #538 this leaves out 17, and in 14 of them most of the words were not on the page. */
const LEAST_SURE = 0.75;
/** On 100 photos without text it left 1 with an invented passage and not 4, and no page or sign lost its text (#563). */
const LEAST_CHARACTERS = 3;
/** Two characters are a word already in Chinese, Japanese and Korean. */
const ONE_IS_A_SYLLABLE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const charactersOf = (text: string): number => (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) + (text.match(ONE_IS_A_SYLLABLE)?.length ?? 0) / 2;

interface ChosenEngine {
  readonly name: string;
  readonly start: () => Promise<OcrEngine>;
  /** What an engine is less sure of than this is mostly words that the picture does not have. */
  readonly leastSure: number;
  /** A picture with fewer letters and digits than this has no text. */
  readonly leastCharacters: number;
}

/** PP-OCRv6 when its models are there, as in the published image, and Tesseract without them (#539). */
function chosenEngine(): ChosenEngine {
  const folder = process.env['LOOPRAG_OCR_MODELS'];
  if (folder === undefined || folder === '') return { name: 'tesseract', start: startTesseract, leastSure: 0, leastCharacters: 0 };
  for (const model of [`det_${MODELS.finds}`, `rec_${MODELS.reads}`, `rec_${MODELS.doubts.reads}`]) {
    const file = join(folder, modelFile(model));
    if (!existsSync(file)) throw new Error(`invalid LOOPRAG_OCR_MODELS='${folder}': ${file} does not exist.`);
  }
  return { name: 'pp-ocrv6', start: () => startPpocr(folder), leastSure: LEAST_SURE, leastCharacters: LEAST_CHARACTERS };
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`invalid ${name}='${raw}': must be a positive integer. Default is ${String(fallback)}.`);
  }
  return value;
}

/** How many OCR engines this process has at most. A wrong setting of OCR stops the process that asks at its start. */
export function ocrEngineLimit(): number {
  chosenEngine();
  return positiveInteger('LOOPRAG_OCR_ENGINES', 1);
}

let reading: { readonly by: ChosenEngine; readonly engines: ReturnType<typeof createOcrEngines> } | undefined;

/**
 * Reads the pictures of one document, one call for each document. A picture that cannot be read, or
 * that takes too long, gives no text and a line in the log, so that the rest of the document is read.
 */
export function pictureReader(sourceUri: string): (picture: Buffer) => Promise<string> {
  if (reading === undefined) {
    const by = chosenEngine();
    const engines = createOcrEngines({
      start: by.start,
      most: ocrEngineLimit(),
      pictureMs: positiveInteger('LOOPRAG_OCR_PICTURE_SECONDS', 120) * 1000,
      idleMs: IDLE_MS,
    });
    reading = { by, engines };
  }
  const { by, engines } = reading;
  const read = engines.forDocument();
  return async (picture) => {
    try {
      const { text, confidence } = await read(picture);
      const enough = charactersOf(text) >= by.leastCharacters;
      const left = confidence < by.leastSure ? ' left out: not sure enough' : enough ? '' : ' left out: too few characters';
      // eslint-disable-next-line no-console -- stderr line; it tells why a page has, or does not have, its text
      console.error(
        `[ocr] engine=${by.name} confidence=${confidence.toFixed(2)} characters=${String(text.trim().length)}` +
          `${left} (${sourceUri})`,
      );
      return left === '' ? text : '';
    } catch (err) {
      // eslint-disable-next-line no-console -- stderr warning; a picture that fails does not stop the document
      console.error(`[ocr] a picture was not read (${sourceUri}):`, err instanceof Error ? err.message : String(err));
      return '';
    }
  };
}
