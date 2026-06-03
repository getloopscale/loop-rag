import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createUnpdfLoader } from '../../../src/loaders/unpdf-loader.js';
import { LoaderError } from '../../../src/loaders/types.js';
import type { LoadedChunk } from '../../../src/loaders/types.js';
import { fixturePath } from '../_helpers/fixtures.js';

async function collect(iter: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('UnpdfLoader (T1.2)', () => {
  it('loads pdf fixture into >= 1 chunks', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const chunks = await collect(createUnpdfLoader().load(buf));
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('each emitted chunk has pageNumber >= 1 and chunkIndex monotonically increasing', async () => {
    const buf = await readFile(fixturePath('pdf/two-pages.pdf'));
    const chunks = await collect(createUnpdfLoader().load(buf));
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i]?.meta.pageNumber).toBeGreaterThanOrEqual(1);
      expect(chunks[i]?.meta.chunkIndex).toBe(i);
    }
    expect(chunks[0]?.meta.pageNumber).toBe(1);
    expect(chunks[1]?.meta.pageNumber).toBe(2);
  });

  it('empty Buffer throws LoaderError (fail-fast)', async () => {
    await expect(collect(createUnpdfLoader().load(Buffer.alloc(0)))).rejects.toBeInstanceOf(
      LoaderError,
    );
  });

  it('opts.sourceUri overrides default', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const chunks = await collect(
      createUnpdfLoader().load(buf, { sourceUri: 'file:///tmp/x.pdf' }),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('file:///tmp/x.pdf');
  });

  // EC-6 (SHOULD TEST from edge-case-plan v1.1): whitespace page skipped, pageNumber advances
  it('EC-6 skips whitespace page but advances pageNumber', async () => {
    const buf = await readFile(fixturePath('pdf/whitespace-page-1.pdf'));
    const chunks = await collect(createUnpdfLoader().load(buf));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.meta.pageNumber).toBe(2);
    expect(chunks[0]?.meta.chunkIndex).toBe(0);
  });

  // EC-7 (SHOULD TEST from edge-case-plan v1.1): encrypted PDF throws LoaderError with cause
  it('EC-7 throws LoaderError on encrypted PDF with cause preserved', async () => {
    const buf = await readFile(fixturePath('pdf/encrypted.pdf'));
    let caught: unknown = null;
    try {
      await collect(createUnpdfLoader().load(buf));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LoaderError);
    expect((caught as LoaderError).cause).toBeDefined();
    expect((caught as LoaderError).context?.byteLength).toBe(buf.length);
  });
});
