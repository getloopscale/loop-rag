/**
 * Pure-TS geometry table reconstruction (ROADMAP-v3 M4 tier-1 — the zero-dependency
 * PDF-tables backend). Reuses the positioned `PdfTextItem` coordinates the M1 loader
 * already extracts; NO ML, NO external service. A table is a run of ≥ `minRows`
 * consecutive rows that share the same cell count (≥ 2) with LEFT-EDGE-aligned columns
 * — the pdfplumber-style heuristic. Conservative by design: prose (1 col) and short
 * 2-row blocks are never mistaken for tables (avoid false positives that would scramble
 * body text). Borderless / merged-cell financial tables are the known ceiling — those
 * escalate to the opt-in docling tier-2 (measured via the M0 harness).
 */
import type { PdfTextItem } from './pdf-layout.js';

const DEFAULT_MIN_ROWS = 3;
const ROW_TOL_FACTOR = 0.6; // same-row if |Δy| ≤ ROW_TOL_FACTOR × median item height
const COL_ALIGN_TOL = 15; // px spread allowed on a column's left edge across a run
const MARKER_COL_RATIO = 0.8; // a column is "non-data" if ≥80% of its cells are markers/whitespace (#91 Guard A)
const LONG_TEXT_MEDIAN_CHARS = 40; // a column whose MEDIAN cell length ≥ this is prose, not tabular (#91 Guard B)

/**
 * A cell is a marker (bullet / ordinal) — decoration, not tabular data (#91 blueprint T1).
 * Matches a lone bullet / pointer glyph or an ordinal like `1.` `2)` `a)` `(i)`; NOT `30`, `Revenue`,
 * `December 31`. The glyph class covers standard bullets AND pointer/arrow decorations (review #91
 * FINDING 1 — `►`/`➤`/`»` etc. were escaping and leaving a bullet list mislabeled as a table).
 * NOTE: keep this class in sync with `packages/core/eval/pdf-ceiling-probe.ts` (independent oracle).
 */
const MARKER_RE = /^\s*(?:[•·▪▫◦‣∙◆◇○●■□▶►▸▹➤➜➔➙→⇒»›★☆✓✔*–—\-]|\(?[0-9]{1,2}[.)]|\(?[a-z][.)]|\(?[ivxlc]+[.)])\s*$/i;

/** A reconstructed table: the string grid + the source items it consumed. */
export interface ReconstructedTable {
  readonly rows: string[][];
  readonly items: PdfTextItem[];
}

/** Render a reconstructed grid as a GitHub-flavored markdown table (for `chunk.text`). */
export function gridToMarkdown(rows: readonly string[][]): string {
  if (rows.length === 0) return '';
  const line = (r: readonly string[]): string => `| ${r.join(' | ')} |`;
  const sep = `| ${rows[0]!.map(() => '---').join(' | ')} |`;
  return [line(rows[0]!), sep, ...rows.slice(1).map(line)].join('\n');
}

/** Cluster items into rows by y-alignment (top→bottom); each row sorted left→right. */
export function groupIntoRows(items: readonly PdfTextItem[]): PdfTextItem[][] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.y - a.y); // pdf y grows upward → top first
  const heights = items.map((i) => i.height).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] ?? 10;
  const rowTol = Math.max(1, medianH * ROW_TOL_FACTOR);

  const rows: PdfTextItem[][] = [];
  let current: PdfTextItem[] = [];
  let rowY = 0;
  for (const it of sorted) {
    if (current.length === 0) {
      current = [it];
      rowY = it.y;
    } else if (Math.abs(it.y - rowY) <= rowTol) {
      current.push(it);
    } else {
      rows.push(current.sort((a, b) => a.x - b.x));
      current = [it];
      rowY = it.y;
    }
  }
  if (current.length > 0) rows.push(current.sort((a, b) => a.x - b.x));
  return rows;
}

/** True if every column's left edges are aligned within tolerance across the run. */
function columnsAlign(run: readonly PdfTextItem[][]): boolean {
  if (run.length < 2) return true;
  const cols = run[0]!.length;
  for (let k = 0; k < cols; k++) {
    const edges = run.map((r) => r[k]!.x);
    if (Math.max(...edges) - Math.min(...edges) > COL_ALIGN_TOL) return false;
  }
  return true;
}

/**
 * Column indices that carry DATA (Guard A, #91): a column is dropped when ≥ MARKER_COL_RATIO
 * of its cells are marker glyphs (`MARKER_RE`) or pure whitespace. Content-aware refinement of the
 * ≥2-column shape check — our upstream is raw positioned text, so we must discard the glyph column
 * ourselves (a bullet list `["•"," ","text"]` collapses to a single real column → not a table).
 */
function realColumnIndices(run: readonly PdfTextItem[][]): number[] {
  const cols = run[0]!.length;
  const real: number[] = [];
  for (let k = 0; k < cols; k++) {
    const cells = run.map((r) => r[k]!.str);
    const nonData = cells.filter((c) => c.trim() === '' || MARKER_RE.test(c)).length;
    if (nonData / cells.length < MARKER_COL_RATIO) real.push(k);
  }
  return real;
}

/** Median trimmed-cell character length of a column (Guard B, #91). Median resists one long outlier cell. */
function medianCellLen(cells: readonly string[]): number {
  const lens = cells.map((c) => c.trim().length).sort((a, b) => a - b);
  return lens[Math.floor(lens.length / 2)] ?? 0;
}

/**
 * Guard B (#91): a run is prose (not a table) when EVERY surviving column is long-text
 * (median cell length ≥ LONG_TEXT_MEDIAN_CHARS). Requiring ALL columns to be long preserves a
 * mixed table (a long label column + a short numeric column survives — the numeric median is short).
 * Known trade-off (review FINDING 2): a genuine 2-column table whose BOTH columns are full-sentence
 * prose (e.g. "Risk | Mitigation") is content-indistinguishable from 2-column prose and is rejected;
 * such truly-ambiguous tables are the docling opt-in escalation's job (zero impact on the real corpus).
 */
function isAllLongText(run: readonly PdfTextItem[][], realCols: readonly number[]): boolean {
  return realCols.every((k) => medianCellLen(run.map((r) => r[k]!.str)) >= LONG_TEXT_MEDIAN_CHARS);
}

/**
 * Guard C (#91): a data column varies down the rows. A run whose every surviving column is
 * constant carries no information (decoration / a marker glyph that escaped MARKER_RE) → reject.
 * Defense-in-depth backstop to Guard A.
 */
function hasVaryingColumn(run: readonly PdfTextItem[][], realCols: readonly number[]): boolean {
  return realCols.some((k) => new Set(run.map((r) => r[k]!.str.trim())).size >= 2);
}

/** Detect aligned grids among the items and return them as reconstructed tables. */
export function reconstructTables(
  items: readonly PdfTextItem[],
  opts?: { minRows?: number },
): ReconstructedTable[] {
  const minRows = opts?.minRows ?? DEFAULT_MIN_ROWS;
  const rows = groupIntoRows(items);
  const tables: ReconstructedTable[] = [];

  let i = 0;
  while (i < rows.length) {
    const cellCount = rows[i]!.length;
    if (cellCount < 2) {
      i += 1;
      continue;
    }
    // Extend while the cell count stays equal AND the columns remain left-aligned.
    let j = i + 1;
    while (j < rows.length && rows[j]!.length === cellCount && columnsAlign(rows.slice(i, j + 1))) {
      j += 1;
    }
    const run = rows.slice(i, j);
    // Guard A (#91): strip marker/whitespace columns; a genuine table needs ≥ 2 DATA columns.
    // Guard B (#91): reject if EVERY surviving column is long-text prose (median ≥ threshold).
    // A rejected run pushes nothing → its items stay in the text stream (non-destructive, ADR-2).
    const realCols = realColumnIndices(run);
    if (
      run.length >= minRows &&
      realCols.length >= 2 &&
      !isAllLongText(run, realCols) &&
      hasVaryingColumn(run, realCols)
    ) {
      const grid = run.map((r) => realCols.map((k) => r[k]!.str));
      tables.push({ rows: grid, items: run.flat() });
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}
