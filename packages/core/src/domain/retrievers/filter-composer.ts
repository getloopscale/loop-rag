/**
 * SQL filter composer — translates R0.1 `MetadataFilter` Mongo dialect
 * into parameterized PostgreSQL `WHERE` fragments over the metadata of a
 * passage (`FIELDS` below).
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

import type { MetadataValue } from 'looprag-contract/_shared';
import type { MetadataFilter } from 'looprag-contract/retrieval';

import type { ParamBuilder } from './_internal/param-builder.js';
import { RetrieverError } from './types.js';

export interface ComposedFilter {
  /** Parameterized SQL `WHERE` body — caller is responsible for the
   * `WHERE` keyword. Empty string when no filter applies. */
  where: string;
}

export const FILTER_DEPTH_CAP = 8;

/** The full operator surface the composer supports. Single source of truth for
 * the HTTP-handler parity test (M4) — the API allow-list MUST equal this set so
 * the lib↔HTTP operator surface can never silently drift again. */
export const SUPPORTED_OPERATORS = [
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$contains',
  '$and',
  '$or',
  '$not',
] as const;

/**
 * What a filter reads: the fields that the client gave to the document, and those of the passage, which win.
 * The first are read from the document, so a change of them counts at once, without indexing it again.
 */
const FIELDS = '(d.metadata || c.metadata)';

const NUMERIC_OPERATORS = new Set(['$gt', '$gte', '$lt', '$lte']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const DAY_LENGTH = 'YYYY-MM-DD'.length;

const NUMERIC_SQL_OPS: Record<string, string> = {
  $gt: '>',
  $gte: '>=',
  $lt: '<',
  $lte: '<=',
};

/**
 * ROADMAP-v2 M0 (ADR D4) — filter keys promoted to a dedicated `chunks` column
 * instead of the `metadata` jsonb. The column is a typed, indexable modality
 * discriminator; filtering it via `c.<col>` (not `c.metadata->>`) is both correct
 * (immune to the reserved-key shadow) and index-ready. The column identifier comes
 * from THIS fixed compile-time allowlist — never user input — so emitting `c.<key>`
 * as a literal carries no injection risk; the compared VALUE stays a bound param.
 */
const PROMOTED_COLUMNS = new Set(['content_type', 'media_track']);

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
 * table and `d.` for documents. Callers MUST alias both in their SQL composition. If a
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
    if (k === '$not') {
      // M4 (ADR D1): `$not` is a group-level condition-wrapper (llama-index
      // FilterCondition.NOT shape), a deliberate divergence from MongoDB's
      // field-level `$not`. Value is a single nested filter object (not array).
      fragments.push(composeNot(v, builder, depth));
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
  if (nonEmpty.length === 0) {
    // M4 (EC-1): vacuous truth — empty `$and` is TRUE (no constraint → '');
    // empty `$or` is FALSE (match none). Returning '' for `$or` would mean
    // "match ALL", a silent over-retrieval bug (mirrors r2r filters.py:107/132).
    return op === '$or' ? 'FALSE' : '';
  }
  const join = op === '$and' ? ' AND ' : ' OR ';
  return `(${nonEmpty.join(join)})`;
}

/** Compose a `$not` group-wrapper (ADR D1 — group-level, a deliberate divergence
 * from MongoDB's field-level `$not`). The value is a single nested filter object.
 *
 * NULL-safety (ADR D2): when the inner is a SINGLE field key (bare value OR an
 * operator-object like `{score:{$gt:5}}`), the whole field predicate is wrapped
 * `(field IS NULL OR NOT(pred))` so an absent-key row MATCHES the negation, per
 * Mongo `$not` semantics. This covers the realistic single-field cases
 * (`{$not:{status:'archived'}}`, `{$not:{score:{$gt:5}}}`).
 *
 * For a MULTI-field inner (`{$not:{a:'x',b:'y'}}`) or a logical inner
 * (`{$not:{$or:[...]}}`), emit plain `NOT (inner)` — absent-key semantics across
 * multiple fields are genuinely ambiguous, so three-valued SQL logic applies
 * (an absent key may drop the row). Nested negation-of-negation
 * (`{$not:{x:{$ne:y}}}`) is NOT canonicalized — write `{x:y}` instead. */
function composeNot(raw: unknown, builder: ParamBuilder, depth: number): string {
  if (Array.isArray(raw)) {
    throw new RetrieverError('$not expects a filter object, not an array', null, {
      received: 'array',
    });
  }
  if (raw === null || typeof raw !== 'object') {
    throw new RetrieverError('$not expects a filter object', null, {
      received: typeof raw,
    });
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  // Single field key (bare value OR operator-object) → NULL-safe negation so an
  // absent-key row matches. `composeField` binds the key + value internally;
  // we bind the key once more for the `IS NULL` guard (same metadata key string).
  if (keys.length === 1) {
    const key = keys[0]!;
    if (!key.startsWith('$')) {
      // ROADMAP-v2 M0 (ADR D4) — a promoted column is NOT NULL, so its negation
      // needs no metadata NULL guard. Emitting the jsonb guard here would compare
      // `c.metadata->>'content_type'` (always NULL, the value lives in the column),
      // making the guard always TRUE → `$not` would match every row (silent
      // over-retrieval). Emit a plain `NOT (pred)` against the column instead.
      if (PROMOTED_COLUMNS.has(key)) {
        const innerPred = composeField(key, obj[key], builder);
        return `NOT (${innerPred})`;
      }
      const nullKeyPh = builder.bind(key);
      const innerPred = composeField(key, obj[key], builder);
      return `(${FIELDS}->>${nullKeyPh}::text IS NULL OR NOT (${innerPred}))`;
    }
  }
  const inner = composeNode(raw, builder, depth + 1);
  if (inner === '') {
    throw new RetrieverError('$not requires a non-empty filter', null, {});
  }
  return `NOT (${inner})`;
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
  if (PROMOTED_COLUMNS.has(key)) {
    // key is a fixed-allowlist column literal; value stays bound.
    return `c.${key} = ${builder.bind(rawValue)}::text`;
  }
  const keyPh = builder.bind(key);
  const valPh = builder.bind(rawValue);
  return `${FIELDS}->>${keyPh}::text = ${valPh}::text`;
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

/**
 * Dates of ISO 8601 in UTC sort as text, so a field that has some other text is only compared and never
 * breaks the query, as a cast would. A day has no time, so `$lte` of a day ends when the day starts.
 */
function composeDate(keyPh: string, sqlOp: string, val: string, builder: ParamBuilder): string {
  const vPh = builder.bind(val.length === DAY_LENGTH ? val : new Date(val).toISOString());
  return `(jsonb_typeof(${FIELDS}->${keyPh}::text) = 'string' AND (${FIELDS}->>${keyPh}::text) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND (${FIELDS}->>${keyPh}::text) COLLATE "C" ${sqlOp} ${vPh}::text)`;
}

function composeOperator(
  key: string,
  op: string,
  val: unknown,
  builder: ParamBuilder,
): string {
  // ROADMAP-v2 M0 (ADR D4) — promoted-column fields compare against `c.<col>`.
  if (PROMOTED_COLUMNS.has(key)) {
    return composePromotedOperator(key, op, val, builder);
  }
  const keyPh = builder.bind(key);

  if (op === '$eq') {
    const vPh = builder.bind(val);
    return `${FIELDS}->>${keyPh}::text = ${vPh}::text`;
  }
  if (op === '$ne') {
    // M4 (ADR D2): NULL-safe negation — an absent-key row (extract IS NULL)
    // MUST match `$ne` per Mongo semantics. Bare `<>` would yield NULL → drop
    // the row (the r2r footgun, filters.py:372). Reuse the SAME key placeholder.
    const vPh = builder.bind(val);
    return negateNullSafe(keyPh, `${FIELDS}->>${keyPh}::text = ${vPh}::text`);
  }
  if (NUMERIC_OPERATORS.has(op)) {
    if (typeof val === 'string' && ISO_DATE.test(val) && !Number.isNaN(Date.parse(val))) {
      return composeDate(keyPh, NUMERIC_SQL_OPS[op]!, val, builder);
    }
    if (typeof val !== 'number') {
      throw new RetrieverError(`${op} expects a number or a date`, null, {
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
    return `(jsonb_typeof(${FIELDS}->${keyPh}::text) = 'number' AND (${FIELDS}->>${keyPh}::text)::numeric ${sqlOp} ${vPh}::numeric)`;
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
    const inExpr = `${FIELDS}->>${keyPh}::text = ANY(${vPh}::text[])`;
    // M4 (ADR D2): `$nin` is a negation → NULL-safe so absent-key rows match.
    return op === '$in' ? inExpr : negateNullSafe(keyPh, inExpr);
  }
  if (op === '$contains') {
    // M24 — jsonb array/key membership (e.g. okf_tags contains 'revenue'). NULL-safe:
    // an absent key yields NULL → the row is dropped (correct for a positive filter).
    if (typeof val !== 'string') {
      throw new RetrieverError(`${op} expects a string`, null, { received: typeof val });
    }
    const vPh = builder.bind(val);
    return `jsonb_exists(${FIELDS}->${keyPh}::text, ${vPh}::text)`;
  }
  throw new RetrieverError('unknown value-level operator', null, {
    key,
    operator: op,
  });
}

/**
 * ROADMAP-v2 M0 (ADR D4) — operator emit for a promoted `chunks` column
 * (`content_type`). The column is `NOT NULL text`, so negations need no
 * NULL-safety (unlike the metadata jsonb path, where an absent key is NULL).
 * The column name is a fixed-allowlist literal; only the VALUE is bound.
 * Numeric operators are a caller error on a text modality column — fail fast.
 */
function composePromotedOperator(
  key: string,
  op: string,
  val: unknown,
  builder: ParamBuilder,
): string {
  const col = `c.${key}`;
  if (op === '$eq') {
    return `${col} = ${builder.bind(val)}::text`;
  }
  if (op === '$ne') {
    return `${col} IS DISTINCT FROM ${builder.bind(val)}::text`;
  }
  if (op === '$in' || op === '$nin') {
    if (!Array.isArray(val)) {
      throw new RetrieverError(`${op} expects an array`, null, {
        key,
        operator: op,
        received: typeof val,
      });
    }
    if ((val as MetadataValue[]).length === 0) {
      throw new RetrieverError(`${op} array must be non-empty`, null, {
        key,
        operator: op,
      });
    }
    const vPh = builder.bind(val as MetadataValue[]);
    const inExpr = `${col} = ANY(${vPh}::text[])`;
    return op === '$in' ? inExpr : `NOT (${inExpr})`;
  }
  throw new RetrieverError(
    `operator ${op} is not valid on the text column '${key}'`,
    null,
    { key, operator: op },
  );
}

/** Wrap a positive predicate as a NULL-safe negation: an absent-key row
 * (extract IS NULL) matches the negation, per Mongo `$ne`/`$nin`/`$not`
 * semantics (ADR D2). `keyPh` is the already-bound key placeholder.
 *
 * Note: `c.metadata->>K IS NULL` is true for BOTH an absent key AND a stored
 * JSON `null` value — the two are conflated. This is acceptable because the
 * metadata schema rejects `null` values at both filter-time and storage-time
 * (contract `MetadataValueSchema`), so a JSON-null value is unreachable via the
 * validated path; only the EC-9 schema-bypass path could observe the difference. */
function negateNullSafe(keyPh: string, predicate: string): string {
  return `(${FIELDS}->>${keyPh}::text IS NULL OR NOT (${predicate}))`;
}
