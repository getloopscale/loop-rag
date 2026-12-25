/**
 * #91 T1.1 — the automated table false-positive regression guardrail the issue's DoD
 * called for ("the table_false_positives metric of the probe as a guardrail"). It runs the
 * LIVE `reconstructTables` (the shipped Guards A/B/C — UNTOUCHED) over committed
 * corpus-representative geometry and judges its output with the INDEPENDENT
 * `isGenuineDataTable` oracle:
 *
 *   FP=0     — every table the loader emits passes the oracle (a bullet-list / prose run
 *              re-emitted as a table would FAIL the oracle → this test FAILS).
 *   recall   — the real genuine financial grids from the committed pdf-ceiling-probe.json
 *              are STILL emitted (a Guard over-tightening that drops them → this test FAILS).
 *
 * CI-safe (ADR D2): committed geometry fixtures + the tracked baseline JSON only — never
 * the gitignored corpus PDFs (the #103 silent-skip lesson). This automates the audit's
 * one-time manual 153→53 / 53→53 proof.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isGenuineDataTable } from './genuine-table-oracle.js';
import { reconstructTables } from './pdf-tables.js';
import type { PdfTextItem } from './pdf-layout.js';

function cell(str: string, x: number, y: number): PdfTextItem {
  return { str, x, y, width: str.length * 6, height: 10, hasEOL: false };
}
function runFromRows(rows: string[][], xs: number[], topY = 700, dy = 20): PdfTextItem[] {
  return rows.flatMap((row, r) => row.map((s, c) => cell(s, xs[c]!, topY - r * dy)));
}
/** Evenly-spaced column x-positions for an n-column grid. */
const widthsFor = (ncols: number): number[] => Array.from({ length: ncols }, (_, i) => 50 + i * 120);

// Known #91 false-positive shapes (the defect: bullet lists + multi-column prose that the
// pre-fix heuristic emitted as tables). Exact shapes from pdf-ceiling-probe.json samples.
const FP_SHAPES: { name: string; rows: string[][] }[] = [
  {
    name: 'lyft bullet-list risk factors',
    rows: [
      ['•', 'the demand for our platform or for Transportation'],
      ['•', 'our ability to attract and retain drivers and riders'],
      ['•', 'our ability to develop new offerings and features'],
    ],
  },
  {
    name: 'ordinal-marker list',
    rows: [
      ['1)', 'first bounded corrective retrieval consideration here'],
      ['2)', 'second consideration spanning a full line of prose text'],
      ['3)', 'third consideration also written as a prose sentence'],
    ],
  },
  {
    // ≥ 3 rows so the run survives reconstructTables' DEFAULT_MIN_ROWS gate and actually
    // reaches Guard B (LONG_TEXT_MEDIAN_CHARS) — this shape exists to exercise Guard B at
    // the LIVE loader, not just at the oracle (review MEDIUM). Both columns are long prose.
    name: 'billionaires two-column prose',
    rows: [
      ['assets to get a final ranking of the wealthiest people', 'The rankings are published annually by the magazine'],
      ['each estimate is reviewed by a dedicated team here', 'Annual rankings reflect changes in net worth yearly'],
      ['the methodology accounts for currency and market swings', 'Sources include filings, interviews, and public records'],
    ],
  },
];

/** Real genuine data tables from the committed (tracked) probe baseline — the recall corpus. */
function committedGenuineSamples(): string[][][] {
  const p = fileURLToPath(new URL('../../../eval/baselines/pdf-ceiling-probe.json', import.meta.url));
  const probe = JSON.parse(readFileSync(p, 'utf-8')) as {
    results: { hi_res?: { table_samples?: string[][][] } }[];
  };
  const samples = probe.results.flatMap((r) => r.hi_res?.table_samples ?? []);
  // Keep only well-formed grids (≥ 2 rows, ≥ 2 cols) — the genuine financial tables.
  return samples.filter((s) => s.length >= 2 && (s[0]?.length ?? 0) >= 2);
}

describe('pdf table FP=0 regression guardrail (#91)', () => {
  it('FP=0 — every table the live loader emits over known FP shapes is oracle-genuine', () => {
    for (const shape of FP_SHAPES) {
      const tables = reconstructTables(runFromRows(shape.rows, widthsFor(shape.rows[0]!.length)));
      // The shipped Guards A/B/C emit NO table for a bullet/prose run...
      expect(tables, `${shape.name}: a false-positive table was emitted`).toHaveLength(0);
      // ...and the FP=0 catch: if a guard regresses and DOES emit over an FP shape, that
      // emitted table fails the independent oracle here (dormant while the guards hold).
      expect(tables.every((t) => isGenuineDataTable(t.rows))).toBe(true);
    }
  });

  it('recall — the real genuine financial grids from the committed baseline are still emitted', () => {
    const genuine = committedGenuineSamples();
    expect(genuine.length, 'no genuine table_samples in the committed baseline').toBeGreaterThanOrEqual(2);
    for (const rows of genuine) {
      const tables = reconstructTables(runFromRows(rows, widthsFor(rows[0]!.length)));
      // A genuine grid must still reconstruct into ≥ 1 table...
      expect(tables.length, 'a genuine table was dropped (recall regression)').toBeGreaterThanOrEqual(1);
      // ...and every emitted table must itself be oracle-genuine (no garbling into an FP).
      expect(tables.every((t) => isGenuineDataTable(t.rows))).toBe(true);
    }
  });
});
