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
import type { ChunkedFragment } from '../../../src/domain/chunkers/types.js';
import { createOfficeLoader } from '../../../src/domain/loaders/office-loader.js';
import { withOutline } from '../../../src/domain/pipeline/_internal/outline.js';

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

  // 400 rows of two date columns and a rate, and a second sheet with the same columns.
  it.each(['formats.xlsx', 'formats-1904.xlsx'])('reads dates and percentages as a person sees them (%s)', async (name) => {
    const text = await extract(fixture(name));
    expect(text).toContain('Client: Client 0 | Start: 2025-03-14 | Signed at: 2025-03-14 09:30:00 | Rate: 12.5% | Fee: 1234.5 | Code: 45730');
    expect(text).toContain('Client: Client 1 | Start: 2025-03-14 | Signed at: 2025-03-14 09:30:00 | Rate: 25%');
    expect(text).toContain('Client: Bia | Start: 2024-02-29 | Rate: 7%');
  });

  it('keeps the currency and the unit of a number', async () => {
    const text = await extract(fixture('units.xlsx'));
    expect(text).toContain('Fee: R$ 1234.5 | Price: € 10 | Weight: 2.5 kg | Cost: $ -7 | Sales: 1234500');
  });

  it.each([true, false])('gives every passage of a sheet the name of its sheet (textOnly: %s)', async (textOnly) => {
    const chunker = createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() });
    const cut: ChunkedFragment[] = [];
    for await (const c of chunker.chunk(createOfficeLoader({ textOnly }).load(fixture('formats.xlsx')))) cut.push(c);
    const passages = withOutline(cut, 'clients.xlsx');
    expect(passages.length).toBeGreaterThan(5);
    for (const { text, meta } of passages) {
      expect(`${(meta.headingPath ?? []).join(' > ')}\n${text}`).toContain(text.includes('Bia') ? 'Contracts 2024' : 'Contracts 2025');
    }
  });

  it('keeps the notes of the speaker with their slide', async () => {
    expect(await extract(fixture('speaker-notes.pptx'))).toMatch(/Three cities\n+Speaker notes: Say that Recife opens in May\./);
  });

  it('keeps the footnotes, the header and the footer of a document', async () => {
    const text = await extract(fixture('notes.docx'));
    expect(text).toMatch(/Second paragraph with a note\.\n+Note: Except in leap years\./);
    expect(text).toContain('Header: Contract 118, confidential');
    expect(text).toContain('Footer: Page footer of ACME');
  });

  it('says which sheets and slides are hidden', async () => {
    const sheets = await extract(fixture('hidden-sheets.xlsx'));
    expect(sheets).toMatch(/^## Prices\n/);
    expect(sheets).toContain('## Rates (hidden)\n');
    expect(sheets).toContain('## Codes (hidden)\n');
    expect(await extract(fixture('speaker-notes.pptx'))).toMatch(/\n\(Hidden slide\)\n+Costs/);
  });

  it('keeps a comment with its author and what it is about', async () => {
    expect(await extract(fixture('hidden-sheets.xlsx'))).toContain('Comment by Ana on "Pen | 2 | 10": Goes to 3 in May');
    expect(await extract(fixture('notes.docx'))).toContain('Comment by Ana on "The fee is due in May.": Ana asked to move it to June.');
  });

  it.each(['picture.docx', 'picture.pptx'])('reads the picture of %s, and the fast tier leaves it out', async (name) => {
    const passages: { text: string; contentType?: string }[] = [];
    for await (const { text, meta } of createOfficeLoader().load(fixture(name))) {
      passages.push({ text, ...(meta.contentType === undefined ? {} : { contentType: meta.contentType }) });
    }
    const pictures = passages.filter((passage) => passage.contentType === 'image');
    expect(pictures).toHaveLength(1);
    expect(pictures[0]!.text).toMatch(/Warehouse opening hours\s+Monday to Friday from 7:30 to 18:45/);
    for await (const { text } of createOfficeLoader({ textOnly: true }).load(fixture(name))) expect(text).not.toContain('Monday');
  }, 60_000);
});
