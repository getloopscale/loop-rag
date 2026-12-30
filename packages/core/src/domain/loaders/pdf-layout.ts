/**
 * Coordinate-aware PDF cleanup (ROADMAP-v3 M1). Pure, deterministic, no I/O and
 * NO pdfjs/unpdf import (DIP — the loader maps pdfjs `TextItem` → `PdfTextItem`).
 *
 * Two algorithms over positioned text (blueprint `pdf-noise-columns`):
 * - `stripRunningHeaders` — remove text repeated at the same top/bottom y-band
 *   across many pages (running headers/footers/page numbers, Unstract PDF-hell #4).
 * - `readingText` writes a page in the order a person reads it, with table rows on one line.
 *
 * Conservative by design (blueprint ADR D2): a short doc or a single-occurrence
 * line is never stripped, and a page without two columns of prose is never split: the
 * dangerous failure is losing body text, not leaving some noise.
 */

/** Minimal positioned-text shape mapped from pdfjs `TextItem` at the loader boundary. */
export interface PdfTextItem {
  readonly str: string;
  /** x of the item's left edge (pdfjs `transform[4]`). */
  readonly x: number;
  /** y baseline (pdfjs `transform[5]`); pdf y grows upward. */
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hasEOL: boolean;
}

const DEFAULT_MIN_PAGE_FRACTION = 0.5;
const DEFAULT_MIN_PAGES = 3;
const BAND_FRACTION = 0.12;

/** Normalize a band line for repetition matching: trim, lowercase, collapse digit runs to `#`. */
function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\d+/g, '#');
}

/** Items in the top or bottom y-band (top/bottom `BAND_FRACTION` of the page's y-range). */
function bandItems(page: readonly PdfTextItem[]): Set<PdfTextItem> {
  const band = new Set<PdfTextItem>();
  if (page.length === 0) return band;
  const ys = page.map((i) => i.y);
  const maxY = Math.max(...ys);
  const minY = Math.min(...ys);
  const range = maxY - minY;
  if (range === 0) return band; // single line — no header band
  const topThreshold = maxY - BAND_FRACTION * range;
  const bottomThreshold = minY + BAND_FRACTION * range;
  for (const it of page) if (it.y >= topThreshold || it.y <= bottomThreshold) band.add(it);
  return band;
}

/**
 * Strip running headers/footers: text whose normalized form repeats in a top/bottom
 * band on ≥ `max(minPages, ceil(minPageFraction × pages))` distinct pages. Short docs
 * (< `minPages`) are returned unchanged (never over-strip a 1–2 page doc).
 */
export function stripRunningHeaders(
  pages: readonly (readonly PdfTextItem[])[],
  opts?: { minPageFraction?: number; minPages?: number },
): PdfTextItem[][] {
  const minPageFraction = opts?.minPageFraction ?? DEFAULT_MIN_PAGE_FRACTION;
  const minPages = opts?.minPages ?? DEFAULT_MIN_PAGES;
  const total = pages.length;
  if (total < minPages) return pages.map((p) => [...p]);

  const bands = pages.map(bandItems);
  const pageCount = new Map<string, number>();
  for (const band of bands) {
    const seen = new Set<string>();
    for (const it of band) {
      const n = normalize(it.str);
      if (n.length > 0) seen.add(n);
    }
    for (const n of seen) pageCount.set(n, (pageCount.get(n) ?? 0) + 1);
  }
  const threshold = Math.max(minPages, Math.ceil(minPageFraction * total));
  const running = new Set<string>();
  for (const [n, c] of pageCount) if (c >= threshold) running.add(n);

  return pages.map((page, p) => {
    const band = bands[p]!;
    return page.filter((it) => !(band.has(it) && running.has(normalize(it.str))));
  });
}

/** Items this close belong to one cell. Wider gaps are kept in the text, so that cells stay apart. */
const CELL_GAP = 1.2;
/** A line of prose: this many letters, and more letters than anything else. */
const PROSE_LETTERS = 20;
const PROSE_SHARE = 0.6;
/** The row of dots between an entry and its figure. */
export const LEADER = /\s*(?:\.\s*){5,}/g;
/** Two columns of prose face each other when both have this many lines. */
const COLUMN_LINES = 3;

interface Segment {
  readonly left: number;
  readonly right: number;
  readonly text: string;
}
type Line = PdfTextItem[];

const end = (item: PdfTextItem): number => item.x + item.width;

/** The items of each line, from the top. A raised or lowered character stays in the line it touches. */
function linesOf(items: readonly PdfTextItem[]): Line[] {
  const lines: { y: number; height: number; items: Line }[] = [];
  for (const item of items.filter((i) => i.str.trim() !== '').sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines.at(-1);
    if (last !== undefined && last.y - item.y <= 0.5 * Math.max(last.height, item.height)) {
      last.items.push(item);
      if (item.height > last.height) Object.assign(last, { y: item.y, height: item.height });
    } else {
      lines.push({ y: item.y, height: item.height, items: [item] });
    }
  }
  return lines.map((line) => line.items.sort((a, b) => a.x - b.x));
}

function lineText(line: Line): string {
  let text = '';
  line.forEach((item, k) => {
    const previous = line[k - 1];
    if (previous !== undefined) {
      const gap = item.x - end(previous);
      const height = Math.max(item.height, previous.height);
      if (gap > CELL_GAP * height) text += '   ';
      else if (gap > 0.1 * height) text += ' ';
    }
    text += item.str;
  });
  return text.replace(LEADER, '   ').trimEnd();
}

function segmentsOf(line: Line): Segment[] {
  const groups: Line[] = [];
  for (const item of line) {
    const previous = groups.at(-1)?.at(-1);
    if (previous !== undefined && item.x - end(previous) <= CELL_GAP * Math.max(item.height, previous.height)) groups.at(-1)!.push(item);
    else groups.push([item]);
  }
  return groups.map((group) => ({ left: group[0]!.x, right: Math.max(...group.map(end)), text: lineText(group) }));
}

function isProse(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  return letters >= PROSE_LETTERS && letters / text.replace(/\s/g, '').length >= PROSE_SHARE;
}

/** A row with a label on the left of `x`, and only figures on the right. */
function isTableRow(line: readonly Segment[], x: number): boolean {
  const right = line.filter((s) => s.left >= x);
  return right.length > 0 && right.length < line.length && right.every((s) => /\d/.test(s.text) && !/\p{L}{3}/u.test(s.text));
}

/**
 * The space between two columns of text: where it is, and the lines it runs through. A table has the
 * same space between its labels and its figures, so only prose on both sides makes two columns, and
 * two table rows in a row end them.
 */
function gutterOf(lines: readonly Line[]): { x: number; from: number; to: number } | undefined {
  const segments = lines.map(segmentsOf);
  const candidates = new Set(segments.flatMap((line) => line.filter((s) => isProse(s.text)).map((s) => Math.round(s.left) - 1)));
  let best: { x: number; from: number; to: number; score: number } | undefined;
  for (const x of candidates) {
    let run = { left: 0, right: 0, from: -1, to: -1 };
    const close = (): void => {
      const score = Math.min(run.left, run.right);
      if (score >= COLUMN_LINES && score > (best?.score ?? 0)) best = { x, from: run.from, to: run.to, score };
      run = { left: 0, right: 0, from: -1, to: -1 };
    };
    const table = segments.map((line) => isTableRow(line, x));
    segments.forEach((line, k) => {
      if (line.some((s) => s.left < x && s.right > x)) return close();
      if (table[k] === true && (table[k - 1] === true || table[k + 1] === true)) return close();
      const prose = line.filter((s) => isProse(s.text));
      if (prose.length === 0) return;
      if (run.from < 0) run.from = k;
      run.to = k;
      if (prose.some((s) => s.right <= x)) run.left += 1;
      if (prose.some((s) => s.left >= x)) run.right += 1;
    });
    close();
  }
  return best;
}

function read(lines: readonly Line[]): string[] {
  const gutter = gutterOf(lines);
  if (gutter === undefined) return lines.map(lineText);
  const { x, from, to } = gutter;
  const inside = lines.slice(from, to + 1).flat();
  return [
    ...read(lines.slice(0, from)),
    ...read(linesOf(inside.filter((item) => item.x < x))),
    ...read(linesOf(inside.filter((item) => item.x >= x))),
    ...read(lines.slice(to + 1)),
  ];
}

/**
 * The text of a page as a person reads it: line by line, and one column after the other where two
 * columns of prose face each other. The label and the figures of a table row stay on one line.
 */
export function readingText(items: readonly PdfTextItem[]): string {
  return read(linesOf(items)).join('\n');
}
