import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ used: '', confidence: 1, text: 'some words' }));
const fake = vi.hoisted(() => (name: string) => () => {
  engine.used = name;
  return Promise.resolve({ read: () => Promise.resolve({ text: engine.text, confidence: engine.confidence }), stop: () => Promise.resolve() });
});
vi.mock('./tesseract-engine.js', () => ({ startTesseract: fake('tesseract') }));
vi.mock('./ppocr-reader.js', () => ({ startPpocr: fake('pp-ocrv6') }));

let folder = '';
let logged: string[];

beforeEach(() => {
  vi.resetModules();
  logged = [];
  engine.text = 'some words';
  vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
  folder = mkdtempSync(join(tmpdir(), 'ocr-models-'));
  for (const model of ['det_small', 'rec_tiny', 'rec_small']) writeFileSync(join(folder, `PP-OCRv6_${model}.onnx`), '');
});
afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function read(models: string, confidence: number): Promise<string> {
  vi.stubEnv('LOOPRAG_OCR_MODELS', models);
  engine.confidence = confidence;
  const { pictureReader } = await import('./picture-reader.js');
  return pictureReader('scan.pdf')(Buffer.from('a picture'));
}

it('reads with PP-OCRv6 when its models are there, and says so with the confidence', async () => {
  expect(await read(folder, 0.97)).toBe('some words');
  expect(engine.used).toBe('pp-ocrv6');
  expect(logged.join('\n')).toContain('engine=pp-ocrv6 confidence=0.97');
});

it('reads with Tesseract without the models, also what it is not sure of', async () => {
  expect(await read('', 0.4)).toBe('some words');
  expect(engine.used).toBe('tesseract');
  expect(logged.join('\n')).toContain('engine=tesseract confidence=0.40');
});

it('gives no text for a picture that PP-OCRv6 is not sure of', async () => {
  expect(await read(folder, 0.4)).toBe('');
  expect(logged.join('\n')).toContain('left out');
});

it.each([
  ['O', ''],
  ['O\n7', ''],
  ['·- |', ''],
  ['出', ''],
  ['Bus', 'Bus'],
  ['출구', '출구'],
])('takes %j in a picture for %j', async (seen, text) => {
  engine.text = seen;
  expect(await read(folder, 0.97)).toBe(text);
  expect(logged.join('\n').includes('left out: too few characters')).toBe(text === '');
});

it('stops the worker at its start when a model is missing', async () => {
  rmSync(join(folder, 'PP-OCRv6_rec_tiny.onnx'));
  vi.stubEnv('LOOPRAG_OCR_MODELS', folder);
  const { ocrEngineLimit } = await import('./picture-reader.js');
  expect(() => ocrEngineLimit()).toThrow('PP-OCRv6_rec_tiny.onnx does not exist');
});
