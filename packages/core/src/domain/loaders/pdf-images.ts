/**
 * PDF embedded-image extraction (ROADMAP-v2 M3, ADR D4/D5).
 *
 * `unpdf` (already declared) exposes `extractImages(pdf, pageNumber)` returning
 * RAW pixel objects `{ data, width, height, channels }`. tesseract.js decodes
 * encoded images (PNG/JPEG/BMP), not raw pixel buffers, so each raw image is
 * encoded to an uncompressed 24-bit **BMP** using ONLY Node stdlib `Buffer` —
 * zero new dependency (the heavy native `sharp` that unpdf's docs use is
 * rejected on the same grounds as M2's `ffmpeg-static`; `bmp-js`/`pngjs` are
 * undeclared phantom deps). The BMP buffers flow into the existing M0 OCR loader.
 *
 * PDF **tables** are deferred (ADR D5) — only images + text ship for PDF in M3.
 */

/**
 * Encode a raw pixel buffer (RGBA / RGB / grayscale) to an uncompressed 24-bit
 * BMP (bottom-up, BGR, 4-byte row padding). tesseract.js/leptonica decodes BMP.
 */
export function encodeBmp(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  channels: 1 | 3 | 4,
): Buffer {
  const rowSize = width * 3;
  const padding = (4 - (rowSize % 4)) % 4;
  const pixelArraySize = (rowSize + padding) * height;
  const fileSize = 54 + pixelArraySize;
  const buf = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER (14 bytes)
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(0, 6); // reserved
  buf.writeUInt32LE(54, 10); // pixel data offset

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive → bottom-up rows
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // bits per pixel
  buf.writeUInt32LE(0, 30); // BI_RGB (no compression)
  buf.writeUInt32LE(pixelArraySize, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI horizontal (pixels/metre)
  buf.writeInt32LE(2835, 42); // 72 DPI vertical
  buf.writeUInt32LE(0, 46); // colors used
  buf.writeUInt32LE(0, 50); // important colors

  let offset = 54;
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      let r: number;
      let g: number;
      let b: number;
      if (channels === 1) {
        const v = data[y * width + x] ?? 0;
        r = v;
        g = v;
        b = v;
      } else {
        const idx = (y * width + x) * channels;
        r = data[idx] ?? 0;
        g = data[idx + 1] ?? 0;
        b = data[idx + 2] ?? 0;
      }
      buf[offset] = b;
      buf[offset + 1] = g;
      buf[offset + 2] = r;
      offset += 3;
    }
    offset += padding;
  }
  return buf;
}

/** Structural view of unpdf's `ExtractedImageObject` (type-only coupling). */
interface RawImage {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  channels: 1 | 3 | 4;
}

/**
 * SECURITY — hard cap on total pixels per embedded image before encodeBmp
 * allocates `width*height*3` bytes. A malformed PDF can declare a gigapixel
 * image; without this bound a single upload could allocate multiple GB and OOM
 * the worker (the M2 video path caps frame resolution for the same reason —
 * `ffmpeg-frame-sampler.ts` `maxDimension`). 25 MP ≈ a 5000×5000 image → ~75 MB
 * BMP, comfortably above any real document image, far below a memory bomb.
 */
const MAX_IMAGE_PIXELS = 25_000_000;

/**
 * Encode a raw embedded image to a BMP buffer, applying the decode-bomb pixel cap.
 * Returns `null` when the image is degenerate (empty) or exceeds `MAX_IMAGE_PIXELS`
 * — the caller skips it (best-effort). Pure + testable (no unpdf).
 */
export function rawImageToBmp(img: RawImage): Buffer | null {
  if (
    img.width <= 0 ||
    img.height <= 0 ||
    img.data.length === 0 ||
    img.width * img.height > MAX_IMAGE_PIXELS
  ) {
    return null;
  }
  return encodeBmp(img.data, img.width, img.height, img.channels);
}

/** Minimal typed view of the two unpdf functions we call (dynamic import is untyped). */
interface UnpdfModule {
  getDocumentProxy: (data: Uint8Array) => Promise<{ numPages: number }>;
  extractImages: (pdf: { numPages: number }, page: number) => Promise<RawImage[]>;
}

/** DI seam for the unpdf page-count proxy — injectable so callers can unit-test without a real PDF. */
export type PdfProxyLoader = (data: Uint8Array) => Promise<{ numPages: number }>;

/**
 * Page count of a PDF via `unpdf.getDocumentProxy`. Reused by ocr-gap detection to
 * compute chars-per-page. `unpdf` is a core-only dependency, so this lives in core and
 * is exported for the api layer. The proxy is injectable (test seam); production omits it.
 */
export async function pdfPageCount(input: Buffer, getProxy?: PdfProxyLoader): Promise<number> {
  const gp =
    getProxy ??
    (async (data: Uint8Array) => {
      const { getDocumentProxy } = (await import('unpdf')) as unknown as UnpdfModule;
      return getDocumentProxy(data);
    });
  const pdf = await gp(new Uint8Array(input));
  return pdf.numPages;
}

/**
 * Extract every embedded image from a PDF (all pages) as BMP buffers, bounded at
 * `maxImages`. Default path uses `unpdf.getDocumentProxy` + `unpdf.extractImages`.
 * A per-image failure is skipped (best-effort); the whole call never throws for a
 * single bad image.
 */
export async function extractPdfImages(input: Buffer, maxImages: number): Promise<Buffer[]> {
  if (maxImages <= 0) return [];
  const { getDocumentProxy, extractImages } = (await import('unpdf')) as unknown as UnpdfModule;
  const pdf = await getDocumentProxy(new Uint8Array(input));
  const out: Buffer[] = [];
  for (let page = 1; page <= pdf.numPages && out.length < maxImages; page++) {
    let images: RawImage[];
    try {
      images = await extractImages(pdf, page);
    } catch {
      continue; // a page with no/undecodable images is skipped
    }
    for (const img of images) {
      if (out.length >= maxImages) break;
      try {
        // rawImageToBmp applies the decode-bomb pixel cap BEFORE allocating.
        const bmp = rawImageToBmp(img);
        if (bmp !== null) out.push(bmp);
      } catch {
        // best-effort: skip a malformed image
      }
    }
  }
  return out;
}
