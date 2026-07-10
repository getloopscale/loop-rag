import { describe, expect, it } from 'vitest';

import type { PdfTextItem } from './pdf-layout.js';
import { reconstructTables } from './pdf-tables.js';

/** An item at (x,y) with a width proportional to its text. */
function cell(str: string, x: number, y: number): PdfTextItem {
  return { str, x, y, width: str.length * 6, height: 10, hasEOL: false };
}

/** A 3-row × 2-col aligned grid (left col x≈50, right col x≈300), top→bottom. */
function alignedTable(): PdfTextItem[] {
  return [
    cell('Name', 50, 700), cell('Age', 300, 700),
    cell('Alice', 50, 680), cell('30', 300, 680),
    cell('Bob', 50, 660), cell('25', 300, 660),
  ];
}

describe('reconstructTables (M4 tier-1 — pure geometry)', () => {
  it('test_detects_aligned_grid_as_table', () => {
    const tables = reconstructTables(alignedTable());
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toEqual([
      ['Name', 'Age'],
      ['Alice', '30'],
      ['Bob', '25'],
    ]);
  });

  it('test_prose_is_not_a_table', () => {
    // Single-column prose (one item per row) → not a table.
    const prose = [cell('first line of prose', 50, 700), cell('second line here', 50, 680), cell('third line too', 50, 660)];
    expect(reconstructTables(prose)).toEqual([]);
  });

  it('test_two_row_block_is_not_a_table', () => {
    // Only 2 aligned rows → below the min-rows floor (avoid false positives on a header + one line).
    const twoRows = [cell('H1', 50, 700), cell('H2', 300, 700), cell('a', 50, 680), cell('b', 300, 680)];
    expect(reconstructTables(twoRows)).toEqual([]);
  });

  it('test_isolates_table_from_surrounding_prose', () => {
    const mixed = [
      cell('Some intro paragraph', 50, 760), // prose row (1 col)
      cell('Name', 50, 700), cell('Age', 300, 700), // table starts
      cell('Alice', 50, 680), cell('30', 300, 680),
      cell('Bob', 50, 660), cell('25', 300, 660),
      cell('A closing paragraph', 50, 600), // prose row (1 col)
    ];
    const tables = reconstructTables(mixed);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows).toHaveLength(3); // only the 3 aligned rows
    expect(tables[0]!.rows[0]).toEqual(['Name', 'Age']);
  });

  it('test_empty_input_is_empty', () => {
    expect(reconstructTables([])).toEqual([]);
  });
});

/** A bullet-list row: `["•", " ", "<text>"]` (marker col + whitespace gutter + prose) — the T1 FP class. */
function bulletRow(text: string, y: number): PdfTextItem[] {
  return [cell('•', 50, y), cell(' ', 70, y), cell(text, 100, y)];
}

describe('reconstructTables — Guard A (marker/whitespace column strip) [#91 T1.1]', () => {
  it('test_guardA_bullet_column_run_is_not_a_table', () => {
    const run = [
      ...bulletRow('the demand for our platform', 700),
      ...bulletRow('our ability to attract drivers', 680),
      ...bulletRow('our ability to develop new products', 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0); // after strip, 1 real column → rejected
  });

  it('test_guardA_ordinal_marker_column_stripped', () => {
    const run = [
      cell('1.', 50, 700), cell('first obligation described at length', 100, 700),
      cell('2.', 50, 680), cell('second obligation described at length', 100, 680),
      cell('3.', 50, 660), cell('third obligation described at length', 100, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0); // ordinal col stripped → 1 real col → rejected
  });

  it('test_guardA_leading_bullet_with_two_value_columns_survives', () => {
    const run = [
      cell('•', 50, 700), cell('Alice', 100, 700), cell('30', 300, 700),
      cell('•', 50, 680), cell('Bob', 100, 680), cell('25', 300, 680),
      cell('•', 50, 660), cell('Cara', 100, 660), cell('41', 300, 660),
    ];
    const tables = reconstructTables(run);
    expect(tables).toHaveLength(1); // marker col stripped, 2 real value columns remain
    expect(tables[0]!.rows[0]).toEqual(['Alice', '30']); // marker column removed from the grid
  });

  it('test_marker_regex_matches_markers_not_data', () => {
    // Asserted indirectly: a column of these is stripped; a column of data is kept.
    const markerCol = [
      cell('▪', 50, 700), cell('data one that is a real value', 100, 700),
      cell('▪', 50, 680), cell('data two that is a real value', 100, 680),
      cell('▪', 50, 660), cell('data three that is a real value', 100, 660),
    ];
    expect(reconstructTables(markerCol)).toHaveLength(0); // ▪ stripped → 1 real col
  });
});

describe('reconstructTables — Guard B (long-text prose column reject) [#91 T1.2]', () => {
  it('test_guardB_two_column_prose_is_not_a_table', () => {
    // Both columns are long sentences (mathpaper T3) → passes Guard A (2 real cols), Guard B rejects.
    const run = [
      cell('tion for our method denoted Game Ridge Rider approach', 50, 700), cell('Our method Game Ridge Rider branches from these points', 320, 700),
      cell('of dynamical systems cover diverse solution concepts', 50, 680), cell('we look at a higher dimensional bifurcation structure', 320, 680),
      cell('EVecs corresponds to symmetries in iterated play here', 50, 660), cell('able to find a diverse set of strategies in the game', 320, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_guardA_strips_single_prose_column_after_empty_gutter_strip', () => {
    // billionaires T2: `["", "<long prose>"]` — gutter stripped by Guard A leaves 1 prose col → no table.
    const run = [
      cell('', 50, 700), cell('assets to get a final estimate of an individual net worth', 120, 700),
      cell('', 50, 680), cell('prices fluctuate rapidly so the estimate changes daily now', 120, 680),
      cell('', 50, 660), cell('from their situation when the ranking snapshot was taken', 120, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_guardB_mixed_label_and_numeric_table_survives', () => {
    // A long label column + a short numeric column → NOT every column is long → preserved (§4.3).
    const run = [
      cell('A fairly long descriptive line item label here', 50, 700), cell('17,455', 400, 700),
      cell('Another long descriptive line item label there', 50, 680), cell('9,351', 400, 680),
      cell('Yet another long descriptive line item shown', 50, 660), cell('8,104', 400, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(1); // numeric column median short → guard does not fire
  });

  it('test_guardB_uses_median_not_max', () => {
    // One long footnote cell in an otherwise-short column → median short → table survives.
    const run = [
      cell('Rev', 50, 700), cell('100', 300, 700),
      cell('COGS', 50, 680), cell('40', 300, 680),
      cell('A very long footnote explaining revenue recognition policy in full detail here', 50, 660), cell('60', 300, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(1); // median of col-0 lengths (3,4,77) = 4 → not long
  });
});

describe('reconstructTables — Guard C (value-diversity backstop) [#91 T1.3]', () => {
  it('test_guardC_all_constant_columns_is_not_a_table', () => {
    // A novel glyph "→" (NOT in MARKER_RE) survives Guard A; both columns constant → no data → rejected.
    const run = [
      cell('→', 50, 700), cell('→', 300, 700),
      cell('→', 50, 680), cell('→', 300, 680),
      cell('→', 50, 660), cell('→', 300, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_guardC_varying_column_survives', () => {
    // Regression: the canonical aligned grid (Name/Age varies) still returns a table.
    expect(reconstructTables(alignedTable())).toHaveLength(1);
  });
});

describe('reconstructTables — review-fix: exotic-marker precision + boundaries [#91]', () => {
  it('test_guardA_arrow_bullet_column_is_not_a_table', () => {
    // Review FINDING 1: an exotic pointer glyph "►" (not a standard bullet) leading a prose column.
    // Must be treated as a marker so the run collapses to 1 real column → rejected.
    const run = [
      cell('►', 50, 700), cell('the demand for our platform kept expanding steadily now', 100, 700),
      cell('►', 50, 680), cell('our ability to attract and retain drivers is important', 100, 680),
      cell('►', 50, 660), cell('our ability to develop new offerings and grow revenue', 100, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_guardB_median_exactly_40_rejects', () => {
    // Edge (§4.1): median cell length EXACTLY 40 on every surviving column → prose → rejected (≥ 40).
    const s40a = 'a'.repeat(40);
    const s40b = 'b'.repeat(40);
    const run = [
      cell(`${s40a}1`.slice(0, 40), 50, 700), cell(`${s40b}1`.slice(0, 40), 320, 700),
      cell(`${s40a}2`.slice(0, 40), 50, 680), cell(`${s40b}2`.slice(0, 40), 320, 680),
      cell(`${s40a}3`.slice(0, 40), 50, 660), cell(`${s40b}3`.slice(0, 40), 320, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_guardB_median_39_survives', () => {
    // Edge (§4.1): first VALID value past the boundary — median 39 (< 40) → NOT prose → table survives.
    const run = [
      cell(`${'a'.repeat(38)}1`, 50, 700), cell(`${'b'.repeat(38)}1`, 320, 700),
      cell(`${'a'.repeat(38)}2`, 50, 680), cell(`${'b'.repeat(38)}2`, 320, 680),
      cell(`${'a'.repeat(38)}3`, 50, 660), cell(`${'b'.repeat(38)}3`, 320, 660),
    ];
    expect(reconstructTables(run)).toHaveLength(1); // each cell is 39 chars → median 39 < 40
  });

  it('test_guardA_marker_ratio_at_0_8_boundary_strips_column', () => {
    // Edge (§4.1): a column that is exactly 80% markers (4/5) is dropped (keep-condition is `< 0.8`).
    const run = [
      cell('•', 50, 720), cell('Alice', 100, 720), cell('30', 300, 720),
      cell('•', 50, 700), cell('Bob', 100, 700), cell('25', 300, 700),
      cell('•', 50, 680), cell('Cara', 100, 680), cell('41', 300, 680),
      cell('•', 50, 660), cell('Dan', 100, 660), cell('52', 300, 660),
      cell('X', 50, 640), cell('Eve', 100, 640), cell('19', 300, 640), // 4/5 markers in col-0 → 0.8 → dropped
    ];
    const tables = reconstructTables(run);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows[0]).toEqual(['Alice', '30']); // 0.8-marker column dropped, 2 data cols remain
  });
});

/** Build a run from an array of string-rows at fixed column x-positions (faithful to probe samples). */
function runFromRows(rowsOfStrings: string[][], xs: number[], topY = 700, dy = 20): PdfTextItem[] {
  return rowsOfStrings.flatMap((row, r) => row.map((s, c) => cell(s, xs[c]!, topY - r * dy)));
}

describe('reconstructTables — FP corpus regression (real probe samples) [#91 T2.1]', () => {
  it('test_corpus_lyft_bullet_sample_yields_no_table', () => {
    // Exact lyft_2021 T1 shape: ["•", " ", "<prose>"] × 3 (pdf-ceiling-probe.json).
    const run = runFromRows(
      [
        ['•', ' ', 'the demand for our platform or for Transportation'],
        ['•', ' ', 'our ability to attract and retain drivers and riders'],
        ['•', ' ', 'our ability to develop new offerings and features'],
      ],
      [50, 70, 100],
    );
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_corpus_billionaires_prose_sample_yields_no_table', () => {
    // Exact billionaires_page T2 shape: ["", "<long prose>"] × 3.
    const run = runFromRows(
      [
        ['', 'assets to get a final estimate of an individual net worth'],
        ['', 'prices fluctuate rapidly, an individual position changes'],
        ['', 'from their situation when the list was compiled that year'],
      ],
      [50, 120],
    );
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_corpus_mathpaper_2col_prose_sample_yields_no_table', () => {
    // Exact mathpaper T3 shape: ["<long>", "<long>"] × 3 (2-column academic prose).
    const run = runFromRows(
      [
        ['tion for our method – denoted Game Ridge Rider approach', 'Our method, Game Ridge Rider (GRR) branches out from these'],
        ['(GRR) – by leveraging machinery from the hypothesis here', 'novel bifurcation points along the computed trajectory now'],
        ['of dynamical systems. Finally, we empirically show that', 'cover diverse solutions in these iterated game settings'],
      ],
      [50, 320],
    );
    expect(reconstructTables(run)).toHaveLength(0);
  });

  it('test_corpus_irs1040_short_token_grid_still_a_table', () => {
    // irs_1040 canary (§4.4): "(3)"/"(4)"/"(5)" are ordinal markers → stripped; empty/whitespace cols
    // stripped; the two short-token label columns (col-0, col-4) survive → genuine table preserved.
    const run = runFromRows(
      [
        ['than four', '', '(3)', ' ', 'SSN'],
        ['dependents,', '', '(4)', ' ', 'Relationship'],
        ['see instructions', '', '(5)', ' ', 'Check if lived'],
      ],
      [50, 150, 180, 230, 260],
    );
    const tables = reconstructTables(run);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.rows[0]).toEqual(['than four', 'SSN']); // only the 2 surviving data columns
  });
});
