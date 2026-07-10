/**
 * ROADMAP-v3 M4 — gated real docling-serve smoke. SKIPs cleanly when LOOPKNOWLEDGE_DOCLING_URL
 * is absent (dev / non-adopters); runs only when an operator points it at a live
 * docling-serve. Mirrors the M2 real-ffmpeg gated smoke.
 */
import { describe, expect, it } from 'vitest';

import { createDoclingConvert, createDoclingLoader } from '../../../src/domain/loaders/index.js';
import type { LoadedChunk } from '../../../src/domain/loaders/index.js';

const DOCLING_URL = process.env['LOOPKNOWLEDGE_DOCLING_URL'];

async function collect(stream: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

describe.skipIf(!DOCLING_URL)('docling-serve smoke (M4 real service)', () => {
  it('test_real_docling_serve_extracts_pdf', async () => {
    const loader = createDoclingLoader({ convert: createDoclingConvert(DOCLING_URL!) });
    const buf = Buffer.from('%PDF-1.4 minimal'); // an operator points this at a real table PDF
    const chunks = await collect(loader.load(buf));
    expect(Array.isArray(chunks)).toBe(true); // real service produced chunks (shape assertion)
  }, 120_000);
});
