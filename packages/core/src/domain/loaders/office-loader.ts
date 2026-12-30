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

import { createRowWriter, type PlacedCell } from './named-rows.js';
import { createOcrLoader } from './ocr-loader.js';
import { gridOf, gridToMarkdown, isEmittableTable, placedRows, rowOfNames, textOf, withGaps } from './office-table.js';
import type { OfficeNodeLike, TableGrid } from './office-table.js';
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
  auxiliary?: { headers?: OfficeNodeLike[]; footers?: OfficeNodeLike[] };
}

export interface OfficeLoaderOptions {
  /** Buffer → officeparser AST. Default lazy-imports `officeparser.parseOffice`. Injected in tests. */
  parse?: (input: Buffer, withPictures: boolean) => Promise<OfficeAstLike>;
  /** Image buffer → OCR text. Default: the M0 tesseract OCR loader. Injected in tests. */
  recognize?: (image: Buffer) => Promise<string>;
  /** ROADMAP-v2 M4 — `fast` tier: skip the expensive hi-res work (attachment OCR) and fold tables
   * into plain text (no `content_type='table'`/`'image'` chunks). Default `false` (full hi-res,
   * the M3 behavior). This is the tier's cheap path that matches the pre-M3 latency. */
  textOnly?: boolean;
  /** Max table chunks per document (EC-1 resource bound). Default 100. */
  maxTables?: number;
  /** Max embedded images read per document, with text or without (EC-1 resource bound). Default 50. */
  maxImages?: number;
}

/** Default AST extraction (lazy import — officeparser is an optionalDependency). */
async function defaultParse(input: Buffer, withPictures: boolean): Promise<OfficeAstLike> {
  const op = await import('officeparser');
  return await op.parseOffice(input, { extractAttachments: withPictures });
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
  kind: 'text' | 'table' | 'picture';
  /** Of a picture: the name of its attachment. */
  text?: string;
  grid?: TableGrid;
  rows?: PlacedCell[][];
  isSheet?: boolean;
  /** Of a sheet: its name as a heading, so that every passage cut from the sheet carries it. */
  heading?: string;
}

/** The longest name of a sheet or an author, and how much of a commented text its comment repeats. */
const MAX_LABEL = 100;

const labelOf = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, MAX_LABEL) : '';

/** People who open the file do not see it, and the reader of an answer has to know that. */
const isHidden = (node: OfficeNodeLike): boolean => (node.metadata as { hidden?: unknown } | undefined)?.hidden === true;

function headingOf(node: OfficeNodeLike): string {
  const name = labelOf((node.metadata as { sheetName?: unknown } | undefined)?.sheetName);
  if (node.type !== 'sheet' || name === '') return '';
  // The second level: the first one would take the place of the title of the document.
  return `## ${name}${isHidden(node) ? ' (hidden)' : ''}\n`;
}

/** The notes and comments of a node itself. `about` is what a comment is on. */
function* asidesOf(node: OfficeNodeLike, about: OfficeNodeLike): Generator<string> {
  for (const note of node.notes ?? []) {
    const text = textOf(note);
    if (text !== '') yield `${node.type === 'slide' ? 'Speaker notes' : 'Note'}: ${text}`;
  }
  for (const comment of node.comments ?? []) {
    const text = textOf(comment);
    if (text === '') continue;
    const author = labelOf((comment.metadata as { author?: unknown } | undefined)?.author);
    const target = labelOf(about.type === 'row' ? (about.children ?? []).map(textOf).join(' | ') : about.text);
    yield `Comment${author === '' ? '' : ` by ${author}`}${target === '' ? '' : ` on "${target}"`}: ${text}`;
  }
}

/** The notes and comments of a node and of what is inside it. A comment on a cell is about its row. */
function* asidesIn(node: OfficeNodeLike, row?: OfficeNodeLike): Generator<string> {
  yield* asidesOf(node, row ?? node);
  for (const child of node.children ?? []) yield* asidesIn(child, row ?? (node.type === 'row' ? node : undefined));
}

/** The headers or the footers of a document. The same one can be there for each of its sections. */
function* margins(label: string, nodes: readonly OfficeNodeLike[] = []): Generator<string> {
  for (const text of new Set(nodes.map(textOf))) if (/\p{L}/u.test(text)) yield `${label}: ${text}`;
}

/** The pictures of a node and of what is inside it. */
function* picturesIn(node: OfficeNodeLike): Generator<WalkItem> {
  const name = (node.metadata as { attachmentName?: unknown } | undefined)?.attachmentName;
  if (node.type === 'image' && typeof name === 'string') yield { kind: 'picture', text: name };
  for (const child of node.children ?? []) yield* picturesIn(child);
}

/** Depth-first walk yielding text runs, table grids and pictures in document order. */
function* walk(nodes: OfficeNodeLike[]): Generator<WalkItem> {
  for (const node of nodes) {
    if (node.type === 'table' || node.type === 'sheet') {
      const heading = headingOf(node);
      const rows = placedRows(node).filter((row) => row.length > 0);
      const grid = gridOf(rows);
      if (grid !== null && isEmittableTable(grid)) {
        yield { kind: 'table', grid, rows, isSheet: node.type === 'sheet', heading };
      } else if (rows.length > 0) {
        // One row or one column is not a table. Its text stays.
        yield { kind: 'text', text: heading + rows.map((row) => row.map(([, value]) => value).join(' ')).join('\n') };
      } else if (typeof node.text === 'string' && node.text.trim().length > 0) {
        yield { kind: 'text', text: heading + node.text.trim() };
      }
      yield* asText(asidesIn(node));
      yield* picturesIn(node);
    } else if (node.type !== undefined && TEXT_LEAF.has(node.type)) {
      if (typeof node.text === 'string' && node.text.trim().length > 0) {
        yield { kind: 'text', text: node.text.trim() };
      }
      yield* asText(asidesIn(node));
      yield* picturesIn(node);
    } else {
      if (node.type === 'slide' && isHidden(node)) yield { kind: 'text', text: '(Hidden slide)' };
      if (node.children !== undefined && node.children.length > 0) yield* walk(node.children);
      else if (typeof node.text === 'string' && node.text.trim().length > 0) yield { kind: 'text', text: node.text.trim() };
      yield* asText(asidesOf(node, node));
      if (node.type === 'image') yield* picturesIn(node);
    }
  }
}

function* asText(lines: Iterable<string>): Generator<WalkItem> {
  for (const text of lines) yield { kind: 'text', text };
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
        ast = await parse(input, !textOnly);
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
      const write = createRowWriter();
      /** The table of a document can have its labels in the first column, so only a sheet gets names. */
      const rowsToText = (rows: readonly PlacedCell[][], isSheet: boolean): string => {
        const at = isSheet ? rowOfNames(rows) : -1;
        const names = at < 0 ? undefined : new Map(rows[at]);
        return rows.map((row, i) => (names !== undefined && i > at ? write(row, names) : write(withGaps(row)))).join('\n');
      };

      const flushText = function* (): Generator<LoadedChunk> {
        if (textBuffer.length === 0) return;
        const text = textBuffer.join('\n\n').trim();
        textBuffer = [];
        if (text.length === 0) return;
        yield { text, meta: { sourceUri, chunkIndex: chunkIndex++ } };
      };

      // The fast tier reads no picture. The same picture in many places is read once.
      const pictures = new Map(
        textOnly ? [] : (ast.attachments ?? []).filter((a) => a.type === 'image').map((a, i) => [a.name ?? `unnamed ${String(i)}`, a.data ?? '']),
      );
      let picturesLeft = maxImages;
      const readPicture = async function* (name: string): AsyncGenerator<LoadedChunk> {
        const image = Buffer.from(pictures.get(name) ?? '', 'base64');
        pictures.delete(name);
        if (image.length === 0 || picturesLeft === 0) return;
        picturesLeft--;
        try {
          const text = (await recognize(image)).trim();
          if (text === '') return;
          yield* flushText(); // preserve document order: text before this picture
          yield { text, meta: { sourceUri, chunkIndex: chunkIndex++, contentType: 'image' } };
        } catch (err) {
          // A picture that cannot be read never fails the document.
          // eslint-disable-next-line no-console -- stderr warning; non-fatal best-effort drop
          console.error(
            `[office-loader] embedded image dropped (${sourceUri}, ${name}):`,
            err instanceof Error ? err.message : String(err),
          );
        }
      };

      for (const item of walk(ast.content ?? [])) {
        if (item.kind === 'picture' && item.text !== undefined) {
          yield* readPicture(item.text);
          continue;
        }
        if (item.kind === 'text' && item.text !== undefined) {
          textBuffer.push(item.text);
          continue;
        }
        if (item.kind === 'table' && item.grid !== undefined && item.rows !== undefined) {
          const text = (): string => (item.heading ?? '') + rowsToText(item.rows!, item.isSheet === true);
          // The fast tier has no table passages, and neither has a table above the limit.
          if (textOnly || tablesEmitted >= maxTables) {
            textBuffer.push(text());
            continue;
          }
          yield* flushText(); // preserve document order: text before this table
          tablesEmitted++;
          yield {
            // A sheet can be long, and only its rows with names can be cut. The grid has the start of it.
            text: item.isSheet === true ? text() : gridToMarkdown(item.grid),
            meta: {
              sourceUri,
              chunkIndex: chunkIndex++,
              contentType: 'table',
              table: { rows: item.grid.rows, ...(item.grid.columns ? { columns: item.grid.columns } : {}) },
            },
          };
        }
      }
      // After the text: a short header on the first line would be taken for the title of the document.
      textBuffer.push(...margins('Header', ast.auxiliary?.headers), ...margins('Footer', ast.auxiliary?.footers));
      yield* flushText(); // trailing text

      // What no place in the text names, such as the picture of a header.
      for (const name of [...pictures.keys()]) yield* readPicture(name);
    },
  };
}
