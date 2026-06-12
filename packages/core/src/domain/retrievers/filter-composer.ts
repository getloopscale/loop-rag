/**
 * SQL filter composer — translates R0.1 `MetadataFilter` Mongo dialect
 * into parameterized PostgreSQL `WHERE` fragments for use with the
 * `chunks.metadata` JSONB column.
 *
 * Per plan r1-4-retrievers v1.1 ADR D2 + T1.2 + EC-2 + EC-5 + EC-9:
 *  - PRE-FILTER strategy: composed `WHERE` is glued inline with
 *    `ORDER BY vector <=> $1 LIMIT N` in a single SQL pass.
 *  - EC-2 (SECURITY): metadata keys parameterized as `c.metadata->>$N::text`
 *    so caller-controlled key strings can never SQL-inject.
 *  - EC-5: numeric comparisons wrap the JSONB extract in NULLIF so
 *    missing / empty-string values produce NULL (filtered out by SQL)
 *    instead of raising a raw `pg` cast error.
 *  - EC-9: defensive depth counter — caller may bypass
 *    `MetadataFilterSchema.parse`, so the composer raises
 *    `RetrieverError` if filter nesting exceeds 8 levels (mirror of
 *    R0.1 `MAX_FILTER_DEPTH`).
 *
 * Algorithm shape mirrors r2r `py/core/providers/database/filters.py`
 * (Blueprint Q4 evidence) — recursive descent over a Mongo-style filter
 * tree, emitting `(fragment, params[])` pairs that the caller stitches
 * into the final SQL.
 */

import type { MetadataValue } from '../../contract/_shared/metadata-value.js';
import type { MetadataFilter } from '../../contract/retrieval/metadata-filter.js';

import type { ParamBuilder } from './_internal/param-builder.js';
import { RetrieverError } from './types.js';

export interface ComposedFilter {
  /** Parameterized SQL `WHERE` body — caller is responsible for the
   * `WHERE` keyword. Empty string when no filter applies. */
  where: string;
}

export const FILTER_DEPTH_CAP = 8;

const NUMERIC_OPERATORS = new Set(['$gt', '$gte', '$lt', '$lte']);
const NUMERIC_SQL_OPS: Record<string, string> = {
  $gt: '>',
  $gte: '>=',
  $lt: '<',
  $lte: '<=',
};

/** Top-level entry. The caller supplies the `ParamBuilder` it is using for
 * its own SQL composition; this composer binds values directly into it so
 * that placeholder numbering remains globally consistent. Returns the
 * composed `WHERE` body; the caller stitches `WHERE ${where}` only when
 * `where` is non-empty.
 *
 * R1.4.x.1 T2.1 (ADR D1 BREAKING): replaced legacy `composeFilter(filter,
 * paramOffset: number): { where, params }` with the single-builder form
 * below. Eliminates the dual-builder + replay loop pattern flagged as F-3
 * / F-10 / M-1 by /review r1-4-x-retrievers-hardening.
 *
 * F-4 absorbed: emit fragments hardcode the `c.` alias for the chunks
 * table. Callers MUST alias `chunks AS c` in their SQL composition. If a
 * future consumer requires a different alias, parameterize via
 * `opts.tableAlias` (deferred per ADR D2 R1.4.x.1 path a — YAGNI; current
 * consumer count = 1). */
export function composeFilter(
  filter: MetadataFilter | undefined,
  builder: ParamBuilder,
): ComposedFilter {
  if (filter === undefined) return { where: '' };
  const fragment = composeNode(filter, builder, 0);
  return { where: fragment };
}

function composeNode(
  node: unknown,
  builder: ParamBuilder,
  depth: number,
): string {
  if (depth > FILTER_DEPTH_CAP) {
    throw new RetrieverError('filter depth exceeds cap', null, {
      depth,
      cap: FILTER_DEPTH_CAP,
    });
  }
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    throw new RetrieverError('filter node must be an object', null, {
      depth,
      received: typeof node,
    });
  }

  const obj = node as Record<string, unknown>;
  const entries = Object.entries(obj);
  if (entries.length === 0) return '';

  const fragments: string[] = [];
  for (const [k, v] of entries) {
    if (k === '$and' || k === '$or') {
      fragments.push(composeLogical(k, v, builder, depth));
      continue;
    }
    if (k.startsWith('$')) {
      throw new RetrieverError('unsupported top-level operator', null, {
        operator: k,
      });
    }
    fragments.push(composeField(k, v, builder));
  }
  if (fragments.length === 0) return '';
  if (fragments.length === 1) return fragments[0]!;
  return `(${fragments.join(' AND ')})`;
}

function composeLogical(
  op: '$and' | '$or',
  raw: unknown,
  builder: ParamBuilder,
  depth: number,
): string {
  if (!Array.isArray(raw)) {
    throw new RetrieverError(`${op} expects an array of filters`, null, {
      operator: op,
      received: typeof raw,
    });
  }
  const parts = raw.map((child) => composeNode(child, builder, depth + 1));
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) return '';
  const join = op === '$and' ? ' AND ' : ' OR ';
  return `(${nonEmpty.join(join)})`;
}

function composeField(
  key: string,
  rawValue: unknown,
  builder: ParamBuilder,
): string {
  if (
    rawValue !== null &&
    typeof rawValue === 'object' &&
    !Array.isArray(rawValue)
  ) {
    return composeOperatorObject(
      key,
      rawValue as Record<string, unknown>,
      builder,
    );
  }
  // Bare value — implicit `$eq`.
  const keyPh = builder.bind(key);
  const valPh = builder.bind(rawValue);
  return `c.metadata->>${keyPh}::text = ${valPh}::text`;
}

function composeOperatorObject(
  key: string,
  ops: Record<string, unknown>,
  builder: ParamBuilder,
): string {
  const opEntries = Object.entries(ops);
  if (opEntries.length === 0) {
    throw new RetrieverError('empty operator object', null, { key });
  }
  const parts: string[] = [];
  for (const [op, val] of opEntries) {
    parts.push(composeOperator(key, op, val, builder));
  }
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(' AND ')})`;
}

function composeOperator(
  key: string,
  op: string,
  val: unknown,
  builder: ParamBuilder,
): string {
  const keyPh = builder.bind(key);

  if (op === '$eq') {
    const vPh = builder.bind(val);
    return `c.metadata->>${keyPh}::text = ${vPh}::text`;
  }
  if (op === '$ne') {
    const vPh = builder.bind(val);
    return `c.metadata->>${keyPh}::text <> ${vPh}::text`;
  }
  if (NUMERIC_OPERATORS.has(op)) {
    if (typeof val !== 'number') {
      throw new RetrieverError(`${op} expects a number`, null, {
        key,
        operator: op,
        received: typeof val,
      });
    }
    const vPh = builder.bind(val);
    const sqlOp = NUMERIC_SQL_OPS[op]!;
    // R1.4.x T3.1 (EC-6): the original NULLIF-only emit caught empty
    // strings but raised `invalid input syntax for type numeric` on
    // arbitrary string values (e.g. `{score: "abc"}`). Real pgvector
    // integration test surfaced this. The fix is a `jsonb_typeof` guard
    // that filters out missing fields AND non-number jsonb types BEFORE
    // the cast — caught only because we ran against a real corpus with
    // mixed-type metadata per EC-6 seed.
    return `(jsonb_typeof(c.metadata->${keyPh}::text) = 'number' AND (c.metadata->>${keyPh}::text)::numeric ${sqlOp} ${vPh}::numeric)`;
  }
  if (op === '$in' || op === '$nin') {
    if (!Array.isArray(val)) {
      throw new RetrieverError(`${op} expects an array`, null, {
        key,
        operator: op,
        received: typeof val,
      });
    }
    // EC-1 (r4-api-retrievals plan v1.0): reject empty array. Without
    // this, `WHERE col = ANY([])` evaluates as always-false ($in) or
    // always-true ($nin) — both semantically dishonest. Throw loud so
    // the caller fixes the query.
    if ((val as MetadataValue[]).length === 0) {
      throw new RetrieverError(`${op} array must be non-empty`, null, {
        key,
        operator: op,
      });
    }
    const vPh = builder.bind(val as MetadataValue[]);
    const inExpr = `c.metadata->>${keyPh}::text = ANY(${vPh}::text[])`;
    return op === '$in' ? inExpr : `NOT (${inExpr})`;
  }
  throw new RetrieverError('unknown value-level operator', null, {
    key,
    operator: op,
  });
}
