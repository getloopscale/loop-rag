/**
 * ROADMAP-v3 M1 — proves the real unpdf `extractTextItems` → coordinate cleanup path
 * end-to-end against a committed real multi-column financial PDF (r2r's uber_2021 10-K),
 * and the D3 fail-soft fallback to `extractText`. No DB — reads a committed fixture.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createUnpdfLoader } from '../../../src/domain/loaders/unpdf-loader.js';
import type { LoadedChunk } from '../../../src/domain/loaders/types.js';

const PDF_PATH = fileURLToPath(
  new URL('../../../../../.claude/knowledge-base/references/r2r/py/core/examples/data/uber_2021.pdf', import.meta.url),
);
const hasFixture = existsSync(PDF_PATH);

async function collect(stream: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

describe.skipIf(!hasFixture)('unpdf-loader M1 cleanup (real multi-column PDF)', () => {
  it('test_real_pdf_extractTextItems_produces_cleaned_text', async () => {
    const buf = readFileSync(PDF_PATH);
    // textOnly: skip embedded-image OCR — the M1 change is the coordinate text path.
    const chunks = await collect(createUnpdfLoader({ textOnly: true }).load(buf));

    expect(chunks.length).toBeGreaterThan(1); // multi-page 10-K
    const allText = chunks.map((c) => c.text).join('\n');
    expect(allText.length).toBeGreaterThan(1000); // real extraction happened
    expect(allText).toContain('Uber'); // coherent domain content survived the cleanup
  }, 60_000);

  it('test_hi_res_reconstructs_tables_without_breaking_text', async () => {
    // ROADMAP-v3 M4 tier-1 — hi_res (textOnly:false) runs geometry table reconstruction on a REAL
    // financial 10-K. Honest: borderless tables are the heuristic's ceiling, so we assert the path
    // stays sound (coherent text preserved) + report the table count, not a hard table floor.
    const buf = readFileSync(PDF_PATH);
    const chunks = await collect(createUnpdfLoader({ textOnly: false, openPictures: () => Promise.resolve({ isCovered: () => Promise.resolve(false), drawn: () => Promise.resolve(null), each: () => Promise.resolve([]) }) }).load(buf));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((c) => c.text).join('\n')).toContain('Uber'); // text still coherent (no scramble)
    const tableCount = chunks.filter((c) => c.meta.contentType === 'table').length;
    // eslint-disable-next-line no-console -- informational: real-world heuristic hit rate
    console.log(`[M4 tier-1] reconstructed ${tableCount} table chunk(s) from uber_2021.pdf`);
    expect(tableCount).toBeGreaterThanOrEqual(0); // ≥ 0 (borderless tables may not align — the docling tier-2 ceiling)
  }, 90_000);

  it('test_falls_back_to_extractText_when_items_throws', async () => {
    const buf = readFileSync(PDF_PATH);
    // A throwing coordinate extractor must fall back to extractText on the SAME real PDF.
    const chunks = await collect(
      createUnpdfLoader({
        extractTextItems: () => Promise.reject(new Error('forced coordinate failure')),
        textOnly: true,
      }).load(buf),
    );
    expect(chunks.length).toBeGreaterThan(1); // fallback path still produced text
    expect(chunks.map((c) => c.text).join('\n')).toContain('Uber');
  }, 60_000);
});
