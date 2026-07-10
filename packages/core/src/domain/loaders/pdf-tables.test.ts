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
