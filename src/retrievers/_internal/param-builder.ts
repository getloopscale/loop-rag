/**
 * Centralized placeholder-numbering helper for PostgreSQL parameterized
 * queries composed in pieces across multiple modules.
 *
 * Per plan r1-4-x-retrievers-hardening v1.1 ADR D3 + EC-8:
 *
 *  - Consumers: `vector-retriever.ts` + `filter-composer.ts`. Both
 *    historically tracked placeholder counts manually (`paramOffset`
 *    closures, `sqlParams.length + 1` arithmetic). The reviewer flagged the
 *    cognitive load as MAJOR in `/review r1-4-retrievers`.
 *
 *  - `bind(value)` returns the `$N` literal AND records the value. A single
 *    counter (the underlying params array length) is the single source of
 *    truth — no separate `paramOffset` to keep in sync.
 *
 *  - EC-8 absorbed: `bind` accepts `value: unknown` per Inquebrável Rule 11
 *    (YAGNI). `RetrieveParamsSchema.parse()` upstream guarantees no
 *    `undefined` in filter values; ParamBuilder does NOT revalidate. A
 *    caller bypassing Zod and binding `undefined` lets the pg driver raise
 *    at query time — typed domain-error wrapping is the consumer's job, not
 *    this helper's.
 */

export class ParamBuilder {
  private readonly _params: unknown[] = [];
  private readonly _offset: number;

  /** `offset` is the number of placeholder slots ALREADY consumed by the
   * caller before this builder existed. When `offset = 1`, the first
   * `bind()` returns `$2` — matches the legacy `composeFilter(filter, 2)`
   * semantics where `$1` was the query-vector placeholder. Default 0 means
   * the first bind returns `$1`. */
  constructor(offset = 0) {
    this._offset = offset;
  }

  /** Bind a value; returns the `$N` placeholder for it. */
  bind(value: unknown): string {
    this._params.push(value);
    return `$${this._offset + this._params.length}`;
  }

  /** Defensive copy so caller mutation does not affect internal state. */
  getParams(): unknown[] {
    return [...this._params];
  }

  /** Current number of bound values. */
  getCount(): number {
    return this._params.length;
  }

  /** Index of the next placeholder this builder will emit (1-based). Useful
   * for callers that need to peek before binding. */
  peekNext(): number {
    return this._offset + this._params.length + 1;
  }
}
