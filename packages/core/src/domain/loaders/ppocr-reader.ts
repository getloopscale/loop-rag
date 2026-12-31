/** The PP-OCRv6 models as an engine of `ocr-engines.ts`, each one in a thread of its own (#539). */
import { Worker } from 'node:worker_threads';

import type { OcrEngine, OcrReading } from './ocr-engines.js';
import { textOfLines } from './picture-text.js';
import type { PictureLine, ThreadReply } from './ppocr-engine.js';

/** A long line counts more than a page number. */
function confidenceOf(lines: readonly PictureLine[]): number {
  const letters = lines.reduce((sum, line) => sum + line.text.length, 0);
  return letters === 0 ? 0 : lines.reduce((sum, line) => sum + line.confidence * line.text.length, 0) / letters;
}

/** `folder` has the files of the models. One picture at a time, as `createOcrEngines` gives them. */
export async function startPpocr(folder: string): Promise<OcrEngine> {
  const file = new URL(import.meta.url.endsWith('.ts') ? './ppocr-engine.ts' : './ppocr-engine.js', import.meta.url);
  // Node runs the file as it is: the options of this process, such as the loader of `tsx`, are not for the thread.
  const thread = new Worker(file, { workerData: { ocrModels: folder }, execArgv: [] });

  const reply = (): Promise<PictureLine[]> =>
    new Promise((resolve, reject) => {
      const settle = (act: () => void): void => {
        thread.off('message', onMessage).off('error', reject).off('exit', onExit);
        act();
      };
      const onMessage = (message: ThreadReply): void =>
        settle(() => ('error' in message ? reject(new Error(message.error)) : resolve(message.lines)));
      const onExit = (code: number): void => settle(() => reject(new Error(`the OCR thread stopped with ${String(code)}`)));
      thread.on('message', onMessage).on('error', reject).on('exit', onExit);
    });

  try {
    await reply();
  } catch (error) {
    await thread.terminate();
    throw error;
  }
  return {
    async read(picture): Promise<OcrReading> {
      const read = reply();
      const copy = new Uint8Array(picture);
      thread.postMessage(copy, [copy.buffer]);
      const lines = await read;
      return { text: textOfLines(lines), confidence: confidenceOf(lines) };
    },
    stop: () => thread.terminate(),
  };
}
