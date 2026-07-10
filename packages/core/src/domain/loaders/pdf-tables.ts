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
    if (run.length >= minRows) {
      tables.push({ rows: run.map((r) => r.map((it) => it.str)), items: run.flat() });
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}
