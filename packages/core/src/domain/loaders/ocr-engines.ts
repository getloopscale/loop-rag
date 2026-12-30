/**
 * The OCR engines of this process (#540). An engine takes a processor and hundreds of megabytes, so
 * there are only a few, and the pictures wait for one.
 */

export interface OcrReading {
  readonly text: string;
  /** From 0 to 1. */
  readonly confidence: number;
}

export interface OcrEngine {
  read(picture: Buffer): Promise<OcrReading>;
  stop(): Promise<unknown>;
}

export class OcrPageTimeoutError extends Error {
  override readonly name = 'OcrPageTimeoutError';

  constructor(readonly limitMs: number) {
    super(`OCR stopped after ${String(limitMs)} ms on one picture`);
  }
}

export interface OcrEnginesOptions {
  /** Has to settle, also when the engine cannot start: its place is taken until then. */
  readonly start: () => Promise<OcrEngine>;
  /** How many engines there are at most. */
  readonly most: number;
  /** How long one picture may take, with the start of the engine. */
  readonly pictureMs: number;
  /** An engine without work for this long is stopped, to give its memory back. */
  readonly idleMs: number;
}

/** Reads the pictures of one document. */
export type PictureReader = (picture: Buffer) => Promise<OcrReading>;

interface Slot {
  engine?: Promise<OcrEngine> | undefined;
  /** The document the engine read last. */
  document?: symbol | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
  /** Settles when the engine that the slot had is gone. */
  stopped?: Promise<void> | undefined;
}

export function createOcrEngines({ start, most, pictureMs, idleMs }: OcrEnginesOptions): {
  /** Call it once for each document: an engine can keep words of what it read, so it starts again for the next one. */
  readonly forDocument: () => PictureReader;
} {
  const free: Slot[] = Array.from({ length: most }, () => ({}));
  const waiting: ((slot: Slot) => void)[] = [];

  const take = (document: symbol): Promise<Slot> => {
    // The engine that already has the document is the cheapest one.
    const own = free.findIndex((slot) => slot.document === document);
    const [slot] = free.splice(Math.max(0, own), 1);
    return slot === undefined ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(slot);
  };
  const giveBack = (slot: Slot): void => {
    const next = waiting.shift();
    if (next !== undefined) {
      next(slot);
      return;
    }
    free.push(slot);
    if (slot.engine === undefined) return;
    slot.idle = setTimeout(() => void stop(slot), idleMs);
    slot.idle.unref();
  };
  /** The next engine of the slot starts only after the old one is gone. */
  const stop = (slot: Slot): Promise<void> => {
    const { engine } = slot;
    slot.engine = undefined;
    slot.document = undefined;
    if (engine === undefined) return slot.stopped ?? Promise.resolve();
    slot.stopped = engine.then(
      async (started) => void (await started.stop().catch(() => undefined)),
      () => undefined, // It did not start, so there is nothing to stop.
    );
    return slot.stopped;
  };

  const read = async (slot: Slot, document: symbol, picture: Buffer): Promise<OcrReading> => {
    // Also for a slot without an engine: the one it had may still be stopping.
    if (slot.document !== document || slot.engine === undefined) await stop(slot);
    slot.document = document;
    slot.engine ??= start();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new OcrPageTimeoutError(pictureMs)), pictureMs);
    });
    try {
      return await Promise.race([slot.engine.then((engine) => engine.read(picture)), limit]);
    } catch (error) {
      // What it still does with this picture must not reach the next one.
      await stop(slot);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    forDocument() {
      const document = Symbol('document');
      return async (picture) => {
        const slot = await take(document);
        clearTimeout(slot.idle);
        try {
          return await read(slot, document, picture);
        } finally {
          giveBack(slot);
        }
      };
    },
  };
}
