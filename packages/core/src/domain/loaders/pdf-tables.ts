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
import { LEADER, type PdfTextItem } from './pdf-layout.js';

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

/** What a table has at one place: its text, and the items it is made of. Its place is that of the text. */
interface Cell extends PdfTextItem {
  readonly parts: readonly PdfTextItem[];
}

const CURRENCY = /^(?:[A-Z]{0,2}\$|[€£¥])$/u;
const SIGN_AFTER = /^[%)]+$/u;

/**
 * The cells of a row. A blank item and a row of dots are not cells, and a sign that stands apart from its
 * figure is a part of it. Counted, they would keep the first row of figures, `$ 1,204`, out of the table.
 */
function cellsOf(row: readonly PdfTextItem[]): Cell[] {
  const cells: Cell[] = [];
  let currency: PdfTextItem | undefined;
  for (const item of row) {
    const str = item.str.replace(LEADER, ' ').trim();
    const last = cells.at(-1);
    if (str === '') continue;
    if (currency !== undefined && /^[(-]?[\d—–-]/u.test(str)) {
      cells.push({ ...item, str: `${currency.str.trim()}${str}`, parts: [currency, item] });
      currency = undefined;
      continue;
    }
    if (currency !== undefined) cells.push({ ...currency, parts: [currency] });
    currency = undefined;
    if (CURRENCY.test(str)) currency = item;
    else if (last !== undefined && SIGN_AFTER.test(str) && /\d$/u.test(last.str)) {
      cells[cells.length - 1] = { ...last, str: last.str + str, width: item.x + item.width - last.x, parts: [...last.parts, item] };
    } else cells.push({ ...item, str, parts: [item] });
  }
  if (currency !== undefined) cells.push({ ...currency, parts: [currency] });
  return cells;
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
function columnsAlign(run: readonly Cell[][]): boolean {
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
function realColumnIndices(run: readonly Cell[][]): number[] {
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
function isAllLongText(run: readonly Cell[][], realCols: readonly number[]): boolean {
  return realCols.every((k) => medianCellLen(run.map((r) => r[k]!.str)) >= LONG_TEXT_MEDIAN_CHARS);
}

/**
 * Guard C (#91): a data column varies down the rows. A run whose every surviving column is
 * constant carries no information (decoration / a marker glyph that escaped MARKER_RE) → reject.
 * Defense-in-depth backstop to Guard A.
 */
function hasVaryingColumn(run: readonly Cell[][], realCols: readonly number[]): boolean {
  return realCols.some((k) => new Set(run.map((r) => r[k]!.str.trim())).size >= 2);
}

/** The names of the columns are at most this many rows above the figures, and this many heights of a line. */
const NAME_ROWS = 4;
const NAME_GAP = 3;
/** Names in two rows, `Fiscal` over `2004`, are read as one. */
const NAME_LINES = 2;
const NAME_CHARS = 40;

const FIGURE = /^[($€£\s-]*\d[\d.,\s]*[)%]*$/u;
const YEAR = /^(?:19|20)\d\d$/u;
const isFigure = (text: string): boolean => FIGURE.test(text) && !YEAR.test(text.trim());

/**
 * The text of each column when every item of `row` is over a column of its own, and no text when one is
 * not. A name is centered or ends where the figures end, so what counts is how much the two overlap.
 */
function namesOver(row: readonly Cell[], columns: readonly (readonly [left: number, right: number])[]): string[] | undefined {
  const names = columns.map(() => '');
  if (row.length < 2) return undefined;
  for (const { x, width, str } of row) {
    const shared = columns.map(([left, right]) => Math.min(right, x + width) - Math.max(left, x));
    const most = Math.max(...shared);
    const column = shared.indexOf(most);
    if (most <= 0 || names[column] !== '' || str.length > NAME_CHARS || isFigure(str)) return undefined;
    names[column] = str;
  }
  return names;
}

/**
 * The names of the columns of a table that starts with figures. Nothing is over its labels, so that row
 * has fewer cells and is not a part of the run. Without it, nobody can tell the year of a figure.
 */
function namesAbove(
  above: readonly Cell[][],
  run: readonly Cell[][],
  realCols: readonly number[],
): { names: string[]; items: PdfTextItem[] } | undefined {
  if (!realCols.slice(1).some((k) => isFigure(run[0]![k]!.str))) return undefined;
  const columns = realCols.map((k) => {
    const items = run.flatMap((row) => row[k]!.parts);
    return [Math.min(...items.map((item) => item.x)), Math.max(...items.map((item) => item.x + item.width))] as const;
  });
  const found: { names: string[]; row: Cell[] }[] = [];
  let below = run[0]![0]!;
  for (const row of above.slice(-NAME_ROWS).reverse()) {
    if (row[0]!.y - below.y > NAME_GAP * below.height) break;
    below = row[0]!;
    const names = namesOver(row, columns);
    if (names !== undefined) found.unshift({ names, row });
    else if (found.length > 0 || row.length > 1) break;
    if (found.length === NAME_LINES) break;
  }
  if (found.length === 0) return undefined;
  return {
    names: columns.map((_, k) => found.map(({ names }) => names[k]).filter((name) => name !== '').join(' ')),
    items: found.flatMap(({ row }) => row.flatMap((cell) => cell.parts)),
  };
}

/** Prose has lines of this many characters or more. Most of them fill the column, and some continue a sentence. */
const PROSE_CHARS = 25;
const FULL_LINE = 0.85;

/** Text that runs beside a table is not a column of it. The labels of a table have different lengths. */
function isProse(cells: readonly Cell[]): boolean {
  const widest = Math.max(...cells.map((cell) => cell.width));
  const full = cells.filter((cell) => cell.width >= FULL_LINE * widest).length;
  const continues = cells.filter((cell) => /^\p{Ll}+[ ,]/u.test(cell.str)).length;
  return medianCellLen(cells.map((cell) => cell.str)) >= PROSE_CHARS && full * 3 >= cells.length * 2 && continues * 3 >= cells.length;
}

/** Detect aligned grids among the items and return them as reconstructed tables. */
export function reconstructTables(
  items: readonly PdfTextItem[],
  opts?: { minRows?: number },
): ReconstructedTable[] {
  const minRows = opts?.minRows ?? DEFAULT_MIN_ROWS;
  const rows = groupIntoRows(items).map(cellsOf).filter((row) => row.length > 0);
  const tables: ReconstructedTable[] = [];

  let i = 0;
  let free = 0; // the first row that no table has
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
    const dataCols = realColumnIndices(run);
    const prose = dataCols.filter((k) => isProse(run.map((r) => r[k]!)));
    const realCols = dataCols.filter((k) => !prose.includes(k));
    const taken = run.flatMap((r) => r.filter((_, k) => !prose.includes(k)).flatMap((cell) => cell.parts));
    if (
      run.length >= minRows &&
      realCols.length >= 2 &&
      !isAllLongText(run, realCols) &&
      hasVaryingColumn(run, realCols)
    ) {
      const grid = run.map((r) => realCols.map((k) => r[k]!.str));
      const named = namesAbove(rows.slice(free, i), run, realCols);
      tables.push(
        named === undefined
          ? { rows: grid, items: taken }
          : { rows: [named.names, ...grid], items: [...named.items, ...taken] },
      );
      i = j;
      free = j;
    } else {
      i += 1;
    }
  }
  return tables;
}
