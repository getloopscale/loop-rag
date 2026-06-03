/**
 * SQL filter composer — translates R0.1 `MetadataFilter` Mongo dialect
 * into parameterized PostgreSQL `WHERE` fragments for use with the
 * `chunks.metadata` JSONB column.
 *
 * Per plan r1-4-retrievers v1.1 ADR D2 + T1.2 + EC-2 + EC-5 + EC-9:
 *  - PRE-FILTER strategy: composed `WHERE` is glued inline with
 *    `ORDER BY vector <=> $1 LIMIT N` in a single SQL pass.
 *  - EC-2 (SECURITY): metadata keys parameterized as `metadata->>$N::text`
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

import type { MetadataFilter } from '../../core/retrieval/metadata-filter.js';
import type { MetadataValue } from '../../core/_shared/metadata-value.js';
import { RetrieverError } from '../types.js';

export interface ComposedFilter {
  /** Parameterized SQL `WHERE` body — caller is responsible for the
   * `WHERE` keyword. Empty string when no filter applies. */
  where: string;
  /** Parameters in the order they appear in `where`. May contain
   * scalars (string / number / boolean), arrays (for `$in`/`$nin`),
   * and key strings (for the EC-2 `metadata->>$N::text` form). */
  params: unknown[];
}

export const FILTER_DEPTH_CAP = 8;

const NUMERIC_OPERATORS = new Set(['$gt', '$gte', '$lt', '$lte']);
const NUMERIC_SQL_OPS: Record<string, string> = {
  $gt: '>',
  $gte: '>=',
  $lt: '<',
  $lte: '<=',
};

/** Top-level entry. `paramOffset` is the next free placeholder number
 * (e.g., when the caller has already consumed `$1` for the query vector,
 * pass `paramOffset=2`). Returns the composed `WHERE` body + params; the
 * caller stitches `WHERE ${where}` only when `where` is non-empty. */
export function composeFilter(
  filter: MetadataFilter | undefined,
  paramOffset: number,
): ComposedFilter {
  if (filter === undefined) return { where: '', params: [] };
  const params: unknown[] = [];
  const next = (): number => paramOffset + params.length;
  const fragment = composeNode(filter, next, params, 0);
  return { where: fragment, params };
}

function composeNode(
  node: unknown,
  next: () => number,
  params: unknown[],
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
      fragments.push(composeLogical(k, v, next, params, depth));
      continue;
    }
    if (k.startsWith('$')) {
      throw new RetrieverError('unsupported top-level operator', null, {
        operator: k,
      });
    }
    fragments.push(composeField(k, v, next, params));
  }
  if (fragments.length === 0) return '';
  if (fragments.length === 1) return fragments[0]!;
  return `(${fragments.join(' AND ')})`;
}

function composeLogical(
  op: '$and' | '$or',
  raw: unknown,
  next: () => number,
  params: unknown[],
  depth: number,
): string {
  if (!Array.isArray(raw)) {
    throw new RetrieverError(`${op} expects an array of filters`, null, {
      operator: op,
      received: typeof raw,
    });
  }
  const parts = raw.map((child) =>
    composeNode(child, next, params, depth + 1),
  );
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) return '';
  const join = op === '$and' ? ' AND ' : ' OR ';
  return `(${nonEmpty.join(join)})`;
}

function composeField(
  key: string,
  rawValue: unknown,
  next: () => number,
  params: unknown[],
): string {
  if (
    rawValue !== null &&
    typeof rawValue === 'object' &&
    !Array.isArray(rawValue)
  ) {
    return composeOperatorObject(
      key,
      rawValue as Record<string, unknown>,
      next,
      params,
    );
  }
  // Bare value — implicit `$eq`.
  const keyParam = next();
  params.push(key);
  const valParam = next();
  params.push(rawValue);
  return `metadata->>$${keyParam}::text = $${valParam}::text`;
}

function composeOperatorObject(
  key: string,
  ops: Record<string, unknown>,
  next: () => number,
  params: unknown[],
): string {
  const opEntries = Object.entries(ops);
  if (opEntries.length === 0) {
    throw new RetrieverError('empty operator object', null, { key });
  }
  const parts: string[] = [];
  for (const [op, val] of opEntries) {
    parts.push(composeOperator(key, op, val, next, params));
  }
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(' AND ')})`;
}

function composeOperator(
  key: string,
  op: string,
  val: unknown,
  next: () => number,
  params: unknown[],
): string {
  const keyParam = next();
  params.push(key);

  if (op === '$eq') {
    const v = next();
    params.push(val);
    return `metadata->>$${keyParam}::text = $${v}::text`;
  }
  if (op === '$ne') {
    const v = next();
    params.push(val);
    return `metadata->>$${keyParam}::text <> $${v}::text`;
  }
  if (NUMERIC_OPERATORS.has(op)) {
    if (typeof val !== 'number') {
      throw new RetrieverError(`${op} expects a number`, null, {
        key,
        operator: op,
        received: typeof val,
      });
    }
    const v = next();
    params.push(val);
    const sqlOp = NUMERIC_SQL_OPS[op]!;
    // EC-5: NULLIF + cast — missing / empty values produce NULL (excluded
    // by SQL boolean), not a raw `invalid input syntax for type numeric`.
    return `NULLIF(metadata->>$${keyParam}::text, '')::numeric ${sqlOp} $${v}::numeric`;
  }
  if (op === '$in' || op === '$nin') {
    if (!Array.isArray(val)) {
      throw new RetrieverError(`${op} expects an array`, null, {
        key,
        operator: op,
        received: typeof val,
      });
    }
    const v = next();
    params.push(val as MetadataValue[]);
    const inExpr = `metadata->>$${keyParam}::text = ANY($${v}::text[])`;
    return op === '$in' ? inExpr : `NOT (${inExpr})`;
  }
  throw new RetrieverError('unknown value-level operator', null, {
    key,
    operator: op,
  });
}
