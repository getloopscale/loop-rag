/** A page that OCR never finishes does not stop the rest of the document (#540). */
import { readFileSync } from 'node:fs';

import { afterEach, expect, it, vi } from 'vitest';

import { extractFile } from './extract-file.js';

const engine = vi.hoisted(() => ({ read: 0, started: 0, stopped: 0 }));
vi.mock('../../../../core/src/domain/loaders/tesseract-engine.js', () => ({
  startTesseract: () => {
    engine.started += 1;
    return Promise.resolve({
      read: () => {
        engine.read += 1;
        const page = String(engine.read);
        return page === '3' ? new Promise(() => undefined) : Promise.resolve({ text: `words of page ${page}`, confidence: 1 });
      },
      stop: () => Promise.resolve((engine.stopped += 1)),
    });
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('gives the text of the other pages and says that a part was not read', async () => {
  vi.stubEnv('LOOPRAG_OCR_MODELS', '');
  vi.stubEnv('LOOPRAG_OCR_PICTURE_SECONDS', '1');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const bytes = readFileSync(new URL('../../../tests/fixtures/fifty-scans.pdf', import.meta.url));

  const { content, metadata } = await extractFile({ bytes, mime: 'application/pdf', name: 'scans.pdf', mode: 'fast' });

  expect(content.match(/words of page \d+/g)).toHaveLength(49);
  expect(content).not.toMatch(/words of page 3\b/);
  expect(metadata).toMatchObject({ ocr_gap: true });
  expect(engine).toEqual({ read: 50, started: 2, stopped: 1 });
  expect(log.mock.calls.join('\n')).toContain('OCR stopped after 1000 ms');
}, 60_000);
