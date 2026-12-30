import { extractText, extractTextItems as unpdfExtractTextItems } from 'unpdf';

import { createOcrLoader } from './ocr-loader.js';
import { MAX_SCAN_CHARS, openPdfPictures, type PdfPictures } from './pdf-images.js';
import { type PdfTextItem, readingText, stripRunningHeaders } from './pdf-layout.js';
import { gridToMarkdown, reconstructTables } from './pdf-tables.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

/** Per-page extraction result: the reading-order text + any reconstructed tables (hi_res). */
interface PageContent {
  text: string;
  tables: { text: string; rows: string[][] }[];
}

export interface UnpdfLoaderOptions {
  /** The pictures of the PDF, page by page. Default: read from the operators. Injected in tests. */
  openPictures?: (input: Buffer) => Promise<PdfPictures>;
  /** Image buffer → OCR text. Default: the M0 tesseract OCR loader. Injected in tests. */
  recognize?: (image: Buffer) => Promise<string>;
  /** ROADMAP-v2 M4 — `fast` tier: skip embedded-image extraction + OCR entirely (text pages only),
   * matching the pre-M3 latency. Default `false` (full hi-res, the M3 behavior). */
  textOnly?: boolean;
  /** With `textOnly`: read the scanned pages with OCR. The other pictures are still skipped. */
  readScans?: boolean;
  /** Max pictures read per PDF (EC-1 resource bound). Default 50. */
  maxImages?: number;
  /** ROADMAP-v3 M1 — per-page positioned text items (coordinates) for the layout cleanup.
   * Default: unpdf `extractTextItems`. Injected in tests. When it throws, the loader falls
   * back to plain `extractText` (D3 — fail-soft, no regression). */
  extractTextItems?: (input: Uint8Array) => Promise<PdfTextItem[][]>;
}

/** Default: unpdf `extractTextItems` → per-page `PdfTextItem[]` (StructuredTextItem is structurally compatible). */
async function defaultExtractTextItems(input: Uint8Array): Promise<PdfTextItem[][]> {
  const { items } = await unpdfExtractTextItems(input);
  return items;
}

/** Default recognize: OCR a single image buffer via the M0 loader, joining its text. */
async function defaultRecognize(image: Buffer): Promise<string> {
  const ocr = createOcrLoader();
  let text = '';
  for await (const chunk of ocr.load(image)) text += chunk.text;
  return text;
}

/** A PDF whose pictures cannot be opened still gives its text. */
async function openOrWarn(
  openPictures: (input: Buffer) => Promise<PdfPictures>,
  input: Buffer,
  sourceUri: string,
): Promise<PdfPictures | undefined> {
  try {
    return await openPictures(input);
  } catch (err) {
    // eslint-disable-next-line no-console -- stderr warning; non-fatal degrade to text-only
    console.error(
      `[unpdf-loader] embedded-image extraction failed (${sourceUri}), degrading to text-only:`,
      err instanceof Error ? err.message : String(err),
    );
    return undefined;
  }
}

/**
 * PDF loader powered by `unpdf` (Mozilla pdfjs under the hood).
 *
 * Per plan r1-1-loaders v1.1 ADR D3: confirmed via blueprint Q9 — the only
 * candidate compatible with the Node ≥20 floor + ESM + runtime-agnostic + MIT.
 *
 * Behaviour:
 * - One yielded chunk per non-empty page.
 * - `pageNumber` is 1-indexed (aligned with UX/PDF convention).
 * - `chunkIndex` is monotonic across emitted chunks, NOT tied to `pageNumber`
 *   (so a whitespace-only page is skipped without leaving a hole in the index).
 * - Empty input (0 bytes) raises a LoaderError; this is a real fail-fast path
 *   because a 0-byte buffer is never a valid PDF.
 * - Encrypted / corrupted PDFs: `unpdf` throws, we rewrap in LoaderError with
 *   `cause` preserved (Unbreakable Rule 8).
 */
export function createUnpdfLoader(options: UnpdfLoaderOptions = {}): Loader<Buffer> {
  const openPictures = options.openPictures ?? openPdfPictures;
  const recognize = options.recognize ?? defaultRecognize;
  const textOnly = options.textOnly ?? false;
  const readScans = options.readScans ?? false;
  const maxImages = Math.max(0, options.maxImages ?? 50);
  const extractTextItems = options.extractTextItems ?? defaultExtractTextItems;

  /** The text of a picture. One that cannot be read gives none, and does not fail the document. */
  async function wordsOf(image: Buffer, sourceUri: string): Promise<string> {
    try {
      return (await recognize(image)).trim();
    } catch (err) {
      // eslint-disable-next-line no-console -- stderr warning; non-fatal best-effort drop
      console.error(
        `[unpdf-loader] embedded image OCR failed (${sourceUri}), skipping one image:`,
        err instanceof Error ? err.message : String(err),
      );
      return '';
    }
  }

  return {
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      if (input.length === 0) {
        throw new LoaderError('PDF input is empty (0 bytes)', undefined, {
          byteLength: 0,
        });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      // ROADMAP-v3 M1 — coordinate-aware path: positioned items → strip running
      // headers/footers (cross-page) → per-page multi-column reading order → text.
      // D3: a coordinate-extraction failure falls back to plain `extractText`
      // (fail-soft, no regression, observable) — never fails the text path here.
      let pageContents: PageContent[];
      try {
        const perPageItems = await extractTextItems(new Uint8Array(input));
        const stripped = stripRunningHeaders(perPageItems);
        pageContents = stripped.map((pageItems) => {
          // ROADMAP-v3 M4 tier-1 — hi_res reconstructs aligned tables (pure geometry, zero dep);
          // the fast tier skips it (unchanged behavior/latency).
          if (textOnly) return { text: readingText(pageItems), tables: [] };
          const tables = reconstructTables(pageItems);
          const tableItems = new Set(tables.flatMap((t) => t.items));
          const rest = pageItems.filter((it) => !tableItems.has(it));
          return {
            text: readingText(rest),
            tables: tables.map((t) => ({ text: gridToMarkdown(t.rows), rows: t.rows })),
          };
        });
      } catch (itemsErr) {
        // eslint-disable-next-line no-console -- stderr warning; non-fatal degrade to plain text
        console.error(
          `[unpdf-loader] coordinate extraction failed (${sourceUri}), falling back to extractText:`,
          itemsErr instanceof Error ? itemsErr.message : String(itemsErr),
        );
        let result: { text: string | string[]; totalPages: number };
        try {
          result = await extractText(new Uint8Array(input));
        } catch (err) {
          throw new LoaderError('unpdf extractText failed', err, {
            byteLength: input.length,
          });
        }
        const pages = Array.isArray(result.text) ? result.text : [result.text];
        pageContents = pages.map((t) => ({ text: t, tables: [] }));
      }
      const pictures = textOnly && !readScans ? undefined : await openOrWarn(openPictures, input, sourceUri);
      let picturesLeft = maxImages;
      /** A scanned page is read as one picture, as the reader sees it. Of another page, each picture is. */
      const imagesOf = async (page: number, chars: number): Promise<Buffer[]> => {
        if (pictures === undefined || picturesLeft === 0) return [];
        try {
          if (chars < MAX_SCAN_CHARS && (await pictures.isCovered(page))) {
            const image = await pictures.drawn(page);
            return image === null ? [] : [image];
          }
          return textOnly ? [] : await pictures.each(page);
        } catch (err) {
          // eslint-disable-next-line no-console -- stderr warning; the text of the page stays
          console.error(
            `[unpdf-loader] cannot read the pictures of page ${String(page)} (${sourceUri}):`,
            err instanceof Error ? err.message : String(err),
          );
          return [];
        }
      };
      let chunkIndex = 0;
      for (let i = 0; i < pageContents.length; i++) {
        const pc = pageContents[i]!;
        const text = pc.text.trim();
        if (text.length > 0) {
          yield { text, meta: { sourceUri, chunkIndex, pageNumber: i + 1 } };
          chunkIndex++;
        }
        // Reconstructed tables (hi_res) as content_type='table' chunks (markdown + grid).
        for (const tbl of pc.tables) {
          yield {
            text: tbl.text,
            meta: { sourceUri, chunkIndex, pageNumber: i + 1, contentType: 'table', table: { rows: tbl.rows } },
          };
          chunkIndex++;
        }
        const chars = pc.tables.reduce((sum, table) => sum + table.text.length, text.length);
        for (const image of (await imagesOf(i + 1, chars)).slice(0, picturesLeft)) {
          picturesLeft--;
          const words = await wordsOf(image, sourceUri);
          if (words.length === 0) continue;
          yield { text: words, meta: { sourceUri, chunkIndex, pageNumber: i + 1, contentType: 'image' } };
          chunkIndex++;
        }
      }
    },
  };
}
