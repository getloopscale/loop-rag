import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createUnpdfLoader } from '../../../src/domain/loaders/unpdf-loader.js';
import { LoaderError } from '../../../src/domain/loaders/types.js';
import { collect } from '../_helpers/collect.js';
import { fixturePath } from '../_helpers/fixtures.js';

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

  // EC-7 (SHOULD TEST from edge-case-plan v1.1) + R1.2 T0.3 (F-tests-3): encrypted PDF throws LoaderError with cause + context preserved
  it('EC-7 throws LoaderError on encrypted PDF with cause + context preserved', async () => {
    const buf = await readFile(fixturePath('pdf/encrypted.pdf'));
    const promise = collect(createUnpdfLoader().load(buf));
    await expect(promise).rejects.toBeInstanceOf(LoaderError);
    await expect(promise).rejects.toMatchObject({
      cause: expect.anything(),
      context: { byteLength: buf.length },
    });
  });
});
