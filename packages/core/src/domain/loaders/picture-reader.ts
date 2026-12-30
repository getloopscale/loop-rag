/** The OCR that the loaders use when nobody gives them another one. */
import { createOcrEngines } from './ocr-engines.js';
import { startTesseract } from './tesseract-engine.js';

const IDLE_MS = 5 * 60_000;

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`invalid ${name}='${raw}': must be a positive integer. Default is ${String(fallback)}.`);
  }
  return value;
}

/** How many OCR engines this process has at most. A typo stops the process that asks at its start. */
export const ocrEngineLimit = (): number => positiveInteger('LOOPRAG_OCR_ENGINES', 1);

let engines: ReturnType<typeof createOcrEngines> | undefined;

/**
 * Reads the pictures of one document, one call for each document. A picture that cannot be read, or
 * that takes too long, gives no text and a line in the log, so that the rest of the document is read.
 */
export function pictureReader(sourceUri: string): (picture: Buffer) => Promise<string> {
  engines ??= createOcrEngines({
    start: startTesseract,
    most: ocrEngineLimit(),
    pictureMs: positiveInteger('LOOPRAG_OCR_PICTURE_SECONDS', 60) * 1000,
    idleMs: IDLE_MS,
  });
  const read = engines.forDocument();
  return async (picture) => {
    try {
      return (await read(picture)).text;
    } catch (err) {
      // eslint-disable-next-line no-console -- stderr warning; a picture that fails does not stop the document
      console.error(`[ocr] a picture was not read (${sourceUri}):`, err instanceof Error ? err.message : String(err));
      return '';
    }
  };
}
