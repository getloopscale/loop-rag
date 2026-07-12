/**
 * #91 T0.1 — the independent genuine-table oracle. Pins the content check that the
 * automated FP regression guard (pdf-table-fp-regression.test.ts) judges the loader with.
 */
import { describe, expect, it } from 'vitest';

import { isGenuineDataTable } from './genuine-table-oracle.js';

describe('isGenuineDataTable (#91 oracle)', () => {
  it('oracle_flags_genuine_financial_grid', () => {
    // Real shape from lyft_2021 hi_res.table_samples (pdf-ceiling-probe.json).
    expect(
      isGenuineDataTable([
        ['General and administrative', '915,638', '946,127', '1,186,093'],
        ['Total costs and expenses', '4,290,755', '4,173,063', '6,318,440'],
        ['Loss from operations', '(1,082,432)', '(1,001,724)', '(1,935,704)'],
      ]),
    ).toBe(true);
  });

  it('oracle_rejects_bullet_list', () => {
    expect(
      isGenuineDataTable([
        ['•', 'the demand for our platform or for Transportation'],
        ['•', 'our ability to attract and retain drivers and riders'],
        ['•', 'our ability to develop new offerings and features'],
      ]),
    ).toBe(false);
  });

  it('oracle_rejects_two_column_prose', () => {
    // Two columns, each a long prose paragraph (median length ≥ 40) → not a table.
    expect(
      isGenuineDataTable([
        ['assets to get a final ranking of the wealthiest people', 'The rankings are published annually by the magazine'],
        ['each estimate is reviewed by a dedicated team of reporters', 'Annual rankings reflect changes in net worth over time'],
      ]),
    ).toBe(false);
  });

  it('oracle_rejects_single_data_column', () => {
    // An ordinal-marker column (stripped) + ONE data column → < 2 real columns → false.
    expect(isGenuineDataTable([['1)', '847,000'], ['2)', '120,000'], ['3)', '54,000']])).toBe(false);
  });

  it('oracle_rejects_constant_columns', () => {
    // Two real columns but every column is constant down the rows → no information → false.
    expect(
      isGenuineDataTable([
        ['Same', 'Value'],
        ['Same', 'Value'],
        ['Same', 'Value'],
      ]),
    ).toBe(false);
  });

  it('oracle_rejects_empty', () => {
    expect(isGenuineDataTable([])).toBe(false);
  });
});
