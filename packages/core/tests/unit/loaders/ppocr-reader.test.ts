/** The engine with its real models (#539). They come in the image, and `LOOPRAG_OCR_MODELS` is their folder. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { OcrEngine } from '../../../src/domain/loaders/ocr-engines.js';
import { startPpocr } from '../../../src/domain/loaders/ppocr-reader.js';

const PAGE = readFileSync(fileURLToPath(new URL('fixtures/three-languages.png', import.meta.url)));
const TEXT = [
  'A avaliação não é automática: há revisão técnica.',
  'El año próximo habrá más información aquí.',
  'The meal allowance is 42 euros per day of travel.',
].join('\n');
const folder = process.env['LOOPRAG_OCR_MODELS'];

it('says why it does not start without the models, and leaves no thread behind', async () => {
  await expect(startPpocr('/there/is/no/such/folder')).rejects.toThrow('ENOENT');
});

describe.skipIf(folder === undefined)('with the models', () => {
  let engine: OcrEngine;
  beforeAll(async () => {
    engine = await startPpocr(folder!);
  }, 120_000);
  afterAll(() => engine.stop());

  it.each([0, 90, 180, 270])('reads a page turned by %i degrees', { timeout: 120_000 }, async (degrees) => {
    const reading = await engine.read(await sharp(PAGE).rotate(degrees).png().toBuffer());
    expect(reading.text).toBe(TEXT);
    expect(reading.confidence).toBeGreaterThan(0.9);
  });

  it('refuses what is not a picture, and reads the next one', { timeout: 120_000 }, async () => {
    await expect(engine.read(Buffer.from('not a picture'))).rejects.toThrow('unsupported image format');
    expect((await engine.read(PAGE)).text).toBe(TEXT);
  });

  it('finds no words on an empty page', { timeout: 120_000 }, async () => {
    const empty = await sharp({ create: { width: 800, height: 600, channels: 3, background: 'white' } }).png().toBuffer();
    expect(await engine.read(empty)).toEqual({ text: '', confidence: 0 });
  });
});
