/**
 * Office loader — hi-res extraction from docx / pptx / xlsx via `officeparser` v8
 * (ROADMAP-v2 M3; M8 blueprint ADR D1: one MIT lib for all three OOXML formats).
 *
 * Instead of flattening the AST to plain text, this walks the parsed tree in
 * document order and emits modality-typed chunks:
 *  - text nodes            → text chunks (no `contentType`, default `text`)
 *  - `table` / `sheet`     → `content_type='table'` (markdown in text + row/col in
 *                            `meta.table`), filtered to real grids (≥ 2 cols, ≥ 1 body row)
 *  - `attachments` images  → OCR (M0 loader) → `content_type='image'`
 *
 * Bounded per document (`maxTables` / `maxImages`, EC-1). A bad-Base64 or
 * failing-OCR attachment is dropped, not fatal (EC-3). The `parse` (AST producer)
 * and `recognize` (image → text) seams are injectable for deterministic tests.
 */

import { createOcrLoader } from './ocr-loader.js';
import { gridToMarkdown, gridToText, isEmittableTable, tableNodeToGrid } from './office-table.js';
import type { OfficeNodeLike } from './office-table.js';
import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';

/** Minimal structural view of the officeparser AST we consume (type-only coupling). */
interface OfficeAttachmentLike {
  type?: string;
  data?: string;
  name?: string;
}
interface OfficeAstLike {
  content?: OfficeNodeLike[];
  attachments?: OfficeAttachmentLike[];
}

export interface OfficeLoaderOptions {
  /** Buffer → officeparser AST. Default lazy-imports `officeparser.parseOffice`. Injected in tests. */
  parse?: (input: Buffer) => Promise<OfficeAstLike>;
  /** Image buffer → OCR text. Default: the M0 tesseract OCR loader. Injected in tests. */
  recognize?: (image: Buffer) => Promise<string>;
  /** ROADMAP-v2 M4 — `fast` tier: skip the expensive hi-res work (attachment OCR) and fold tables
   * into plain text (no `content_type='table'`/`'image'` chunks). Default `false` (full hi-res,
   * the M3 behavior). This is the tier's cheap path that matches the pre-M3 latency. */
  textOnly?: boolean;
  /** Max table chunks per document (EC-1 resource bound). Default 100. */
  maxTables?: number;
  /** Max embedded-image chunks per document (EC-1 resource bound). Default 50. */
  maxImages?: number;
}

/** Default AST extraction (lazy import — officeparser is an optionalDependency). */
async function defaultParse(input: Buffer): Promise<OfficeAstLike> {
  const op = await import('officeparser');
  return await op.parseOffice(input);
}

/** Default recognize: OCR a single image buffer via the M0 loader, joining its text. */
async function defaultRecognize(image: Buffer): Promise<string> {
  const ocr = createOcrLoader();
  let text = '';
  for await (const chunk of ocr.load(image)) text += chunk.text;
  return text;
}

// Leaf node types whose `.text` is the content (do NOT recurse — would double-count).
const TEXT_LEAF = new Set(['paragraph', 'heading', 'list', 'text', 'code', 'note', 'comment']);

interface WalkItem {
  kind: 'text' | 'table';
  text?: string;
  grid?: ReturnType<typeof tableNodeToGrid>;
}

/** Depth-first walk yielding text runs and table grids in document order. */
function* walk(nodes: OfficeNodeLike[]): Generator<WalkItem> {
  for (const node of nodes) {
    if (node.type === 'table' || node.type === 'sheet') {
      const grid = tableNodeToGrid(node);
      if (grid !== null && isEmittableTable(grid)) {
        yield { kind: 'table', grid };
      } else if (grid !== null) {
        // Degenerate table/sheet (single column/row) → keep its cell text (D3).
        const flat = grid.rows.flat().join(' ').trim();
        if (flat.length > 0) yield { kind: 'text', text: flat };
      } else if (typeof node.text === 'string' && node.text.trim().length > 0) {
        yield { kind: 'text', text: node.text.trim() };
      }
    } else if (node.type !== undefined && TEXT_LEAF.has(node.type)) {
      if (typeof node.text === 'string' && node.text.trim().length > 0) {
        yield { kind: 'text', text: node.text.trim() };
      }
    } else if (node.children !== undefined && node.children.length > 0) {
      yield* walk(node.children);
    } else if (typeof node.text === 'string' && node.text.trim().length > 0) {
      yield { kind: 'text', text: node.text.trim() };
    }
  }
}

export function createOfficeLoader(opts: OfficeLoaderOptions = {}): Loader<Buffer> {
  const parse = opts.parse ?? defaultParse;
  const recognize = opts.recognize ?? defaultRecognize;
  const textOnly = opts.textOnly ?? false;
  const maxTables = Math.max(0, opts.maxTables ?? 100);
  const maxImages = Math.max(0, opts.maxImages ?? 50);

  return {
    async *load(input: Buffer, loadOpts?: LoadOptions): AsyncIterable<LoadedChunk> {
      let ast: OfficeAstLike;
      try {
        ast = await parse(input);
      } catch (err) {
        throw new LoaderError(
          `Failed to parse office document: ${err instanceof Error ? err.message : String(err)}`,
          err,
          { sourceUri: loadOpts?.sourceUri },
        );
      }
      const sourceUri = loadOpts?.sourceUri ?? 'memory://buffer';
      let chunkIndex = 0;
      let tablesEmitted = 0;
      let textBuffer: string[] = [];

      const flushText = function* (): Generator<LoadedChunk> {
        if (textBuffer.length === 0) return;
        const text = textBuffer.join('\n\n').trim();
        textBuffer = [];
        if (text.length === 0) return;
        yield { text, meta: { sourceUri, chunkIndex: chunkIndex++ } };
      };

      for (const item of walk(ast.content ?? [])) {
        if (item.kind === 'text' && item.text !== undefined) {
          textBuffer.push(item.text);
          continue;
        }
        if (item.kind === 'table' && item.grid !== null && item.grid !== undefined) {
          // M4 fast tier — fold the table into plain text (no structured table chunk).
          if (textOnly) {
            textBuffer.push(gridToText(item.grid));
            continue;
          }
          if (tablesEmitted >= maxTables) continue;
          yield* flushText(); // preserve document order: text before this table
          tablesEmitted++;
          yield {
            text: gridToMarkdown(item.grid),
            meta: {
              sourceUri,
              chunkIndex: chunkIndex++,
              contentType: 'table',
              table: { rows: item.grid.rows, ...(item.grid.columns ? { columns: item.grid.columns } : {}) },
            },
          };
        }
      }
      yield* flushText(); // trailing text

      // M4 fast tier — skip embedded-image OCR entirely (the expensive path).
      if (textOnly) return;

      // Embedded images (attachments) → OCR → image chunks (bounded, best-effort).
      let imagesEmitted = 0;
      for (const att of (ast.attachments ?? []).filter((a) => a.type === 'image')) {
        if (imagesEmitted >= maxImages) break;
        let text: string;
        try {
          const buf = Buffer.from(att.data ?? '', 'base64');
          if (buf.length === 0) continue;
          text = (await recognize(buf)).trim();
        } catch (err) {
          // EC-3 — a bad-Base64 / failing-OCR image is dropped, never fatal, but the
          // drop is OBSERVABLE (error-handling.md §5; mirrors ocr-loader.ts).
          // eslint-disable-next-line no-console -- stderr warning; non-fatal best-effort drop
          console.error(
            `[office-loader] embedded image dropped (${sourceUri}, ${att.name ?? 'unnamed'}):`,
            err instanceof Error ? err.message : String(err),
          );
          continue;
        }
        if (text.length === 0) continue; // blank OCR dropped
        imagesEmitted++;
        yield { text, meta: { sourceUri, chunkIndex: chunkIndex++, contentType: 'image' } };
      }
    },
  };
}
