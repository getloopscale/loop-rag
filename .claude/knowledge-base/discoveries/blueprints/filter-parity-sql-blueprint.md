# Blueprint: Metadata-filter → SQL parity ($ne / $nin / $or / $not), NULL-safe negation

> Discovery output for ROADMAP M4. Verdict (filled by `/discover-confidence`): pending.
> Sources: r2r (`py/core/providers/database/filters.py` + tests), llama-index (`llama-index-core/.../vector_stores/types.py`). Every citation resolves under `.claude/knowledge-base/references/`.

## Context

M4 adds `$not` to `filter-composer.ts` and exposes `$ne`/`$nin`/`$or` (already implemented in the lib at `filter-composer.ts:182-225`) over the HTTP API (today rejected at `retrievals.ts:64-72`). The anchor risk is the **SQL NULL-semantics of negation**: when a row's metadata key is absent, `c.metadata->>'k'` is SQL `NULL`, so a bare `<> 'v'` / `NOT IN (...)` yields `NULL` → the row is dropped, contradicting Mongo `$ne`/`$nin`/`$not` intent (a row LACKING the key should usually MATCH `$ne`). This blueprint studies how r2r (our composer's documented design source, `filter-composer.ts:19`) and llama-index handle negation, absent keys, empty arrays, and the `$not` shape.

## Objective

Recommend a concrete NULL-safe negation pattern + a `$not` API shape for `filter-composer.ts`, so the M4 plan adopts a proven approach. Decision enabled: how to emit `$ne`/`$nin`/`$not` over a JSONB-text column without dropping absent-key rows, and whether `$not` is a value-operator or a condition-wrapper.

## Coverage Corner 1 — Integration Tests

### r2r

r2r tests filter operators at TWO layers:

- **Unit (translation correctness)** — `references/r2r/py/tests/unit/retrieval/test_database_filters.py:71-77` is a parametrized table asserting the exact SQL emitted per operator:
  - `(FilterOperator.NE, "val", "col != $1", ["val"])` — `$ne` → bare `!=` (no absent-key guard).
  - `(FilterOperator.NE, None, "col IS NOT NULL", [])` — `$ne null` → `IS NOT NULL` (filter-VALUE-None case only).
  - `(FilterOperator.NIN, ["a","b"], "col NOT IN ($1, $2)", ["a","b"])` — `$nin` → `NOT IN`.
  - `(FilterOperator.NIN, [], "TRUE", [])` (`:77`) — **empty `$nin` → `TRUE`** (vacuous: nothing excluded). Diverges from our composer, which THROWS on an empty array (`filter-composer.ts:217`).
- **Integration (real DB, R2RClient)** — `references/r2r/py/tests/integration/test_filters.py:8` provides a `@pytest.fixture`; `:79 test_collection_id_ne_filter` (filter `{"collection_id": {"$ne": ...}}`, `:85`) and `:123 test_collection_id_nin_filter` (`:129`) exercise `$ne`/`$nin` against a live backend.
- **Absent-key negation: NOT TESTED (proven-negative per plan ADR D4).** Grepping `test_database_filters.py` + `test_filters.py` for absent/missing-key negation cases returns none — r2r's suite does not assert that a row LACKING the key matches `$ne`. This is the signal that M4 MUST add this integration test itself (`rules/testing.md` — real-pgvector boundary test).

### llama-index

llama-index core ships filter-logic UNIT tests at `references/llama-index/llama-index-core/tests/vector_stores/test_metadata_filters_logic.py` (operator-model logic), but the SQL translation + its DB tests live in provider packages under `llama-index-integrations/` (out of scope per ADR D3 — non-JSONB dialects).

## Coverage Corner 2 — Dependencies

### r2r

Filter composition is **raw parameterized SQL — no ORM** in the hot path. The param binder is a tiny helper class at `references/r2r/py/core/providers/database/filters.py:72-82`: `add(value)` appends to a `params` list and returns a `$N` placeholder, incrementing an index. This is a near-exact analog of our `ParamBuilder.bind()` (one global monotonic placeholder counter) — confirming our existing design is idiomatic and no new dependency is warranted for M4.

DB drivers in `references/r2r/py/pyproject.toml`: `psycopg-binary >=3.2.3` (`:22`), `asyncpg >=0.29.0` (`:41`), `sqlalchemy >=2.0.30` (`:84`) — but `filters.py` emits raw SQL strings, not SQLAlchemy expressions. **Lesson for M4: zero new runtime dependency — extend the existing raw-SQL composer.**

## Coverage Corner 3 — Tools

### r2r

Test tooling in `references/r2r/py/pyproject.toml`: `pytest >=8.2.0` (`:99`), `pytest-asyncio` (`:100`), `pytest-dependency` (`:101`), `pytest-mock` (`:102`), `pytest-cov` (`:103`), `pytest-xdist` (`:106`, parallel). Config block `[tool.pytest.ini_options]` (`:143`) with `testpaths` (`:146`). The integration filter tests use a `@pytest.fixture` (`test_filters.py:8`) provisioning an `R2RClient` against a running backend.

**Lesson for M4:** mirror this two-layer split with our stack — unit tests asserting the emitted SQL fragment (fast, `vitest.contract`) + integration tests against the real `ankane/pgvector` container (`vitest.integration`), exactly the pattern already used by our existing filter tests.

## Coverage Corner 4 — Techniques

### Negation NULL-semantics (the anchor) — r2r does NOT guard absent keys

`references/r2r/py/core/providers/database/filters.py:350-372` (`_build_standard_column_condition`):
- `:357-360` — when the **filter VALUE** is `None`: `$eq` → `field IS NULL`, `$ne` → `field IS NOT NULL`. (This is the filter-value-NULL case, NOT the row-key-absent case.)
- `:372` — standard `$ne`: `return f"{field} != {placeholder}"` — **bare `!=`, no `IS NULL OR` wrapper**.
- `:424` — `$nin`: `return f"{field} NOT IN (...)"` — bare `NOT IN`.

**Consequence:** for a JSONB path where the key is absent (`field` resolves to SQL `NULL`), r2r's `field != $1` evaluates to `NULL` → the row is excluded. r2r itself carries the absent-key footgun. Our composer's current `$ne` (`filter-composer.ts:182-184`, `c.metadata->>k <> v`) has the same gap.

**Recommended NULL-safe pattern for OUR composer** (improves on r2r):
```sql
-- $ne (NULL-safe: absent-key row matches)
(c.metadata->>K IS NULL OR c.metadata->>K::text <> V::text)
-- $nin (NULL-safe)
(c.metadata->>K IS NULL OR NOT (c.metadata->>K::text = ANY(V::text[])))
-- $not (wrapper): negate inner predicate, but preserve absent-key rows
(c.metadata->>K IS NULL OR NOT (<inner predicate>))
```
The `IS NULL OR` disjunction makes an absent-key row MATCH the negation — the Mongo-correct behavior. (Note: whether absent-key SHOULD match `$ne` is a documented semantic choice; Mongo says yes. We adopt Mongo semantics + document it.)

### `$or` / `$and` vacuous truth — r2r

`filters.py:107` — empty `$and` → `"TRUE"` (vacuously true); `:132` — empty `$or` → `"FALSE"` (vacuously false). Sub-conditions are filtered of trivial TRUE/FALSE before joining (`:119`, `:144`). Our composer currently returns `''` for empty logical arrays (`filter-composer.ts:126`) — semantically equivalent (no constraint) for `$and`, but our M4 should decide explicitly and test the empty-array logical case.

### `$not` shape — llama-index models it as a CONDITION-WRAPPER, not a value-op

`references/llama-index/llama-index-core/llama_index/core/vector_stores/types.py`:
- `FilterOperator` (`:63`) — value-position ops incl. `NE = "!="` (`:70`), `IN = "in"` (`:73`), `NIN = "nin"` (`:74`).
- `FilterCondition` (`:85`) — group-level: `AND` (`:89`), `OR` (`:90`), **`NOT = "not"  # negates the filter condition`** (`:91`).
- `MetadataFilters.condition` (`:148`) carries the group condition.

So llama-index treats `$not` as a **group/condition wrapper** (negate a whole sub-filter), parallel to `$and`/`$or`, NOT as a value-level operator like `$ne`. This is the cleaner shape for our composer too: implement `$not` as a logical wrapper in `composeNode`/`composeLogical` (sibling of `$and`/`$or`) that negates a nested filter, distinct from value-level `$ne`. This composes naturally with the NULL-safe disjunction above.

## Cross-cutting Comparison

| Aspect | r2r | llama-index (core) | Recommendation for M4 |
|---|---|---|---|
| `$ne` emit | bare `!=` (`filters.py:372`) | `NE="!="` modeled (`types.py:70`) | NULL-safe `(K IS NULL OR K <> V)` — improve on r2r |
| `$nin` empty array | → `TRUE` (vacuous, `test:77`) | n/a | keep our explicit THROW (`filter-composer.ts:217`) OR adopt vacuous-TRUE — decide in plan; THROW is louder/safer |
| `$not` shape | (path-based, no first-class `$not`) | condition-WRAPPER (`types.py:91`) | wrapper, sibling of `$and`/`$or` |
| `$or`/`$and` empty | TRUE/FALSE (`filters.py:107/132`) | condition enum | test empty-array logical explicitly |
| SQL build | raw `$N` param helper (`filters.py:72-82`) | n/a (model only) | reuse our `ParamBuilder` — no new dep |
| Tests | unit SQL-assert + integration real-DB | unit logic only | mirror: unit fragment-assert + integration pgvector |

## ADRs

### D1 — `$not` is a condition-wrapper, not a value operator

**Decision:** Implement `$not` as a logical wrapper (sibling of `$and`/`$or` in `composeNode`/`composeLogical`) that negates a nested filter, NOT as a value-level operator.

**Rationale:** llama-index models it exactly this way (`types.py:91`, `FilterCondition.NOT`); it composes cleanly with nested filters and avoids ambiguous per-field negation semantics. Value-level `$ne` already covers single-field inequality.

**Consequences:** `$not` accepts a filter object (like `$and`/$or` accept arrays); depth cap applies recursively; the inner predicate is wrapped with the NULL-safe disjunction.

### D2 — Negation is NULL-safe via `IS NULL OR` (Mongo semantics), improving on r2r

**Decision:** Emit `$ne`/`$nin`/`$not` as `(c.metadata->>K IS NULL OR NOT(<pred>))` so absent-key rows MATCH the negation, per Mongo semantics. Document the chosen semantics.

**Rationale:** r2r's bare `!=`/`NOT IN` (`filters.py:372`, `:424`) drops absent-key rows — a latent bug our current `$ne` shares (`filter-composer.ts:182-184`). Real-pgvector integration test is the only proof (per `rules/testing.md`). Aligns with KISS (one disjunction) + correctness over copying r2r verbatim.

**Consequences:** the existing `$ne` emit must be updated too (not just `$not`/`$nin`) for consistency; a regression integration test for absent-key negation is mandatory in M4.

## Recommendations for the project

1. **M4 implements `$not` as a logical wrapper** (D1) in `filter-composer.ts`, mirroring `$and`/`$or`; add to the Zod schema (`metadata-filter.ts` `TOP_LEVEL_OPERATORS`) and the HTTP allow-list.
2. **Make all negation NULL-safe** (D2): update `$ne` (existing), add `$nin` NULL-safety, and wrap `$not`. Add a real-pgvector integration test proving an absent-key row matches `$ne`/`$not` (the gap r2r never tested).
3. **Expose `$ne`/`$nin`/`$or` over HTTP** by removing the allow-list rejection (`retrievals.ts:64-72`); add a parity test asserting HTTP operator-set == library operator-set (anti-drift).
4. **Decide empty-array `$nin`/`$or` policy explicitly:** keep our loud THROW (`filter-composer.ts:217`) rather than r2r's silent vacuous-TRUE — fail-fast is more honest (Unbreakable Rule 8); document it.
5. **Zero new runtime dependency** — extend the raw-SQL composer + `ParamBuilder` (parity with r2r's `param_helper`).
6. **SDK + OpenAPI**: surface the new operators in `RetrievalParams` filter types + regenerate the spec; contract test must pass.

## Blocked questions (if any)

None — all 6 questions answered. Q4's absent-key-negation case is a proven-negative (r2r does not test it), which is itself the actionable finding (recommendation #2), per plan ADR D4.

## Halt-loop progress (audit trail)

Produced directly from verified source reads in one pass (r2r filters.py + tests + pyproject; llama-index types.py) — every citation line was opened and confirmed during the discover phase. No fabricated citations.

## Related

- Plan: `.claude/knowledge-base/discoveries/plans/filter-parity-sql-plan.md`
- Edge cases: `.claude/knowledge-base/reviews/filter-parity-sql-edge-cases-2026-06-23.md`
- Target code: `packages/core/src/domain/retrievers/filter-composer.ts`, `packages/core/src/contract/retrieval/metadata-filter.ts`, `packages/api/src/server/handlers/retrievals.ts`
- ROADMAP: M4
