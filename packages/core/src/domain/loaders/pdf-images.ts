/**
 * PDF embedded-image extraction (ROADMAP-v2 M3, ADR D4/D5).
 *
 * The pictures are read from the operators of each page. `extractImages` of `unpdf` skips the black
 * and white ones, says nothing of their place, and its `renderPageAsImage` draws no picture in Node.
 * The pixels come raw, `{ data, width, height, channels }`. tesseract.js decodes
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

/** Minimal typed view of the unpdf function we call (dynamic import is untyped). */
interface UnpdfModule {
  getDocumentProxy: (data: Uint8Array) => Promise<{ numPages: number }>;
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

/** The part of the pdf.js page that is read here. The types of `unpdf` do not show the operators. */
interface PdfPage {
  getViewport: (options: { scale: number }) => { width: number; height: number; transform: Matrix };
  getOperatorList: () => Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
  objs: ObjectStore;
  commonObjs: ObjectStore;
}
interface ObjectStore {
  get: (key: string, done: (value: unknown) => void) => void;
}
interface PdfModule {
  getDocumentProxy: (data: Uint8Array) => Promise<{ numPages: number; getPage: (n: number) => Promise<PdfPage> }>;
  getResolvedPDFJS: () => Promise<{ OPS: Record<string, number> }>;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `inner` first, then `outer`. */
function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

/** A picture of a page. The matrix takes the unit square to its place on the page as it is shown. */
interface PlacedPicture {
  readonly source: unknown;
  readonly matrix: Matrix;
}

/** The pictures of a page and where they are, without their pixels. */
async function placedPictures(page: PdfPage, ops: Record<string, number>): Promise<PlacedPicture[]> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const found: PlacedPicture[] = [];
  const saved: Matrix[] = [];
  let matrix = page.getViewport({ scale: 1 }).transform;
  for (const [n, op] of fnArray.entries()) {
    const args = argsArray[n] ?? [];
    if (op === ops['save']) saved.push(matrix);
    else if (op === ops['restore'] || op === ops['paintFormXObjectEnd']) matrix = saved.pop() ?? matrix;
    else if (op === ops['transform']) matrix = multiply(matrix, args as unknown as Matrix);
    else if (op === ops['paintFormXObjectBegin']) {
      saved.push(matrix);
      matrix = multiply(matrix, (args[0] as Matrix | null) ?? IDENTITY);
    } else if (
      op === ops['paintImageXObject'] ||
      op === ops['paintInlineImageXObject'] ||
      op === ops['paintImageMaskXObject']
    ) {
      found.push({ source: args[0], matrix });
    }
  }
  return found;
}

/** The pixels of a picture. A black and white one has eight pixels in a byte, and gets one byte each. */
async function pixelsOf(page: PdfPage, source: unknown): Promise<RawImage | null> {
  const load = (key: string): Promise<unknown> =>
    new Promise((resolve) => {
      (key.startsWith('g_') ? page.commonObjs : page.objs).get(key, resolve);
    });
  let picture = (typeof source === 'string' ? await load(source) : source) as Partial<RawImage> | null;
  // The pixels of a mask can be stored apart from its size.
  const data: unknown = picture?.data;
  if (typeof data === 'string') picture = { ...picture, ...((await load(data)) as Partial<RawImage> | null) };
  if (!(picture?.data instanceof Uint8Array || picture?.data instanceof Uint8ClampedArray)) return null;
  const { width = 0, height = 0 } = picture;
  if (width <= 0 || height <= 0 || width * height > MAX_IMAGE_PIXELS) return null;

  const channels = picture.data.length / (width * height);
  if (channels === 1 || channels === 3 || channels === 4) return { data: picture.data, width, height, channels };
  const rowBytes = Math.ceil(width / 8);
  if (picture.data.length !== rowBytes * height) return null;
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = picture.data[y * rowBytes + (x >> 3)]!;
      gray[y * width + x] = byte & (0x80 >> (x & 7)) ? 255 : 0;
    }
  }
  return { data: gray, width, height, channels: 1 };
}

/** The highest resolution a page is drawn in. More makes OCR slower and not better. */
const MAX_DRAWN_DPI = 300;

/** Draws the pictures of a page where the page shows them: in strips, turned or in layers. */
function drawPage(width: number, height: number, pictures: readonly { image: RawImage; matrix: Matrix }[]): Buffer | null {
  const finest = Math.max(...pictures.map(({ image, matrix: [a, b] }) => image.width / Math.hypot(a, b)));
  const scale = Math.min(finest, MAX_DRAWN_DPI / 72, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)));
  const columns = Math.floor(width * scale);
  const rows = Math.floor(height * scale);
  if (!(columns > 0 && rows > 0)) return null;
  const drawn = new Uint8Array(columns * rows).fill(255);
  for (const { image, matrix } of pictures) {
    const [a, b, c, d, e, f] = matrix.map((value) => value * scale) as unknown as Matrix;
    const area = a * d - b * c;
    if (area === 0) continue;
    const xs = [e, e + a, e + c, e + a + c];
    const ys = [f, f + b, f + d, f + b + d];
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(rows, Math.max(...ys)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(columns, Math.max(...xs)); x++) {
        const across = (d * (x + 0.5 - e) - c * (y + 0.5 - f)) / area;
        const up = (a * (y + 0.5 - f) - b * (x + 0.5 - e)) / area;
        if (across < 0 || across >= 1 || up <= 0 || up > 1) continue;
        const { data, channels } = image;
        const at = (Math.floor((1 - up) * image.height) * image.width + Math.floor(across * image.width)) * channels;
        const shade = channels === 1 ? data[at]! : 0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!;
        const alpha = channels === 4 ? data[at + 3]! / 255 : 1;
        drawn[y * columns + x] = shade * alpha + drawn[y * columns + x]! * (1 - alpha);
      }
    }
  }
  return encodeBmp(drawn, columns, rows, 1);
}

/** SECURITY: how many times pictures may cover a page. A crafted file can paint one picture thousands of times. */
const MAX_PAINTED_AREAS = 10;

/** A page with fewer characters than this can be a scan, with a title or a page number as text. */
export const MAX_SCAN_CHARS = 300;
/** How much of a scanned page its pictures cover. A logo or a figure covers less. */
const MIN_SCAN_COVER = 0.5;

/** The pictures of an open PDF. Pages start at 1. */
export interface PdfPictures {
  /** Whether pictures cover most of the page. */
  isCovered: (page: number) => Promise<boolean>;
  /** The page as one picture, or `null` when its pictures cannot be read. */
  drawn: (page: number) => Promise<Buffer | null>;
  /** Each picture of the page apart, without the ones that cannot be read. */
  each: (page: number) => Promise<Buffer[]>;
}

export async function openPdfPictures(input: Buffer): Promise<PdfPictures> {
  const { getDocumentProxy, getResolvedPDFJS } = (await import('unpdf')) as unknown as PdfModule;
  const { OPS } = await getResolvedPDFJS();
  const pdf = await getDocumentProxy(new Uint8Array(input));

  async function read(number: number): Promise<{ image: RawImage; matrix: Matrix }[]> {
    const page = await pdf.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    const pictures: { image: RawImage; matrix: Matrix }[] = [];
    let room = MAX_PAINTED_AREAS * width * height;
    for (const { source, matrix } of await placedPictures(page, OPS)) {
      const [a, b, c, d] = matrix;
      room -= Math.abs(a * d - b * c);
      if (room < 0) break;
      const image = await pixelsOf(page, source);
      if (image !== null) pictures.push({ image, matrix });
    }
    return pictures;
  }

  return {
    async isCovered(number) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      const areas = (await placedPictures(page, OPS)).map(({ matrix: [a, b, c, d] }) => Math.abs(a * d - b * c));
      return areas.reduce((sum, area) => sum + area, 0) >= MIN_SCAN_COVER * width * height;
    },
    async drawn(number) {
      const { width, height } = (await pdf.getPage(number)).getViewport({ scale: 1 });
      const pictures = await read(number);
      return pictures.length === 0 ? null : drawPage(width, height, pictures);
    },
    async each(number) {
      return (await read(number)).map(({ image }) => rawImageToBmp(image)).filter((bmp) => bmp !== null);
    },
  };
}

/**
 * The scanned pages of a PDF: next to no text, and a picture over most of the page. `charsOf` gives
 * how much text a page has. It stops at `most` pages.
 */
export async function scannedPages(
  input: Buffer,
  charsOf: (page: number) => number,
  most = Number.POSITIVE_INFINITY,
): Promise<number[]> {
  const pages = Array.from({ length: await pdfPageCount(input) }, (_, n) => n + 1).filter((page) => charsOf(page) < MAX_SCAN_CHARS);
  if (pages.length === 0) return [];
  const pictures = await openPdfPictures(input);
  const scanned: number[] = [];
  for (const page of pages) {
    if (scanned.length >= most) break;
    if (await pictures.isCovered(page)) scanned.push(page);
  }
  return scanned;
}
