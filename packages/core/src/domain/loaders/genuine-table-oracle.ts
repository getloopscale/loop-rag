/**
 * Sound genuine-table classifier (#91 regression oracle).
 *
 * A CONTENT check on a reconstructed grid, INDEPENDENT of `reconstructTables`' own
 * emission guards (it re-derives "is this a data table?" from scratch rather than
 * importing the loader's predicates — ADR D1). That independence is what makes it a
 * valid regression judge: the loader's emission guards and this oracle must AGREE on
 * the corpus (every emitted table is genuine → FP=0). It correctly reclassifies
 * bullet-list "tables" as non-genuine, which the old `table_false_positives` proxy
 * could not (the proxy counted a bullet `•` as a populated cell).
 *
 * Extracted verbatim from `eval/pdf-ceiling-probe.ts` (#91) so the oracle is a
 * first-class, unit-tested, reusable module instead of a duplicate trapped in a
 * 0-assertion eval runner. The probe and the automated FP regression guard share it.
 */

/** A cell is a marker (bullet / ordinal) — decoration, not tabular data. Independent copy
 * of the `pdf-tables.ts` MARKER_RE by design (ADR D1) — an independent oracle, not a re-export. */
const MARKER_RE =
  /^\s*(?:[•·▪▫◦‣∙◆◇○●■□▶►▸▹➤➜➔➙→⇒»›★☆✓✔*–—\-]|\(?[0-9]{1,2}[.)]|\(?[a-z][.)]|\(?[ivxlc]+[.)])\s*$/i;

function median(arr: number[]): number {
  return arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 0;
}

/**
 * `true` only for a genuine data grid: strip marker/whitespace columns, then require
 * ≥ 2 surviving (data) columns, not-all-long-text (else it is prose), and at least one
 * column that varies down the rows (else it carries no information).
 */
export function isGenuineDataTable(rows: readonly string[][]): boolean {
  if (rows.length === 0) return false;
  const ncols = Math.max(...rows.map((r) => r.length));
  const realCols: number[] = [];
  for (let k = 0; k < ncols; k++) {
    const cells = rows.map((r) => r[k] ?? '');
    const nonData = cells.filter((c) => c.trim() === '' || MARKER_RE.test(c)).length;
    if (nonData / cells.length < 0.8) realCols.push(k);
  }
  if (realCols.length < 2) return false;
  const allLong = realCols.every((k) => median(rows.map((r) => (r[k] ?? '').trim().length)) >= 40);
  if (allLong) return false;
  return realCols.some((k) => new Set(rows.map((r) => (r[k] ?? '').trim())).size >= 2);
}
