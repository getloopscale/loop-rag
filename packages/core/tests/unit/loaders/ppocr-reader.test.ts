/** The engine with its real models (#539). They come in the image, and `LOOPRAG_OCR_MODELS` is their folder. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { OcrEngine } from '../../../src/domain/loaders/ocr-engines.js';
import { encodeBmp } from '../../../src/domain/loaders/pdf-images.js';
import { startPpocr } from '../../../src/domain/loaders/ppocr-reader.js';

const fixture = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`fixtures/${name}`, import.meta.url)));
const PAGE = fixture('three-languages.png');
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

  it('reads a page in the format that the PDF loader gives', { timeout: 120_000 }, async () => {
    const { data, info } = await sharp(PAGE).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect((await engine.read(encodeBmp(data, info.width, info.height, info.channels as 3))).text).toBe(TEXT);
  });

  it('reads a dark photo of a crooked page on its side', { timeout: 120_000 }, async () => {
    const { text } = await engine.read(fixture('notice-photo.jpg'));
    expect(text).toContain('A manutenção do elevador começa na segunda-feira e\ntermina na quinta.');
    expect(text).toContain('A próxima inspeção está marcada para março.');
  });

  it('reads small letters on a large scan, whose lines are lost when the page is reduced', { timeout: 120_000 }, async () => {
    const rows = Array.from({ length: 20 }, (_, n) => `Clause ${String(100 + n)} The tenant keeps the garden, the gate and the two garages in good order.`);
    const text = rows.map((row, n) => `<text x="300" y="${String(400 + n * 20)}" font-family="DejaVu Serif" font-size="14">${row}</text>`);
    const scan = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2824" height="4268"><rect width="100%" height="100%" fill="#ddd"/>${text.join('')}</svg>`)).png().toBuffer();
    const read = (await engine.read(scan)).text.split('\n');
    expect(rows.filter((row) => read.includes(row)).length).toBeGreaterThanOrEqual(10); // none, when the page is read as small as it is searched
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
