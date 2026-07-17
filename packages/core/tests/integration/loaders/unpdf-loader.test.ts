import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createUnpdfLoader } from '../../../src/domain/loaders/unpdf-loader.js';
import { extractPdfImages } from '../../../src/domain/loaders/pdf-images.js';
import { createOcrLoader } from '../../../src/domain/loaders/ocr-loader.js';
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

  // ROADMAP-v2 M3 (T3.1) — embedded images → OCR → content_type='image', appended
  // after the text pages. Uses injected fake seams so no real image decode is needed.
  it('emits an image chunk after text pages (fake extractImages + recognize)', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const loader = createUnpdfLoader({
      extractImages: () => Promise.resolve([Buffer.from('bmp-bytes')]),
      recognize: () => Promise.resolve('diagram text'),
    });
    const chunks = await collect(loader.load(buf));
    const text = chunks.filter((c) => c.meta.contentType === undefined);
    const image = chunks.filter((c) => c.meta.contentType === 'image');
    expect(text.length).toBeGreaterThanOrEqual(1); // existing text still emitted
    expect(image).toHaveLength(1);
    expect(image[0]?.text).toBe('diagram text');
    // chunkIndex stays monotonic across text + image chunks
    for (let i = 0; i < chunks.length; i++) expect(chunks[i]?.meta.chunkIndex).toBe(i);
  });

  it('a PDF with no images is byte-identical to text-only extraction (regression)', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const withSeam = await collect(
      createUnpdfLoader({ extractImages: () => Promise.resolve([]) }).load(buf),
    );
    const baseline = await collect(createUnpdfLoader().load(buf));
    // The seam-injected (empty images) run matches the default run's text chunks.
    expect(withSeam.map((c) => c.text)).toEqual(baseline.map((c) => c.text));
    expect(withSeam.every((c) => c.meta.contentType === undefined)).toBe(true);
  });

  it('drops a blank-OCR / failing-OCR image without failing the text path (EC-3)', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const blank = await collect(
      createUnpdfLoader({
        extractImages: () => Promise.resolve([Buffer.from('a')]),
        recognize: () => Promise.resolve('   '),
      }).load(buf),
    );
    expect(blank.every((c) => c.meta.contentType !== 'image')).toBe(true);
    const throws = await collect(
      createUnpdfLoader({
        extractImages: () => Promise.resolve([Buffer.from('a')]),
        recognize: () => Promise.reject(new Error('ocr failed')),
      }).load(buf),
    );
    expect(throws.some((c) => c.meta.contentType === undefined)).toBe(true); // text intact
    expect(throws.every((c) => c.meta.contentType !== 'image')).toBe(true);
  });

  it('M4 textOnly — skips embedded-image extraction entirely (fast tier)', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    let extractCalls = 0;
    const loader = createUnpdfLoader({
      textOnly: true,
      extractImages: () => {
        extractCalls++;
        return Promise.resolve([Buffer.from('img')]);
      },
      recognize: () => Promise.resolve('should not run'),
    });
    const chunks = await collect(loader.load(buf));
    expect(extractCalls).toBe(0); // the expensive extraction is never invoked
    expect(chunks.every((c) => c.meta.contentType === undefined)).toBe(true); // text only
    expect(chunks.length).toBeGreaterThanOrEqual(1); // text pages still emitted
  });

  it('bounds embedded images at maxImages (EC-1)', async () => {
    const buf = await readFile(fixturePath('pdf/sample.pdf'));
    const seen: number[] = [];
    const loader = createUnpdfLoader({
      extractImages: (_input, maxImages) => {
        seen.push(maxImages);
        return Promise.resolve(Array.from({ length: maxImages }, () => Buffer.from('img')));
      },
      recognize: () => Promise.resolve('x'),
      maxImages: 3,
    });
    const chunks = await collect(loader.load(buf));
    expect(seen[0]).toBe(3); // the bound is threaded to the extractor
    expect(chunks.filter((c) => c.meta.contentType === 'image')).toHaveLength(3);
  });
});

// #84 (TQ-M3-01) — the tests above drive the image-emission logic through an INJECTED
// `extractImages` seam; the DEFAULT unpdf binding (real `getDocumentProxy` + `extractImages`
// call shape, hand-written as `UnpdfModule`) was never exercised against a real
// PDF-with-embedded-image, so a drift in unpdf's API would fail only in production
// (silent degrade to text-only). These integration tests close that gap against a REAL
// image-embedded PDF fixture (`embedded-image.pdf`: 1 page, one extractable 1000×1300
// raster) with NO injected seams.
describe('UnpdfLoader — real unpdf embedded-image binding (#84 TQ-M3-01)', () => {
  it('extractPdfImages() drives the REAL unpdf binding → ≥1 valid BMP buffer (no seams)', async () => {
    const buf = await readFile(fixturePath('pdf/embedded-image.pdf'));
    // Default path: dynamic import('unpdf') → getDocumentProxy → extractImages → encodeBmp.
    // Proves the UnpdfModule interface matches unpdf's real API shape (else this throws or
    // returns []).
    const images = await extractPdfImages(buf, 4);
    expect(Array.isArray(images)).toBe(true);
    expect(images.length).toBeGreaterThanOrEqual(1);
    const first = images[0]!;
    expect(Buffer.isBuffer(first)).toBe(true);
    // encodeBmp output — BITMAPFILEHEADER magic 'BM' + a non-trivial pixel array.
    expect(first.subarray(0, 2).toString('ascii')).toBe('BM');
    expect(first.length).toBeGreaterThan(54); // header + at least one row of pixels
  });

  it('createUnpdfLoader() (no seams) emits ≥1 content_type=image chunk from a real image PDF', async () => {
    // Full default path incl. real tesseract OCR of the extracted image (~4s). The scanned
    // page carries visible text, so OCR is non-empty and the image chunk is emitted.
    const buf = await readFile(fixturePath('pdf/embedded-image.pdf'));
    const chunks = await collect(createUnpdfLoader().load(buf));
    const imageChunks = chunks.filter((c) => c.meta.contentType === 'image');
    expect(imageChunks.length).toBeGreaterThanOrEqual(1);
    expect(imageChunks[0]?.text.length).toBeGreaterThan(0);
  }, 60_000);
});

// #85 (TQ-M3-02) — encodeBmp's unit test proves SPEC-conformant bytes; the deterministic
// round-trip decode (pdf-images.test.ts) proves a standard decoder consumes the layout.
// This closes the load-bearing claim end-to-end: a REAL encodeBmp output (produced by the
// real extractPdfImages pipeline from the image PDF) is fed straight to the real tesseract
// OCR loader and must decode into READABLE text — a padding / bottom-up / BGR-swap bug
// would yield garbage OCR (no anchor-word match), not merely a non-empty string.
describe('encodeBmp output is decodable by real tesseract (#85 TQ-M3-02)', () => {
  it('a real encodeBmp buffer OCRs to readable text through createOcrLoader (no seams)', async () => {
    const buf = await readFile(fixturePath('pdf/embedded-image.pdf'));
    const bmps = await extractPdfImages(buf, 1); // real unpdf extract → encodeBmp
    expect(bmps.length).toBeGreaterThanOrEqual(1);
    const bmp = bmps[0]!;
    expect(bmp.subarray(0, 2).toString('ascii')).toBe('BM'); // it IS an encodeBmp output
    // Feed the BMP DIRECTLY to the real tesseract loader (isolates BMP→OCR).
    const chunks = await collect(createOcrLoader().load(bmp));
    const text = chunks.map((c) => c.text).join(' ');
    // The scanned page reads "…this scanned page is a raster image with no text layer".
    // Anchor words survive OCR noise; garbage from a bad layout would match none of them.
    expect(text).toMatch(/scanned|raster|page|image|text/i);
  }, 60_000);
});
