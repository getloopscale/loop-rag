/**
 * Native PDF → `Element[]` extractor (r4-api-elements T2.2, ADR D2 + D5).
 *
 * Reads text items + per-page height through a `PdfReader` seam (DIP — the
 * default impl wires `unpdf.extractTextItems` + `getDocumentProxy`; tests inject
 * a stub so we test OUR clustering + bbox math, not the library — testing.md §4).
 * Items are grouped into lines by `hasEOL`; each line becomes a `text` element
 * whose `bbox` is the union of its items' boxes, flipped from pdfjs bottom-left
 * to top-left / y-down using the page height (ADR D5 / EC-1):
 *   x0 = item.x, y0 = pageHeight - (item.y + item.height),
 *   x1 = item.x + item.width, y1 = pageHeight - item.y, page 1-indexed.
 */
import { extractTextItems, getDocumentProxy } from 'unpdf';

import { makeId } from '../../contract/_shared/index.js';
import type { BoundingBoxLocation, Element } from '../../contract/element/index.js';

import type { ElementExtractor, ElementExtractorInput } from './extractor.js';

/** A single positioned text item (pdfjs bottom-left coordinate space). */
export interface PdfTextItem {
  readonly str: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hasEOL: boolean;
}

/** One page: its full MediaBox height (EC-1) + ordered text items. */
export interface PdfPage {
  readonly height: number;
  readonly items: readonly PdfTextItem[];
}

/** Seam over the PDF parser (DIP). Default impl uses unpdf. */
export interface PdfReader {
  read(bytes: Uint8Array): Promise<PdfPage[]>;
}

/** Flip a single item's box from pdfjs bottom-left to top-left / y-down (D5). */
function flipItem(item: PdfTextItem, pageHeight: number): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: item.x,
    y0: pageHeight - (item.y + item.height),
    x1: item.x + item.width,
    y1: pageHeight - item.y,
  };
}

// Minimal shapes we consume from unpdf/pdfjs, declared locally because the
// pdfjs `PDFDocumentProxy` types are transitive and do not resolve under
// type-aware lint. Verified against unpdf@1.6.2 `dist/index.d.mts:103-126,168`.
interface RawExtract {
  readonly totalPages: number;
  readonly items: readonly (readonly PdfTextItem[])[];
}
interface PdfPageProxy {
  getViewport(opts: { scale: number }): { height: number };
}
interface PdfDocProxy {
  getPage(n: number): Promise<PdfPageProxy>;
}

/** The default unpdf-backed reader (the third-party boundary adapter). */
export function createUnpdfReader(): PdfReader {
  return {
    async read(bytes: Uint8Array): Promise<PdfPage[]> {
      const { totalPages, items } = (await extractTextItems(bytes)) as unknown as RawExtract;
      const pdf = (await getDocumentProxy(bytes)) as unknown as PdfDocProxy;
      const pages: PdfPage[] = [];
      for (let p = 1; p <= totalPages; p++) {
        const page = await pdf.getPage(p);
        // EC-1: full MediaBox height (getViewport == view[3]-view[1]).
        const height = page.getViewport({ scale: 1 }).height;
        const raw = items[p - 1] ?? [];
        pages.push({
          height,
          items: raw.map((it) => ({
            str: it.str,
            x: it.x,
            y: it.y,
            width: it.width,
            height: it.height,
            hasEOL: it.hasEOL,
          })),
        });
      }
      return pages;
    },
  };
}

export class PdfElementExtractor implements ElementExtractor {
  constructor(private readonly reader: PdfReader = createUnpdfReader()) {}

  async extract(input: ElementExtractorInput): Promise<Element[]> {
    const bytes =
      typeof input.content === 'string' ? new TextEncoder().encode(input.content) : input.content;
    const pages = await this.reader.read(bytes);

    const out: Element[] = [];
    let index = 0;
    for (let p = 0; p < pages.length; p++) {
      const page = pages[p]!;
      let line: PdfTextItem[] = [];
      for (const item of page.items) {
        line.push(item);
        if (!item.hasEOL) continue;
        const el = this.lineToElement(line, page.height, p + 1, input.documentId, index);
        if (el !== null) {
          out.push(el);
          index++;
        }
        line = [];
      }
      // trailing items with no closing EOL still form a line
      if (line.length > 0) {
        const el = this.lineToElement(line, page.height, p + 1, input.documentId, index);
        if (el !== null) {
          out.push(el);
          index++;
        }
      }
    }
    return out;
  }

  private lineToElement(
    line: readonly PdfTextItem[],
    pageHeight: number,
    page: number,
    documentId: string,
    index: number,
  ): Element | null {
    const text = line.map((it) => it.str).join('').trim();
    if (text === '') return null;
    const boxes = line.map((it) => flipItem(it, pageHeight));
    const location: BoundingBoxLocation = {
      kind: 'bbox',
      page,
      x0: Math.min(...boxes.map((b) => b.x0)),
      y0: Math.min(...boxes.map((b) => b.y0)),
      x1: Math.max(...boxes.map((b) => b.x1)),
      y1: Math.max(...boxes.map((b) => b.y1)),
    };
    return {
      id: makeId('elt'),
      document_id: documentId,
      index,
      location,
      created_at: new Date().toISOString(),
      kind: 'text',
      text,
    };
  }
}
