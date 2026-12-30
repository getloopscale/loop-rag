/** What the worker gets of an uploaded file: the kinds of its passages, and where each page starts. */
import { readFileSync } from 'node:fs';

import { createReplayLoader } from 'looprag-core/loaders';
import { describe, expect, it } from 'vitest';

import { makePdf, proseLines } from '../../../tests/support/pdf.js';

import { extractFile } from './extract-file.js';

const TABLE = [['Name', 'Age'], ['Alice', '30'], ['Bob', '25'], ['Carol', '41']];

describe('extractFile', () => {
  it('keeps a table of a PDF apart, as the worker reads it', async () => {
    const bytes = makePdf([proseLines('travel'), TABLE]);
    const { metadata } = await extractFile({ bytes, mime: 'application/pdf', name: 'a.pdf', mode: 'hi_res' });
    const kinds: (string | undefined)[] = [];
    for await (const { meta } of createReplayLoader().load(Buffer.from(metadata.loaded_chunks!))) kinds.push(meta.contentType);
    expect(kinds).toEqual([undefined, 'table']);
  });

  it.each(['fast', 'hi_res'])('says where each page of a PDF starts (%s)', async (mode) => {
    const bytes = makePdf(['travel', 'refund', 'laptop'].map((about) => proseLines(about)));
    const { content, metadata } = await extractFile({ bytes, mime: 'application/pdf', name: 'a.pdf', mode });
    expect(metadata.page_starts?.map(([, page]) => page)).toEqual([1, 2, 3]);
    expect(metadata.page_starts?.map(([offset]) => content.slice(offset, offset + 22))).toEqual(
      ['travel', 'refund', 'laptop'].map((about) => `The ${about} rule number`),
    );
  });

  it('says nothing of pages for a file without them', async () => {
    const { metadata } = await extractFile({ bytes: Buffer.from('text'), mime: 'text/plain', name: 'a.txt', mode: 'fast' });
    expect(metadata).not.toHaveProperty('page_starts');
  });

  // Six pages, and 2, 3 and 4 are scans. The text of the others is far above the average of a scan.
  it.each(['fast', 'hi_res'])('reads the scanned pages of a PDF with text (%s)', { timeout: 60_000 }, async (mode) => {
    const bytes = readFileSync(new URL('../../../../core/tests/integration/loaders/fixtures/pdf/mixed-scans.pdf', import.meta.url));
    const { content, metadata } = await extractFile({ bytes, mime: 'application/pdf', name: 'a.pdf', mode });
    expect(metadata.page_starts?.map(([, page]) => page)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(content.slice(metadata.page_starts![1]![0])).toMatch(/^The signed annex names Ada Lovelace/);
    expect(content).toContain('The warranty starts on the day');
    expect(metadata.ocr_gap).toBeUndefined();
  });

  it.each(['fast', 'hi_res'])('says that one page of a PDF with text could not be read (%s)', { timeout: 60_000 }, async (mode) => {
    const photo = readFileSync(new URL('../../../tests/fixtures/text-and-photo.pdf', import.meta.url));
    const { metadata } = await extractFile({ bytes: photo, mime: 'application/pdf', name: 'a.pdf', mode });
    expect(metadata.ocr_gap).toBe(true);
    expect(metadata.page_starts?.map(([, page]) => page)).toEqual([1, 2]);
  });
});
