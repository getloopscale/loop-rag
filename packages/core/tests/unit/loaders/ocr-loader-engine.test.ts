// The real OCR engine, without the seam of `ocr-loader.test.ts`: what it reads, and what an image
// that cannot be read does to the process.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOcrLoader } from '../../../src/domain/loaders/ocr-loader.js';

const image = readFileSync(new URL('./fixtures/three-languages.png', import.meta.url));

async function read(input: Buffer): Promise<string> {
  let text = '';
  for await (const chunk of createOcrLoader().load(input)) text += chunk.text;
  return text;
}

describe('the OCR engine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads Portuguese, Spanish and English with their accents', async () => {
    const text = await read(image);
    expect(text).toContain('A avaliação não é automática: há revisão técnica.');
    expect(text).toContain('El año próximo habrá más información aquí.');
    expect(text).toContain('The meal allowance is 42 euros per day of travel.');
  }, 60_000);

  it.each([
    ['is not an image', Buffer.from('this is not an image')],
    ['is cut in the middle', image.subarray(0, 1_000)],
  ])('keeps the process running when the file %s', async (_reason, input) => {
    const warning = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const uncaught = vi.fn();
    process.on('uncaughtException', uncaught);
    try {
      expect(await read(input)).toBe('');
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      process.off('uncaughtException', uncaught);
    }
    expect(uncaught).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalled();
  }, 60_000);
});
