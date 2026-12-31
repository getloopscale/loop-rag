import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOcrEngines, type OcrEngine, OcrPageTimeoutError } from './ocr-engines.js';

const picture = (words: string): Buffer => Buffer.from(words);

/** Engines that remember the words they read, as a real one can, and that never answer to `hang`. */
function rememberingEngines() {
  const counts = { alive: 0, most: 0, started: 0 };
  const start = async (): Promise<OcrEngine> => {
    counts.started += 1;
    counts.alive += 1;
    counts.most = Math.max(counts.most, counts.alive);
    await sleep(1);
    const learned: string[] = [];
    return {
      async read(input) {
        const words = input.toString();
        if (words === 'hang') return new Promise(() => undefined);
        if (words === 'broken') throw new Error('not a picture');
        await sleep(2);
        learned.push(words);
        return { text: learned.join(' '), confidence: 1 };
      },
      async stop() {
        await sleep(3);
        counts.alive -= 1;
      },
    };
  };
  return { counts, start };
}

describe('createOcrEngines', () => {
  afterEach(() => vi.useRealTimers());

  it('never has more engines than the limit, with ten documents at once', async () => {
    const { counts, start } = rememberingEngines();
    const engines = createOcrEngines({ start, most: 2, pictureMs: 1000, idleMs: 1000 });
    const documents = Array.from({ length: 10 }, (_, n) => n);

    const readings = await Promise.all(
      documents.map(async (n) => {
        const read = engines.forDocument();
        await read(picture(`first-${String(n)}`));
        return (await read(picture(`second-${String(n)}`))).text;
      }),
    );

    expect(counts.most).toBe(2);
    for (const [n, text] of readings.entries()) {
      for (const word of text.split(' ')) expect(word, 'a word of another document').toMatch(new RegExp(`-${String(n)}$`));
    }
  });

  it('keeps the engine from one picture of a document to the next', async () => {
    const { counts, start } = rememberingEngines();
    const read = createOcrEngines({ start, most: 1, pictureMs: 1000, idleMs: 1000 }).forDocument();
    for (const words of ['a', 'b', 'c']) await read(picture(words));
    expect(counts.started).toBe(1);
  });

  it('gives up on a picture that takes too long, and reads the next one', async () => {
    const { counts, start } = rememberingEngines();
    const read = createOcrEngines({ start, most: 1, pictureMs: 40, idleMs: 1000 }).forDocument();

    const [hung, next] = await Promise.allSettled([read(picture('hang')), read(picture('next'))]);

    expect(hung).toMatchObject({ status: 'rejected', reason: expect.any(OcrPageTimeoutError) as Error });
    expect(next).toMatchObject({ status: 'fulfilled', value: { text: 'next' } });
    expect(counts.most, 'the old engine stops before the new one starts').toBe(1);
  });

  it('goes on after an engine that breaks or does not start', async () => {
    const { start } = rememberingEngines();
    let starts = 0;
    const flaky = (): Promise<OcrEngine> => (++starts === 1 ? Promise.reject(new Error('no memory')) : start());
    const read = createOcrEngines({ start: flaky, most: 1, pictureMs: 1000, idleMs: 1000 }).forDocument();

    await expect(read(picture('a'))).rejects.toThrow('no memory');
    await expect(read(picture('broken'))).rejects.toThrow('not a picture');
    expect((await read(picture('b'))).text).toBe('b');
  });

  it('stops an engine that has no work', async () => {
    const { counts, start } = rememberingEngines();
    const read = createOcrEngines({ start, most: 1, pictureMs: 1000, idleMs: 10 }).forDocument();
    await read(picture('a'));
    await vi.waitFor(() => expect(counts.alive).toBe(0));
    expect((await read(picture('b'))).text).toBe('b');
  });

  it('waits for an idle engine to be gone before it starts another', async () => {
    const { counts, start } = rememberingEngines();
    const read = createOcrEngines({ start, most: 1, pictureMs: 1000, idleMs: 1 }).forDocument();
    for (let n = 0; n < 40; n += 1) {
      await read(picture('a'));
      await sleep(n % 5);
    }
    expect(counts.started).toBeGreaterThan(1);
    expect(counts.most).toBe(1);
  });
});
