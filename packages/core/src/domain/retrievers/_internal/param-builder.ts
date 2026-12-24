/**
 * Centralized placeholder-numbering helper for PostgreSQL parameterized
 * queries composed in pieces across multiple modules.
 *
 * Per plan r1-4-x-retrievers-hardening v1.1 ADR D3 + EC-8, AND R1.4.x.1
 * T2.1 (ADR D1 — single shared builder; eliminated double-builder + replay
 * pattern flagged as F-3 / F-10 / M-1 in /review):
 *
 *  - Consumers: `vector-retriever.ts` + `filter-composer.ts`. Both
 *    historically tracked placeholder counts manually (`paramOffset`
 *    closures, `sqlParams.length + 1` arithmetic). The R1.4.x ParamBuilder
 *    had an optional `offset` constructor parameter to bridge two separate
 *    builders (one in vector-retriever, one in composeFilter). R1.4.x.1
 *    eliminated the dual-builder pattern: vector-retriever creates ONE
 *    builder and threads it INTO composeFilter, which binds directly on it.
 *    Single source of truth; no replay loop.
 *
 *  - `bind(value)` returns the `$N` literal AND records the value. First
 *    bind returns `$1`. Caller responsibility to thread the SAME builder
 *    instance through composeFilter + any subsequent binds.
 *
 *  - EC-8 absorbed: `bind` accepts `value: unknown` per Unbreakable Rule 11
 *    (YAGNI). `RetrieveParamsSchema.parse()` upstream guarantees no
 *    `undefined` in filter values; ParamBuilder does NOT revalidate. A
 *    caller bypassing Zod and binding `undefined` lets the pg driver raise
 *    at query time — typed domain-error wrapping is the consumer's job, not
 *    this helper's.
 *
 *  - Public API: ParamBuilder is now re-exported from `looprag-core/retrievers`
 *    so external consumers of composeFilter can construct a shared builder.
 */

export class ParamBuilder {
  private readonly _params: unknown[] = [];

  /** Bind a value; returns the `$N` placeholder for it. The first `bind()`
   * returns `$1`. */
  bind(value: unknown): string {
    this._params.push(value);
    return `$${this._params.length}`;
  }

  /** Defensive copy so caller mutation does not affect internal state. */
  getParams(): unknown[] {
    return [...this._params];
  }

  /** Current number of bound values. */
  getCount(): number {
    return this._params.length;
  }
}
