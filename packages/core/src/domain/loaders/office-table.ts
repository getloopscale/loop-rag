/**
 * Table-node → markdown + structured grid helper (ROADMAP-v2 M3, ADR D2/D3).
 *
 * An officeparser `table`/`sheet` node is a tree: node → `row` children → `cell`
 * children. This module flattens that into a rectangular `string[][]` grid
 * (ragged rows padded — EC-5), renders a compact markdown table (pipes escaped —
 * EC-2, llama-index format), and applies the D3 filter (≥ 2 columns AND ≥ 1 body
 * row). The raw, unescaped cells are preserved in the grid for `meta.table`.
 */

/** Minimal structural view of an officeparser content node (type-only coupling). */
export interface OfficeNodeLike {
  type?: string;
  text?: string;
  children?: OfficeNodeLike[];
}

export interface TableGrid {
  rows: string[][];
  columns?: string[];
}

/** SECURITY — bound a single table's grid so a crafted sheet with 100k rows/cols
 * cannot bloat the persisted `chunks.metadata` JSON (storage-amplification). */
const MAX_TABLE_ROWS = 2000;
const MAX_TABLE_COLS = 100;

/** Combined text of a cell node (its own text, else its descendants' text). */
function cellText(node: OfficeNodeLike): string {
  if (typeof node.text === 'string' && node.text.trim().length > 0) return node.text.trim();
  const parts: string[] = [];
  for (const child of node.children ?? []) {
    const t = cellText(child);
    if (t.length > 0) parts.push(t);
  }
  return parts.join(' ').trim();
}

/**
 * Extract a rectangular grid from a `table`/`sheet` node. Returns `null` when the
 * node has no rows. Ragged rows are padded with empty strings to the widest row.
 */
export function tableNodeToGrid(node: OfficeNodeLike): TableGrid | null {
  const rowNodes = (node.children ?? []).filter((c) => c.type === 'row').slice(0, MAX_TABLE_ROWS);
  if (rowNodes.length === 0) return null;
  const rawRows = rowNodes.map((r) =>
    (r.children ?? []).filter((c) => c.type === 'cell').slice(0, MAX_TABLE_COLS).map(cellText),
  );
  const width = rawRows.reduce((max, r) => Math.max(max, r.length), 0);
  if (width === 0) return null;
  const rows = rawRows.map((r) => {
    const padded = [...r];
    while (padded.length < width) padded.push('');
    return padded;
  });
  const header = rows[0];
  return header !== undefined ? { rows, columns: header } : { rows };
}

/** True when a grid is a real table per D3: ≥ 2 columns AND ≥ 1 body row (≥ 2 rows total). */
export function isEmittableTable(grid: TableGrid): boolean {
  const width = grid.rows[0]?.length ?? 0;
  return width >= 2 && grid.rows.length >= 2;
}

/** Escape a cell for inline markdown: `\` → `\\` first, then `|` → `\|`, and collapse
 * newlines to spaces. Escaping only the pipe turned `a\|b` into `a\\|b`, whose pipe is bare
 * again and splits the cell (#322). */
function escapeCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * ROADMAP-v2 M4 — flatten a table grid to PLAIN text (row cells space-joined, rows
 * newline-joined). Used by the `fast` tier's text-only path so a table's content is
 * preserved as text without the markdown/structure (which the hi-res tier keeps).
 */
export function gridToText(grid: TableGrid): string {
  return grid.rows.map((r) => r.join(' ')).join('\n');
}

/**
 * Render a grid as a compact markdown table (llama-index format): the first row is
 * the header, a `---` separator follows, then the body rows. Cells are escaped;
 * the raw grid is what callers read from `meta.table`.
 */
export function gridToMarkdown(grid: TableGrid): string {
  const [header, ...body] = grid.rows;
  if (header === undefined) return '';
  const headerLine = `| ${header.map(escapeCell).join(' | ')} |`;
  const sepLine = `| ${header.map(() => '---').join(' | ')} |`;
  const bodyLines = body.map((r) => `| ${r.map(escapeCell).join(' | ')} |`);
  return [headerLine, sepLine, ...bodyLines].join('\n');
}
