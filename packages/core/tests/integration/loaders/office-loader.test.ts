/**
 * M8 — REAL integration test for the office loader: the DEFAULT path (no
 * injected seam) runs the actual `officeparser` against committed minimal
 * real OOXML fixtures (sample.docx / sample.xlsx, generated via stdlib
 * zipfile — see fixtures/). Proves genuine extraction (EC-2), not just the
 * injected-seam logic. officeparser is pure (no network), so this is a
 * deterministic CI test.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '../../../src/domain/chunkers/index.js';
import { createOfficeLoader } from '../../../src/domain/loaders/office-loader.js';

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

async function extract(buf: Buffer): Promise<string> {
  const loader = createOfficeLoader();
  const parts: string[] = [];
  for await (const c of loader.load(buf)) parts.push(c.text);
  return parts.join('\n');
}

describe('office loader (real officeparser)', () => {
  it('extracts the sentinel from a real .docx', async () => {
    const text = await extract(fixture('sample.docx'));
    expect(text).toContain('LOOPRAG_FIXTURE_OK');
  });

  it('extracts the sentinel from a real .xlsx', async () => {
    const text = await extract(fixture('sample.xlsx'));
    expect(text).toContain('LOOPRAG_FIXTURE_OK');
  });

  it('extracts the sentinel from a real .pptx', async () => {
    const text = await extract(fixture('sample.pptx'));
    expect(text).toContain('LOOPRAG_FIXTURE_OK');
  });

  // 3,000 rows of Product, City, Price and Stock. Every second City is empty.
  it.each([true, false])('says what each value of a long sheet is, in every passage (textOnly: %s)', async (textOnly) => {
    const chunker = createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() });
    const passages: string[] = [];
    for await (const c of chunker.chunk(createOfficeLoader({ textOnly }).load(fixture('empty-cells.xlsx')))) passages.push(c.text);
    const all = passages.join('\n');
    expect(all).toContain('Product: Item 1 | Price: 1.5 | Stock: 2');
    expect(all).toContain('Product: Item 2998 | City: Recife | Price: 2998.5 | Stock: 5996');
    expect(passages.length).toBeGreaterThan(10);
    for (const passage of passages) expect(passage).toMatch(/Product: Item \d+ \| (City: Recife \| )?Price: [\d.]+/);
  });

  it('marks the empty cell of a real .docx table in the fast tier', async () => {
    const parts: string[] = [];
    for await (const c of createOfficeLoader({ textOnly: true }).load(fixture('empty-cell.docx'))) parts.push(c.text);
    expect(parts.join('\n')).toContain('Basic |  | 120');
  });
});
