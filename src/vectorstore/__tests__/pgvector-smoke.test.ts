import { describe, expect, it } from 'vitest';

import { toSql as pgvectorToSql } from 'pgvector';

const toSql = (v: number[]): string => pgvectorToSql(v) as string;

describe('pgvector npm dep (R1.4 T0.6 / EC-8)', () => {
  it('pgvector.toSql returns compact array format for integers', () => {
    // R1.4 EC-8: exact format — no spaces, no surrounding quotes.
    // Required for R0.2 customType compat: existing schema toDriver produced
    // `'[1,2,3]'` via inline join(','). pgvector.toSql MUST match.
    expect(toSql([1, 2, 3])).toBe('[1,2,3]');
  });

  it('pgvector.toSql handles floats without coercion artifacts', () => {
    // R1.4 EC-8: floats stay as floats — no `.0` appended; no rounding.
    expect(toSql([0.1, 0.2, 0.3])).toBe('[0.1,0.2,0.3]');
  });

  it('pgvector.toSql handles a 1536-dim vector (R0.2 schema width)', () => {
    const vec = new Array(1536).fill(0).map((_, i) => i / 1536);
    const sql = toSql(vec);
    expect(sql.startsWith('[')).toBe(true);
    expect(sql.endsWith(']')).toBe(true);
    expect(sql.split(',').length).toBe(1536);
  });
});
