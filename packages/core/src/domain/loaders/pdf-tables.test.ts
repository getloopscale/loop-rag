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
