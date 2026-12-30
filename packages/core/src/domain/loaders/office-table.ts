/**
 * Table-node → markdown + structured grid helper (ROADMAP-v2 M3, ADR D2/D3).
 *
 * An officeparser `table`/`sheet` node is a tree: node → `row` children → `cell`
 * children. This module flattens that into a rectangular `string[][]` grid
 * (each cell in its column, empty ones as an empty string), renders a compact markdown table (pipes escaped —
 * EC-2, llama-index format), and applies the D3 filter (≥ 2 columns AND ≥ 1 body
 * row). The raw, unescaped cells are preserved in the grid for `meta.table`.
 */

import type { PlacedCell } from './named-rows.js';

/** Minimal structural view of an officeparser content node (type-only coupling). */
export interface OfficeNodeLike {
  type?: string;
  text?: string;
  children?: OfficeNodeLike[];
  /** Of a cell: its column in the table. The parser leaves empty cells out. */
  metadata?: object | undefined;
  /** Of a slide: what its speaker says. Of a text: its footnotes and endnotes. */
  notes?: OfficeNodeLike[] | undefined;
  /** What reviewers wrote about it. */
  comments?: OfficeNodeLike[] | undefined;
}

export interface TableGrid {
  rows: string[][];
  columns?: string[];
}

/** SECURITY: how much of a table is kept as a grid in the metadata of its passage, so that a crafted
 * sheet cannot make it huge. The text of the table has all the rows and columns. */
const MAX_GRID_ROWS = 2000;
const MAX_GRID_COLS = 100;

/** Combined text of a node (its own text, else its descendants' text). */
export function textOf(node: OfficeNodeLike): string {
  if (typeof node.text === 'string' && node.text.trim().length > 0) return node.text.trim();
  const parts: string[] = [];
  for (const child of node.children ?? []) {
    const t = textOf(child);
    if (t.length > 0) parts.push(t);
  }
  return parts.join(' ').trim();
}

function columnOf(cell: OfficeNodeLike): number | undefined {
  const column = (cell.metadata as { col?: unknown } | undefined)?.col;
  return typeof column === 'number' ? column : undefined;
}

/** A format like `0.0%`, and not one that only quotes the sign, like `0" % of the total"`. */
const isPercentage = (format: unknown): boolean =>
  typeof format === 'string' && format.replace(/"[^"]*"|\\.|\[[^\]]*\]/gu, '').includes('%');

/**
 * What a cell says. The parser already writes a date as a date. A percentage is stored as a fraction,
 * and it keeps all its digits here, also those that the format of the cell hides.
 */
function cellText(cell: OfficeNodeLike): string {
  const text = textOf(cell);
  const { valueType, numberFormat } = (cell.metadata ?? {}) as { valueType?: unknown; numberFormat?: unknown };
  if (valueType !== 'number' || !isPercentage(numberFormat) || !Number.isFinite(Number(text))) return text;
  return `${Number((Number(text) * 100).toPrecision(15))}%`;
}

/** The rows of a `table` or `sheet` node, each value with the column it is in. */
export function placedRows(node: OfficeNodeLike): PlacedCell[][] {
  return (node.children ?? [])
    .filter((row) => row.type === 'row')
    .map((row) =>
      (row.children ?? [])
        .filter((cell) => cell.type === 'cell')
        .map((cell, order): PlacedCell => [columnOf(cell) ?? order, cellText(cell)])
        .filter(([, value]) => value !== ''),
    );
}

/** The start of a table as a grid, with an empty string in each empty cell. `null` when it has no text. */
export function gridOf(rows: readonly (readonly PlacedCell[])[]): TableGrid | null {
  const kept = rows.slice(0, MAX_GRID_ROWS).map((row) => row.filter(([column]) => column < MAX_GRID_COLS));
  const width = kept.reduce((max, row) => row.reduce((most, [column]) => Math.max(most, column + 1), max), 0);
  if (width === 0) return null;
  const grid = kept.map((row) => {
    const cells = Array<string>(width).fill('');
    for (const [column, value] of row) cells[column] = value;
    return cells;
  });
  return { rows: grid, columns: grid[0]! };
}

/** A row with an empty value in each empty cell before its last value, for a text without names. */
export function withGaps(row: readonly PlacedCell[]): PlacedCell[] {
  const last = row.at(-1)?.[0] ?? -1;
  if (last >= MAX_GRID_COLS) return [...row];
  const values = new Map(row);
  return Array.from({ length: last + 1 }, (_, column): PlacedCell => [column, values.get(column) ?? '']);
}

/**
 * Where the names of the columns of a sheet are: the first row with three values that are not all
 * numbers. A title above them has one value. With two columns the first row can also be the first
 * line of a form (`Name | Ana`), so there are no names. -1 when nothing tells.
 */
export function rowOfNames(rows: readonly (readonly PlacedCell[])[]): number {
  return rows.slice(0, 20).findIndex((row) => row.length >= 3 && row.some(([, value]) => /\p{L}/u.test(value)));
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
