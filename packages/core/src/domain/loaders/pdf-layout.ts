/**
 * Coordinate-aware PDF cleanup (ROADMAP-v3 M1). Pure, deterministic, no I/O and
 * NO pdfjs/unpdf import (DIP — the loader maps pdfjs `TextItem` → `PdfTextItem`).
 *
 * Two algorithms over positioned text (blueprint `pdf-noise-columns`):
 * - `stripRunningHeaders` — remove text repeated at the same top/bottom y-band
 *   across many pages (running headers/footers/page numbers, Unstract PDF-hell #4).
 * - `orderReadingColumns` — linearize multi-column pages into human reading order
 *   by x-gap clustering (Unstract #2), a no-op on single-column pages.
 *
 * Conservative by design (blueprint ADR D2): a short doc or a single-occurrence
 * line is never stripped; a page with no column gap is never re-split — the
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
const DEFAULT_COLUMN_GAP_FACTOR = 8;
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

/**
 * Order items into human reading order. Detects columns by large x-gaps between
 * item x-centers (gap > `columnGapFactor × medianCharWidth`); orders columns
 * left→right, and within a column top→bottom. A page with no significant x-gap is
 * a single column → plain top→bottom (a no-op on already-ordered single columns).
 */
export function orderReadingColumns(
  items: readonly PdfTextItem[],
  opts?: { columnGapFactor?: number },
): PdfTextItem[] {
  if (items.length <= 1) return [...items];
  const gapFactor = opts?.columnGapFactor ?? DEFAULT_COLUMN_GAP_FACTOR;

  const charWidths = items
    .map((i) => i.width / Math.max(1, i.str.length))
    .filter((w) => w > 0)
    .sort((a, b) => a - b);
  const medianCharWidth = charWidths.length > 0 ? charWidths[Math.floor(charWidths.length / 2)]! : 1;
  const gapThreshold = gapFactor * medianCharWidth;

  const centers = items.map((i) => i.x + i.width / 2).sort((a, b) => a - b);
  const boundaries: number[] = [];
  for (let k = 1; k < centers.length; k++) {
    const gap = centers[k]! - centers[k - 1]!;
    if (gap > gapThreshold) boundaries.push((centers[k]! + centers[k - 1]!) / 2);
  }

  const columnOf = (i: PdfTextItem): number => {
    const c = i.x + i.width / 2;
    let col = 0;
    for (const b of boundaries) if (c > b) col += 1;
    return col;
  };

  return [...items].sort((a, b) => {
    const ca = columnOf(a);
    const cb = columnOf(b);
    if (ca !== cb) return ca - cb; // column left→right
    if (b.y !== a.y) return b.y - a.y; // within column top→bottom (pdf y grows upward)
    return a.x - b.x; // tie-break left→right
  });
}

/** Join positioned items into text: newline on explicit EOL or a downward y-jump, else a space. */
export function itemsToText(items: readonly PdfTextItem[]): string {
  let out = '';
  for (let k = 0; k < items.length; k++) {
    const it = items[k]!;
    out += it.str;
    const next = items[k + 1];
    if (!next) break;
    out += it.hasEOL || Math.abs(next.y - it.y) > it.height ? '\n' : ' ';
  }
  return out;
}
