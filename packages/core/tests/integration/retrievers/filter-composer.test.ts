import { describe, expect, it } from 'vitest';

import {
  composeFilter,
  FILTER_DEPTH_CAP,
} from '../../../src/domain/retrievers/filter-composer.js';
// R1.4.x T1.1: also import via the public subpath barrel to prove the
// post-move re-export path resolves correctly (matches scenario #5 of the
// T4.1 dogfood gate locked title contract).
import {
  composeFilter as composeFilterFromBarrel,
  FILTER_DEPTH_CAP as FILTER_DEPTH_CAP_FROM_BARREL,
  ParamBuilder as ParamBuilderFromBarrel,
} from '../../../src/domain/retrievers/index.js';
import { ParamBuilder } from '../../../src/domain/retrievers/_internal/param-builder.js';
import { RetrieverError } from '../../../src/domain/retrievers/types.js';
import type { MetadataFilter } from 'looprag-contract/retrieval';
import { recordScenarioPass } from '../../_helpers/dogfood-evidence.js';
import { SCENARIO_TITLES } from '../../_helpers/scenario-titles.js';

/** R1.4.x.1 T2.1 helper — most tests start with a fresh builder. Some tests
 * pre-bind padding to simulate a caller that already consumed N slots. */
function freshBuilder(): ParamBuilder {
  return new ParamBuilder();
}

describe('composeFilter (R1.4.x.1 T2.1 — ParamBuilder API)', () => {
  it('empty / undefined filter returns no WHERE clause', () => {
    expect(composeFilter(undefined, freshBuilder())).toEqual({ where: '' });
    expect(composeFilter({}, freshBuilder())).toEqual({ where: '' });
  });

  it('bare value uses implicit $eq with parameterized key + value (EC-2)', () => {
    const b = freshBuilder();
    const r = composeFilter({ dept: 'sales' }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = $2::text');
    expect(b.getParams()).toEqual(['dept', 'sales']);
  });

  it('$eq is equivalent to bare value', () => {
    const b = freshBuilder();
    const r = composeFilter({ dept: { $eq: 'sales' } }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = $2::text');
    expect(b.getParams()).toEqual(['dept', 'sales']);
  });

  // ROADMAP-v2 M0 (ADR D4) — content_type promotes to the dedicated column.
  it('content_type bare value targets the c.content_type column (not metadata)', () => {
    const b = freshBuilder();
    const r = composeFilter({ content_type: 'image' }, b);
    expect(r.where).toBe('c.content_type = $1::text');
    // only the VALUE is bound — the column name is a literal (not a param)
    expect(b.getParams()).toEqual(['image']);
  });

  it('content_type $eq targets the column; value stays bound (injection defense)', () => {
    const b = freshBuilder();
    const evil = "x'; DROP TABLE chunks;--";
    const r = composeFilter({ content_type: { $eq: evil } }, b);
    expect(r.where).toBe('c.content_type = $1::text');
    // the malicious string is a bound param, never interpolated into the SQL
    expect(r.where).not.toContain('DROP TABLE');
    expect(b.getParams()).toEqual([evil]);
  });

  it('content_type $in targets the column with a bound text[] array', () => {
    const b = freshBuilder();
    const r = composeFilter({ content_type: { $in: ['image', 'text'] } }, b);
    expect(r.where).toBe('c.content_type = ANY($1::text[])');
    expect(b.getParams()).toEqual([['image', 'text']]);
  });

  it('content_type $ne is a NOT-NULL-safe column negation (no metadata NULL guard)', () => {
    const b = freshBuilder();
    const r = composeFilter({ content_type: { $ne: 'text' } }, b);
    expect(r.where).toBe('c.content_type IS DISTINCT FROM $1::text');
    expect(b.getParams()).toEqual(['text']);
  });

  it('content_type $nin targets the column with a negated ANY (NOT NULL — no guard)', () => {
    const b = freshBuilder();
    const r = composeFilter({ content_type: { $nin: ['image', 'video'] } }, b);
    expect(r.where).toBe('NOT (c.content_type = ANY($1::text[]))');
    expect(b.getParams()).toEqual([['image', 'video']]);
  });

  // Review fix (M0 $not promoted-column bug): $not over a promoted column MUST
  // emit a plain column negation — NOT a metadata NULL guard (which is always
  // NULL for the column and would make $not match every row).
  it('$not {content_type} emits a plain column negation, no metadata NULL guard', () => {
    const b = freshBuilder();
    const r = composeFilter({ $not: { content_type: 'image' } }, b);
    expect(r.where).toBe('NOT (c.content_type = $1::text)');
    expect(r.where).not.toContain('c.metadata');
    expect(b.getParams()).toEqual(['image']);
  });

  // Negative cases (§4.1) — typed errors on the text modality column.
  it('numeric op on content_type throws a typed RetrieverError (text column)', () => {
    expect(() => composeFilter({ content_type: { $gt: 1 } }, freshBuilder())).toThrowError(
      /not valid on the text column/i,
    );
  });

  it('content_type $in with a non-array throws a typed error', () => {
    expect(() =>
      composeFilter({ content_type: { $in: 'notarray' } } as never, freshBuilder()),
    ).toThrowError(RetrieverError);
  });

  it('content_type $in with an empty array throws a typed error', () => {
    expect(() => composeFilter({ content_type: { $in: [] } }, freshBuilder())).toThrowError(
      /non-empty/i,
    );
  });

  it('$ne emits NULL-safe negation (M4 ADR D2 — absent-key row matches)', () => {
    const b = freshBuilder();
    const r = composeFilter({ dept: { $ne: 'mkt' } }, b);
    expect(r.where).toBe(
      '((d.metadata || c.metadata)->>$1::text IS NULL OR NOT ((d.metadata || c.metadata)->>$1::text = $2::text))',
    );
    expect(b.getParams()).toEqual(['dept', 'mkt']);
  });

  it('$gt wraps with jsonb_typeof guard + numeric cast (EC-5 + R1.4.x T3.1 EC-6)', () => {
    // R1.4.x T3.1 (EC-6): NULLIF-only emit raised on arbitrary string
    // values like `{score: "abc"}`. The jsonb_typeof guard filters
    // non-number rows before the cast — defensive against mixed-type
    // metadata in real corpora.
    const b = freshBuilder();
    const r = composeFilter({ score: { $gt: 0.5 } }, b);
    expect(r.where).toBe(
      "(jsonb_typeof((d.metadata || c.metadata)->$1::text) = 'number' AND ((d.metadata || c.metadata)->>$1::text)::numeric > $2::numeric)",
    );
    expect(b.getParams()).toEqual(['score', 0.5]);
  });

  it('$gte / $lt / $lte all emit jsonb_typeof + numeric cast', () => {
    expect(composeFilter({ score: { $gte: 1 } }, freshBuilder()).where).toContain('>=');
    expect(composeFilter({ score: { $lt: 1 } }, freshBuilder()).where).toContain('<');
    expect(composeFilter({ score: { $lte: 1 } }, freshBuilder()).where).toContain('<=');
    expect(composeFilter({ score: { $gte: 1 } }, freshBuilder()).where).toContain(
      "jsonb_typeof((d.metadata || c.metadata)->$1::text) = 'number'",
    );
  });

  it('$gt throws RetrieverError on non-number', () => {
    expect(() => composeFilter({ score: { $gt: 'abc' } }, freshBuilder())).toThrow(
      RetrieverError,
    );
  });

  it('$in emits parameterized ANY array', () => {
    const b = freshBuilder();
    const r = composeFilter({ tier: { $in: ['gold', 'plat'] } }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = ANY($2::text[])');
    expect(b.getParams()).toEqual(['tier', ['gold', 'plat']]);
  });

  it('$nin emits NULL-safe negation of the ANY array (M4 ADR D2)', () => {
    const b = freshBuilder();
    const r = composeFilter({ tier: { $nin: ['gold'] } }, b);
    expect(r.where).toBe(
      '((d.metadata || c.metadata)->>$1::text IS NULL OR NOT ((d.metadata || c.metadata)->>$1::text = ANY($2::text[])))',
    );
    expect(b.getParams()).toEqual(['tier', ['gold']]);
  });

  it('$in throws on non-array', () => {
    expect(() => composeFilter({ tier: { $in: 'gold' } }, freshBuilder())).toThrow(
      RetrieverError,
    );
  });

  // EC-1 (r4-api-retrievals plan v1.0) — empty $in array previously
  // produced `WHERE col = ANY([])` which Postgres evaluates as
  // always-false, returning zero matches indistinguishable from a
  // legitimate no-results case. Throw loud instead.
  it('EC-1 r4-api-retrievals: empty $in array throws RetrieverError', () => {
    expect(() => composeFilter({ tier: { $in: [] } }, freshBuilder())).toThrow(
      RetrieverError,
    );
  });

  it('EC-1 r4-api-retrievals: empty $nin array throws RetrieverError', () => {
    expect(() => composeFilter({ tier: { $nin: [] } }, freshBuilder())).toThrow(
      RetrieverError,
    );
  });

  it('$and composes AND-joined parenthesized group', () => {
    const b = freshBuilder();
    const r = composeFilter({ $and: [{ a: 1 }, { b: 2 }] }, b);
    expect(r.where).toBe(
      '((d.metadata || c.metadata)->>$1::text = $2::text AND (d.metadata || c.metadata)->>$3::text = $4::text)',
    );
    expect(b.getParams()).toEqual(['a', 1, 'b', 2]);
  });

  it('$or composes OR-joined parenthesized group', () => {
    const b = freshBuilder();
    const r = composeFilter({ $or: [{ a: 1 }, { b: 2 }] }, b);
    expect(r.where).toBe(
      '((d.metadata || c.metadata)->>$1::text = $2::text OR (d.metadata || c.metadata)->>$3::text = $4::text)',
    );
    expect(b.getParams()).toEqual(['a', 1, 'b', 2]);
  });

  it('nested $and / $or composition respects parens', () => {
    const b = freshBuilder();
    const r = composeFilter(
      { $and: [{ a: 1 }, { $or: [{ b: 2 }, { c: 3 }] }] },
      b,
    );
    expect(r.where).toBe(
      '((d.metadata || c.metadata)->>$1::text = $2::text AND ((d.metadata || c.metadata)->>$3::text = $4::text OR (d.metadata || c.metadata)->>$5::text = $6::text))',
    );
    expect(b.getParams()).toEqual(['a', 1, 'b', 2, 'c', 3]);
  });

  it('shared builder state — composer continues numbering from caller binds', () => {
    // R1.4.x.1 T2.1: legacy paramOffset replaced by SHARED builder. A caller
    // that pre-bound $1 (vec) should see filter placeholders start at $2.
    const b = freshBuilder();
    b.bind('preBoundVec'); // $1 — simulates vector-retriever's pgvectorToSql
    const r = composeFilter({ a: 1 }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$2::text = $3::text');
    expect(b.getParams()).toEqual(['preBoundVec', 'a', 1]);
  });

  it('EC-2: value with single-quote is parameterized (no SQL escape)', () => {
    const b = freshBuilder();
    const r = composeFilter({ dept: "'; DROP TABLE chunks --" }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = $2::text');
    expect(b.getParams()).toEqual(['dept', "'; DROP TABLE chunks --"]);
  });

  it('EC-2: KEY with special chars is parameterized (no SQL escape)', () => {
    const malicious = "'; DROP TABLE chunks --";
    const b = freshBuilder();
    const r = composeFilter({ [malicious]: 'x' }, b);
    // The key NEVER appears in the SQL string — only as a parameter value.
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = $2::text');
    expect(b.getParams()[0]).toBe(malicious);
    expect(b.getParams()[1]).toBe('x');
  });

  it("EC-2: key with O'Reilly-style quote compiles + parameterizes", () => {
    const b = freshBuilder();
    const r = composeFilter({ "O'Reilly": 'x' }, b);
    expect(r.where).toBe('(d.metadata || c.metadata)->>$1::text = $2::text');
    expect(b.getParams()).toEqual(["O'Reilly", 'x']);
  });

  it('EC-9: throws RetrieverError when filter depth exceeds cap', () => {
    let deep: Record<string, unknown> = { a: 1 };
    for (let i = 0; i < FILTER_DEPTH_CAP + 2; i++) {
      deep = { $and: [deep] };
    }
    try {
      composeFilter(deep as MetadataFilter, freshBuilder());
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RetrieverError);
      const e = err as RetrieverError;
      expect(e.context?.['cap']).toBe(FILTER_DEPTH_CAP);
    }
  });

  it('unsupported top-level $-operator throws RetrieverError', () => {
    expect(() => composeFilter({ $xyz: 'oops' }, freshBuilder())).toThrow(
      RetrieverError,
    );
  });

  it('T1.1 filter_composer_resolves_at_public_path', () => {
    // R1.4.x T1.1 (F-arch-2 + EC-4): post-move, the composer must resolve via:
    //   (a) the new direct path src/retrievers/filter-composer.ts
    //   (b) the public subpath barrel looprag/retrievers (re-exported)
    // The two symbols MUST be reference-equal (no duplicate registration).
    // R1.4.x.1 T2.1: ParamBuilder also now exported via the barrel.
    expect(composeFilterFromBarrel).toBe(composeFilter);
    expect(FILTER_DEPTH_CAP_FROM_BARREL).toBe(FILTER_DEPTH_CAP);
    expect(ParamBuilderFromBarrel).toBe(ParamBuilder);
    // Smoke: invoking the barrel symbol works identically.
    const direct = composeFilter({ key: 'value' }, freshBuilder());
    const viaBarrel = composeFilterFromBarrel({ key: 'value' }, freshBuilder());
    expect(viaBarrel).toEqual(direct);
    recordScenarioPass(SCENARIO_TITLES.T1_1_filter_composer_resolves_at_public_path);
  });

  // R1.4.x.1 T2.1 EC-3 absorbed — snapshot-based SQL emit comparison.
  // Locks the post-T2.1 emit for 3 canonical scenarios so any future
  // refactor that changes byte-equivalent SQL is caught immediately.
  describe('EC-3 SQL emit snapshots (post-T2.1 lock)', () => {
    it('empty filter → no WHERE', () => {
      const b = freshBuilder();
      b.bind('vec'); // $1
      const r = composeFilter(undefined, b);
      expect(r.where).toBe('');
      expect(b.getCount()).toBe(1);
    });

    it('simple $eq with vec at $1, filter at $2/$3', () => {
      const b = freshBuilder();
      b.bind('vec'); // $1
      const r = composeFilter({ dept: 'sales' }, b);
      expect(r.where).toBe('(d.metadata || c.metadata)->>$2::text = $3::text');
      expect(b.getParams()).toEqual(['vec', 'dept', 'sales']);
    });

    it('nested $and with vec at $1', () => {
      const b = freshBuilder();
      b.bind('vec'); // $1
      const r = composeFilter({ $and: [{ a: 1 }, { b: 2 }] }, b);
      expect(r.where).toBe(
        '((d.metadata || c.metadata)->>$2::text = $3::text AND (d.metadata || c.metadata)->>$4::text = $5::text)',
      );
      expect(b.getParams()).toEqual(['vec', 'a', 1, 'b', 2]);
    });
  });
});
