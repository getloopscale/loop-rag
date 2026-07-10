/**
 * Pure DoclingDocument → LoadedChunk mapping (ROADMAP-v3 M4, blueprint ADR D3).
 * No I/O, no docling import. Rules:
 * - text items → text chunks (reading order preserved); PAGE_HEADER/PAGE_FOOTER
 *   dropped as furniture (noise for RAG).
 * - tables → `content_type='table'` chunk: docling markdown in `text` (encodes
 *   spans) + a FLATTENED rectangular `meta.table` grid (spanned cells repeated),
 *   the existing M3 `meta.table` shape (no schema migration).
 * - pictures → `content_type='image'` chunk from the caption/OCR text (empty →
 *   skipped; picture OCR is I/O, done at the loader boundary).
 */
import type { DoclingDocument, DoclingTableData } from './docling-types.js';

/**
 * A loader-agnostic mapped chunk: content + optional type/table, WITHOUT the
 * `sourceUri`/`chunkIndex` that `LoadedChunkMeta` requires — those are the loader's
 * concern (added when yielding, like every loader), so the mapping stays pure.
 */
export interface DoclingChunk {
  readonly text: string;
  readonly contentType?: string;
  readonly table?: { rows: string[][]; columns?: string[] };
}

/** docling `DocItemLabel`s that are page furniture, not content. */
const DROPPED_LABELS = new Set(['page_header', 'page_footer']);

/** Flatten a DoclingTableData into a rectangular grid; spanned cells repeat across covered cells. */
export function tableToGrid(data: DoclingTableData): string[][] {
  const grid: string[][] = Array.from({ length: data.num_rows }, () =>
    Array.from({ length: data.num_cols }, () => ''),
  );
  let cursorRow = 0;
  let cursorCol = 0;
  for (const cell of data.table_cells) {
    const r0 = cell.start_row_offset_idx ?? cursorRow;
    const c0 = cell.start_col_offset_idx ?? cursorCol;
    const rSpan = Math.max(1, cell.row_span ?? 1);
    const cSpan = Math.max(1, cell.col_span ?? 1);
    for (let r = r0; r < Math.min(data.num_rows, r0 + rSpan); r++) {
      for (let c = c0; c < Math.min(data.num_cols, c0 + cSpan); c++) {
        grid[r]![c] = cell.text;
      }
    }
    // advance the row-major fallback cursor (used only when offsets are absent)
    cursorCol += cSpan;
    if (cursorCol >= data.num_cols) {
      cursorCol = 0;
      cursorRow += 1;
    }
  }
  return grid;
}

/** Render a grid as a GitHub-flavored markdown table (fallback when docling gives no markdown). */
function gridToMarkdown(rows: readonly string[][]): string {
  if (rows.length === 0) return '';
  const line = (r: readonly string[]): string => `| ${r.join(' | ')} |`;
  const header = rows[0]!;
  const sep = `| ${header.map(() => '---').join(' | ')} |`;
  return [line(header), sep, ...rows.slice(1).map(line)].join('\n');
}

/** Map the consumed DoclingDocument elements to our `LoadedChunk[]` (blueprint D3). */
export function mapDoclingToChunks(doc: DoclingDocument): DoclingChunk[] {
  const chunks: DoclingChunk[] = [];

  for (const t of doc.texts ?? []) {
    if (DROPPED_LABELS.has(t.label.toLowerCase())) continue;
    chunks.push({ text: t.text });
  }

  for (const table of doc.tables ?? []) {
    const rows = tableToGrid(table.data);
    const columns = table.data.table_cells.filter((c) => c.column_header).map((c) => c.text);
    const text = table.markdown && table.markdown.length > 0 ? table.markdown : gridToMarkdown(rows);
    chunks.push({ text, contentType: 'table', table: columns.length > 0 ? { rows, columns } : { rows } });
  }

  for (const p of doc.pictures ?? []) {
    const text = (p.caption ?? p.text ?? '').trim();
    if (text.length === 0) continue; // no caption/OCR → skip (OCR is I/O, handled at the boundary)
    chunks.push({ text, contentType: 'image' });
  }

  return chunks;
}
