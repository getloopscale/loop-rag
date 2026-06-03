import { describe, expect, it } from 'vitest';

import {
  composeFilter,
  FILTER_DEPTH_CAP,
} from '../../../../src/retrievers/_internal/filter-composer.js';
import { RetrieverError } from '../../../../src/retrievers/types.js';

describe('composeFilter (T1.2)', () => {
  it('empty / undefined filter returns no WHERE clause', () => {
    expect(composeFilter(undefined, 1)).toEqual({ where: '', params: [] });
    expect(composeFilter({}, 1)).toEqual({ where: '', params: [] });
  });

  it('bare value uses implicit $eq with parameterized key + value (EC-2)', () => {
    const r = composeFilter({ dept: 'sales' }, 1);
    expect(r.where).toBe('metadata->>$1::text = $2::text');
    expect(r.params).toEqual(['dept', 'sales']);
  });

  it('$eq is equivalent to bare value', () => {
    const r = composeFilter({ dept: { $eq: 'sales' } }, 1);
    expect(r.where).toBe('metadata->>$1::text = $2::text');
    expect(r.params).toEqual(['dept', 'sales']);
  });

  it('$ne emits SQL <> operator', () => {
    const r = composeFilter({ dept: { $ne: 'mkt' } }, 1);
    expect(r.where).toBe('metadata->>$1::text <> $2::text');
    expect(r.params).toEqual(['dept', 'mkt']);
  });

  it('$gt wraps with NULLIF + numeric cast (EC-5)', () => {
    const r = composeFilter({ score: { $gt: 0.5 } }, 1);
    expect(r.where).toBe(
      "NULLIF(metadata->>$1::text, '')::numeric > $2::numeric",
    );
    expect(r.params).toEqual(['score', 0.5]);
  });

  it('$gte / $lt / $lte all emit NULLIF + numeric cast', () => {
    expect(composeFilter({ score: { $gte: 1 } }, 1).where).toContain('>=');
    expect(composeFilter({ score: { $lt: 1 } }, 1).where).toContain('<');
    expect(composeFilter({ score: { $lte: 1 } }, 1).where).toContain('<=');
  });

  it('$gt throws RetrieverError on non-number', () => {
    expect(() => composeFilter({ score: { $gt: 'abc' } }, 1)).toThrow(
      RetrieverError,
    );
  });

  it('$in emits parameterized ANY array', () => {
    const r = composeFilter({ tier: { $in: ['gold', 'plat'] } }, 1);
    expect(r.where).toBe('metadata->>$1::text = ANY($2::text[])');
    expect(r.params).toEqual(['tier', ['gold', 'plat']]);
  });

  it('$nin negates the ANY array expression', () => {
    const r = composeFilter({ tier: { $nin: ['gold'] } }, 1);
    expect(r.where).toBe('NOT (metadata->>$1::text = ANY($2::text[]))');
    expect(r.params).toEqual(['tier', ['gold']]);
  });

  it('$in throws on non-array', () => {
    expect(() => composeFilter({ tier: { $in: 'gold' } }, 1)).toThrow(
      RetrieverError,
    );
  });

  it('$and composes AND-joined parenthesized group', () => {
    const r = composeFilter({ $and: [{ a: 1 }, { b: 2 }] }, 1);
    expect(r.where).toBe(
      '(metadata->>$1::text = $2::text AND metadata->>$3::text = $4::text)',
    );
    expect(r.params).toEqual(['a', 1, 'b', 2]);
  });

  it('$or composes OR-joined parenthesized group', () => {
    const r = composeFilter({ $or: [{ a: 1 }, { b: 2 }] }, 1);
    expect(r.where).toBe(
      '(metadata->>$1::text = $2::text OR metadata->>$3::text = $4::text)',
    );
    expect(r.params).toEqual(['a', 1, 'b', 2]);
  });

  it('nested $and / $or composition respects parens', () => {
    const r = composeFilter(
      { $and: [{ a: 1 }, { $or: [{ b: 2 }, { c: 3 }] }] },
      1,
    );
    expect(r.where).toBe(
      '(metadata->>$1::text = $2::text AND (metadata->>$3::text = $4::text OR metadata->>$5::text = $6::text))',
    );
    expect(r.params).toEqual(['a', 1, 'b', 2, 'c', 3]);
  });

  it('paramOffset is respected when caller has already consumed slots', () => {
    const r = composeFilter({ a: 1 }, 5);
    expect(r.where).toBe('metadata->>$5::text = $6::text');
    expect(r.params).toEqual(['a', 1]);
  });

  it('EC-2: value with single-quote is parameterized (no SQL escape)', () => {
    const r = composeFilter({ dept: "'; DROP TABLE chunks --" }, 1);
    expect(r.where).toBe('metadata->>$1::text = $2::text');
    expect(r.params).toEqual(['dept', "'; DROP TABLE chunks --"]);
  });

  it('EC-2: KEY with special chars is parameterized (no SQL escape)', () => {
    const malicious = "'; DROP TABLE chunks --";
    const r = composeFilter({ [malicious]: 'x' }, 1);
    // The key NEVER appears in the SQL string — only as a parameter value.
    expect(r.where).toBe('metadata->>$1::text = $2::text');
    expect(r.params[0]).toBe(malicious);
    expect(r.params[1]).toBe('x');
  });

  it("EC-2: key with O'Reilly-style quote compiles + parameterizes", () => {
    const r = composeFilter({ "O'Reilly": 'x' }, 1);
    expect(r.where).toBe('metadata->>$1::text = $2::text');
    expect(r.params).toEqual(["O'Reilly", 'x']);
  });

  it('EC-9: throws RetrieverError when filter depth exceeds cap', () => {
    let deep: Record<string, unknown> = { a: 1 };
    for (let i = 0; i < FILTER_DEPTH_CAP + 2; i++) {
      deep = { $and: [deep] };
    }
    try {
      composeFilter(deep, 1);
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      const e = err as RetrieverError;
      expect(e.context?.['cap']).toBe(FILTER_DEPTH_CAP);
    }
  });

  it('unsupported top-level $-operator throws RetrieverError', () => {
    expect(() => composeFilter({ $xyz: 'oops' }, 1)).toThrow(RetrieverError);
  });
});
