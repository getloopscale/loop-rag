---
slug: filter-parity
milestone_id: M4
created_at: 2026-06-23
goal: Add $not (condition-wrapper) + NULL-safe negation to filter-composer and expose $ne/$nin/$or/$not over the HTTP retrievals API, proven by a lib↔HTTP operator parity test and a real-pgvector absent-key negation test.
---

# Plan: Metadata-filter parity ($ne / $nin / $or) + $not negation (M4)

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 empty-`$or`→`FALSE` MUST-FIX into T1.2; EC-2 `$not`-over-operator-object test; EC-3 unsupported-op-inside-`$not`/`$or` test; EC-4 group-`$not` vs Mongo field-`$not` divergence documented) — Expose the metadata-filter operators the library already implements (`$ne`/`$nin`/`$or`, `filter-composer.ts:182-225`) over the HTTP retrievals handler (today rejected at `retrievals.ts:64-72`), add a new `$not` condition-wrapper operator (sibling of `$and`/`$or`), and make ALL negation NULL-safe (`(K IS NULL OR NOT(pred))`) so absent-key rows match `$ne`/`$nin`/`$not` per Mongo semantics. Guard against future lib↔HTTP drift with a parity test, and prove the NULL-safe behavior against real pgvector. **Zero new runtime dependencies** — extends the existing raw-SQL composer + `ParamBuilder`.

## Goal

> Enable retrieval callers to use `$ne`/`$nin`/`$or`/`$not` metadata filters over the HTTP API with Mongo-correct absent-key semantics, measured by `pnpm --filter @usetheo/rag-api test -- retrievals` (operator-parity contract test green) AND `pnpm --filter @usetheo/rag test:integration -- filter-composer` (absent-key `$ne`/`$not` matches against real pgvector) both passing.

## Context

ROADMAP M4 (added 2026-06-23 from the Meilisearch feature cross-check). The discovery blueprint `knowledge-base/discoveries/blueprints/filter-parity-sql-blueprint.md` (SHIPPABLE 96.5) established two findings against r2r + llama-index: (1) **negation is not NULL-safe** in r2r (`references/r2r/py/core/providers/database/filters.py:372` bare `!=`, `:424` bare `NOT IN`) and our `$ne` shares the gap (`filter-composer.ts:182-184`) — a row LACKING the key is dropped from `$ne` instead of matching it; (2) **`$not` is best modeled as a condition-wrapper** (llama-index `FilterCondition.NOT`, `references/llama-index/llama-index-core/llama_index/core/vector_stores/types.py:91`), a sibling of `$and`/`$or`, not a value-level operator. The HTTP handler currently walls off `$ne`/`$nin`/`$or` (already in the lib) behind a 7-operator allow-list (`retrievals.ts:64-72`), capping retrieval precision — the floor of RAG quality.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/retrievers/filter-composer.ts` | 232 | `56e9226` (2026-06-23) | Translates Mongo-style `MetadataFilter` → parameterized SQL `WHERE` for `chunks.metadata` JSONB | Pre-filter single-pass strategy; `c.` alias; depth cap 8; parameterized keys (EC-2 security); `jsonb_typeof` numeric guard |
| `packages/core/src/contract/retrieval/metadata-filter.ts` | 94 | `56e9226` (2026-06-23) | Zod schema for the Mongo filter dialect; depth cap 8; top-level operator allow-set | `MAX_FILTER_DEPTH=8`; value-shape validation per operator; `$`-key rejection for unknown ops |
| `packages/core/src/domain/retrievers/filter-composer.test.ts` (NEW) | 0 | — | (NEW) co-located unit test asserting emitted SQL fragments per operator | — |
| `packages/core/src/contract/retrieval/metadata-filter.test.ts` | 168 | `56e9226` (2026-06-23) | Schema unit tests | existing cases stay green |
| `packages/core/tests/integration/retrievers/filter-composer.test.ts` | 287 | `56e9226` (2026-06-23) | Integration tests vs real pgvector | existing cases stay green |
| `packages/api/src/server/handlers/retrievals.ts` | 233 | `56e9226` (2026-06-23) | HTTP retrievals handler; 7-op allow-list `findUnsupportedOperator` | workspace scoping; 404/422 contract; value shapes validated by `MetadataFilterSchema` |
| `packages/api/tests/contract/retrievals.contract.test.ts` | 198 | `56e9226` (2026-06-23) | HTTP contract tests | existing cases stay green |
| `CHANGELOG.md` | `(current)` | `(current)` | public contract | `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `composeFilter(filter, builder)` in `filter-composer.ts:63` — **Callers (production):** `vector-retriever.ts`, `keyword-retriever.ts`, `retrievers/index.ts` (re-export); **Callers (tests):** `tests/integration/retrievers/filter-composer.test.ts`. **External (other repos):** no — internal domain surface.
- **Symbol:** `MetadataFilterSchema` in `metadata-filter.ts:85` — **Callers (production):** `retrievals.ts:89` (HTTP request schema reuses it). **External:** no.
- **Symbol:** `ALLOWED_OPERATORS` / `findUnsupportedOperator` in `retrievals.ts:64,114` — local to the handler; no external caller.
- **Symbol:** `ParamBuilder.bind(value)` in `retrievers/_internal/param-builder.ts:38` — used by composer + retrievers; unchanged by this plan (we only add new emit fragments that call `bind`).
- **SDK:** `RetrievalParams.filter?: Record<string, unknown>` (`packages/sdk/src/types.ts:41`) — already permissive; accepts any operator without a type change.

### Domain glossary

- **pre-filter** — the composed `WHERE` is glued inline with `ORDER BY vector <=> $1 LIMIT N` in one SQL pass (no post-filtering in app code).
- **condition-wrapper operator** — an operator (`$and`/`$or`/`$not`) whose value is a nested filter (or array of filters), as opposed to a value-level operator (`$eq`/`$ne`/…) whose value is a scalar/array.
- **absent-key row** — a chunk whose `metadata` JSONB lacks the filtered key, so `c.metadata->>'k'` is SQL `NULL`.
- **NULL-safe negation** — emitting `(c.metadata->>K IS NULL OR NOT(pred))` so absent-key rows MATCH a negation (Mongo `$ne`/`$nin`/`$not` semantics).

### Architecture boundaries affected

Per `rules/architecture.md`: the composer is domain infrastructure behind the retriever port (DIP — retrievers consume `composeFilter`; the HTTP handler depends on the contract schema, not the composer directly). No layer crossing is added — the change stays within `domain/retrievers` + `contract/retrieval` + the `api` handler that already depends on the contract. No new public package export.

## Prior Art & Related Work

- **Internal blueprint** — `knowledge-base/discoveries/blueprints/filter-parity-sql-blueprint.md` (SHIPPABLE 96.5): ADR D1 (`$not` as condition-wrapper), ADR D2 (NULL-safe negation via `IS NULL OR`), Recommendations #1-#6.
- **Reference project (r2r)** — `references/r2r/py/core/providers/database/filters.py:357-363` (filter-value-NULL handling), `:372` (bare `!=`), `:424` (bare `NOT IN`), `:107/132` (vacuous truth `$and []`→TRUE / `$or []`→FALSE). r2r is our composer's documented design source (`filter-composer.ts:19`).
- **Reference project (llama-index)** — `references/llama-index/llama-index-core/llama_index/core/vector_stores/types.py:70` (`NE="!="`), `:74` (`NIN="nin"`), `:91` (`FilterCondition.NOT` "negates the filter condition") — informs the `$not`-as-wrapper API shape.
- **r2r test pattern** — `references/r2r/py/tests/unit/retrieval/test_database_filters.py:71-77` (parametrized SQL-emit asserts; `$nin []`→TRUE at `:77`); `references/r2r/py/tests/integration/test_filters.py:79,123` (real-DB `$ne`/`$nin`). Absent-key negation is NOT tested by r2r — M4 adds it (blueprint negative-finding ADR on Q4).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `zod` | `^3` (workspace) | npm | Validates the `MetadataFilter` schema (`metadata-filter.ts`); `$not` added to the existing schema, no new dep |
| `@hono/zod-openapi` | (workspace) | npm | OpenAPI route def for retrievals (`retrievals.ts:39`); filter stays `oz.record(oz.unknown())`, unchanged |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why this one |
|---|---|---|---|---|
| (none) | — | — | — | M4 extends the existing raw-SQL composer + `ParamBuilder`; zero new runtime dependencies (blueprint Recommendation #5) |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] `$ne` and `$nin` emit NULL-safe SQL (`(K IS NULL OR …)`) so absent-key rows match (T1.1)
- [ ] `$not` condition-wrapper added to composer + schema, NULL-safe, depth-capped (T1.2)
- [ ] HTTP handler accepts `$ne`/`$nin`/`$or`/`$not`; `findUnsupportedOperator` recurses into `$not` object (T2.1)
- [ ] Parity test asserts the HTTP allow-set == the library-supported operator set (T2.1)
- [ ] Real-pgvector integration test proves absent-key row matches `$ne`/`$not`; empty-array policy asserted (T3.1)
- [ ] SDK round-trips the new operators; OpenAPI contract test stays green (T3.2)

## ADRs

### D1 — `$not` is a condition-wrapper (sibling of `$and`/`$or`), not a value operator

- **Decision:** Implement `$not` in `composeNode`/`composeLogical` as a logical wrapper whose value is a single nested filter object; emit `NOT (<inner>)` wrapped NULL-safely. Add `$not` to the schema's `TOP_LEVEL_OPERATORS`.
- **Rationale:** llama-index models negation this way (`types.py:91`, blueprint ADR D1); it composes cleanly with nested filters and avoids ambiguous per-field negation. Value-level `$ne` already covers single-field inequality.
- **Alternatives considered:** (a) `$not` as a value-level operator `{field: {$not: {$eq: x}}}` — rejected: duplicates `$ne`, complicates the value-operator object, and llama-index/Mongo both treat `$not` at field-or-group level inconsistently; the wrapper form is the simplest coherent subset. (b) skip `$not` entirely — rejected: it is an explicit M4 DoD item.
- **Consequences:** `$not` accepts one filter object (not an array); depth cap applies recursively; one new branch in `composeNode`.

### D2 — Negation is NULL-safe via `IS NULL OR` (Mongo semantics), improving on r2r

- **Decision:** Emit `$ne`/`$nin`/`$not` as `(c.metadata->>K IS NULL OR NOT(<pred>))` so absent-key rows MATCH. Update the EXISTING `$ne` emit too (not just new operators) for consistency. Document the adopted semantics in the composer.
- **Rationale:** r2r's bare `!=`/`NOT IN` (`filters.py:372,424`) drops absent-key rows — a latent bug our `$ne` shares (`filter-composer.ts:182-184`). Mongo `$ne` matches documents missing the field; we adopt that. Per `rules/testing.md`, a real-pgvector integration test is the only proof. Aligns with KISS (one disjunction).
- **Alternatives considered:** (a) copy r2r verbatim (bare negation) — rejected: propagates the absent-key bug. (b) COALESCE the extract to a sentinel — rejected: sentinel collisions with real data; `IS NULL OR` is unambiguous.
- **Consequences:** changes the result set of EXISTING `$ne` queries for absent-key rows (now match). Documented as a deliberate semantic fix in CHANGELOG; covered by a regression integration test.

### D3 — Empty-array `$nin`/`$in` keeps the loud THROW, not r2r's vacuous TRUE/FALSE

- **Decision:** Retain the existing empty-array rejection (`filter-composer.ts:217` throws `RetrieverError`) rather than adopting r2r's `$nin []`→TRUE (`test_database_filters.py:77`).
- **Rationale:** an empty `$in`/`$nin` is almost always a caller bug; failing loud (Unbreakable Rule 8) beats silently returning everything/nothing. Blueprint Recommendation #4.
- **Alternatives considered:** vacuous TRUE/FALSE like r2r — rejected: silent dishonesty hides query-construction bugs.
- **Consequences:** behavior unchanged for empty arrays; documented + tested.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| D2 changes existing `$ne` result sets (absent-key rows now match) — a behavior change for current callers | Medium | Document in CHANGELOG as a semantic fix; add a regression integration test; `$ne` is currently lib-only (not exposed over HTTP) so the blast radius is internal | core |
| `$not` recursion + NULL-safe wrapping increases composer branching/complexity | Low | Keep `$not` a thin wrapper reusing `composeNode`; assert cyclomatic ≤ 10; depth cap 8 already bounds nesting | core |
| `findUnsupportedOperator` must recurse into `$not` (object), not just arrays — easy to miss → `$not` silently rejected or its inner ops unvalidated | Medium | Explicit test: a `$not` wrapping a disallowed inner op returns 422; parity test guards the operator set | api |

## Unresolved Questions

- Q1 — Should `$not` wrap a single filter object only, or also accept an array (implicit AND)? **Resolved at plan time:** single object (D1); an array is expressible as `$not: {$and: [...]}`. KISS.
- Q2 — Does the depth cap count a `$not` level the same as `$and`/`$or`? **Resolved:** yes — `$not` recurses via the same `composeNode(depth+1)` path, so the cap-8 invariant holds uniformly.

## Dependency Graph

```
Phase 1 (lib: NULL-safe negation + $not) ──▶ Phase 2 (HTTP expose + parity) ──▶ Phase 3 (integration proof + SDK)
                                                                                       │
                                                                                       ▼
                                                                            Final: Integration Validation
```

Phase 1 is the blocker (schema + composer). Phase 2 depends on the schema accepting `$not`. Phase 3 proves end-to-end. Sequential — no parallelism (each phase consumes the prior's contract).

---

## Phase 1: Library — NULL-safe negation + `$not` wrapper

**Objective:** Make `$ne`/`$nin` NULL-safe and add the `$not` condition-wrapper in the composer + schema, proven by co-located unit tests on the emitted SQL.

### T1.1 — NULL-safe `$ne` / `$nin`

#### Objective
Update the existing `$ne` and `$nin` emits so an absent-key row matches the negation.

#### Why this step (action + reasoning)

1. **What this step does** — rewrites the `$ne` emit (`filter-composer.ts:182-184`) and the `$nin` branch (`:223-225`) to `(c.metadata->>K IS NULL OR <bare negation>)`.
2. **Why it is necessary now** — blueprint ADR D2 found r2r's bare negation drops absent-key rows and our `$ne` shares the bug; fixing it is the correctness core of M4. Doing it before `$not` (T1.2) means `$not` can reuse the same NULL-safe helper.

#### Evidence
`filter-composer.ts:182-184` (`$ne` bare `<>`), `:223-225` (`$nin` `NOT (… = ANY)`); blueprint ADR D2; `references/r2r/py/core/providers/database/filters.py:372` (bare `!=` r2r footgun).

#### Files to edit
```
packages/core/src/domain/retrievers/filter-composer.ts — NULL-safe $ne + $nin emit; extract a negateNullSafe(keyPh, predicate) helper
packages/core/src/domain/retrievers/filter-composer.test.ts — RED unit tests asserting the emitted SQL fragment (NEW)
```

#### Deep file dependency analysis
- `filter-composer.ts` (Baseline row 1): change `composeOperator` `$ne`/`$nin` branches to wrap with `(keyExtract IS NULL OR …)`. Downstream: `vector-retriever.ts`/`keyword-retriever.ts` consume the `where` string unchanged (still one fragment).
- New co-located `filter-composer.test.ts` is picked by `vitest.contract.config.ts` glob `src/**/*.test.ts`.

#### Deep Dives
- Invariant (Baseline): keys stay parameterized (`->>${keyPh}::text`); the NULL check uses the SAME bound key placeholder — bind key once, reuse the placeholder for both `IS NULL` and the predicate.
- Edge cases: `$ne` to a present-but-different value still matches (existing); absent key now matches; `$ne` to the exact value still excludes.

#### Pseudo-code / Signatures
```pseudocode
function negateNullSafe(keyPh, predicateSql):
  return `(c.metadata->>${keyPh}::text IS NULL OR NOT (${predicateSql}))`
# $ne x  -> negateNullSafe(keyPh, `c.metadata->>${keyPh}::text = ${vPh}::text`)
# $nin [..] -> negateNullSafe(keyPh, `c.metadata->>${keyPh}::text = ANY(${vPh}::text[])`)
# input row {color:"red"} with filter {color:{$ne:"red"}} -> excluded
# input row {} (no color) with filter {color:{$ne:"red"}} -> MATCHED
```

#### Tasks
1. Add `negateNullSafe(keyPh, predicate)` helper.
2. Rewrite `$ne` to use it (bind key once).
3. Rewrite `$nin` to use it (keep the empty-array THROW per D3).
4. Add co-located unit tests asserting the fragments.

#### TDD
```
RED:     test_ne_emits_null_safe_disjunction() — $ne fragment contains `IS NULL OR NOT`
RED:     test_nin_emits_null_safe_disjunction() — $nin fragment NULL-safe
RED:     test_nin_empty_array_still_throws() — empty $nin throws RetrieverError (D3)
GREEN:   Implement negateNullSafe + rewire $ne/$nin
REFACTOR: extract shared key-bind; None expected beyond that
VERIFY:  pnpm --filter @usetheo/rag test -- filter-composer
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `$ne`/`$nin` fragments are NULL-safe — verified by `pnpm --filter @usetheo/rag test -- filter-composer` green
- [ ] empty `$nin` still throws — asserted in the same suite
- [ ] Pass: complexity — `composeOperator` cyclomatic ≤ 10 (manual audit / `npx complexity` on the file)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- filter-composer` covers the new branches ≥ 90%
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — `filter-composer.ts` ≤ 500 lines (`wc -l`)

#### DoD
- [ ] All tasks completed and validated
- [ ] Tests passing — `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] File-size budget respected

### T1.2 — `$not` condition-wrapper (composer + schema)

#### Objective
Add `$not` as a logical wrapper that negates a nested filter, NULL-safely, in both the composer and the Zod schema.

#### Why this step (action + reasoning)

1. **What this step does** — adds a `$not` branch in `composeNode` (`filter-composer.ts:96-99`) that composes the inner filter and wraps it NULL-safely; adds `$not` to `TOP_LEVEL_OPERATORS` (`metadata-filter.ts:10`) accepting a nested filter.
2. **Why it is necessary now** — `$not` is an explicit M4 DoD item; blueprint ADR D1 fixes its shape as a wrapper. Reuses T1.1's NULL-safe helper.

#### Evidence
`filter-composer.ts:96-110` (`composeNode` logical dispatch), `metadata-filter.ts:10,60-63` (`TOP_LEVEL_OPERATORS` + key validation); blueprint ADR D1; `references/llama-index/.../vector_stores/types.py:91` (`FilterCondition.NOT`).

#### Files to edit
```
packages/core/src/domain/retrievers/filter-composer.ts — $not branch in composeNode (wraps composeNode(inner, depth+1))
packages/core/src/contract/retrieval/metadata-filter.ts — add $not to TOP_LEVEL_OPERATORS; $not value = nested filter; depth counts it
packages/core/src/domain/retrievers/filter-composer.test.ts — RED $not unit tests
packages/core/src/contract/retrieval/metadata-filter.test.ts — RED schema tests for $not
```

#### Deep file dependency analysis
- `filter-composer.ts` (Baseline row 1): new `$not` branch in `composeNode` next to `$and`/`$or` (`:96`). It calls `composeNode(value, builder, depth+1)` then wraps with NULL-safety only at the field level — for a wrapper, the inner already emits field predicates; `$not` emits `NOT (<inner>)`. Absent-key safety is handled by the field-level emits (T1.1) for value-ops inside; for a `$not` directly over a field-eq, the wrapper relies on the inner `composeField`. Decision: `$not` emits `NOT (innerSql)`; absent-key correctness for the simple `$not:{field:value}` case is added by also OR-ing `IS NULL` when the inner is a single field predicate (documented in Deep Dives).
- `metadata-filter.ts` (Baseline row 2): `TOP_LEVEL_OPERATORS` gains `$not`; `measureDepth` already recurses generic objects (`:48-51`) so depth counts; `validateKeys` (`:60`) accepts `$not`.

#### Deep Dives
- Data structure: `$not` value is a `MetadataFilter` (object), NOT an array (D1). Reject array with `RetrieverError`.
- Invariant: depth cap 8 holds — `$not` increments depth like `$and`/`$or`.
- Edge case: `{$not: {color: "red"}}` → `NOT (c.metadata->>k = v)` must still match absent-key rows → wrap `(c.metadata->>k IS NULL OR NOT(...))` when inner is a single bare-field eq. Nested `{$not: {$and:[...]}}` → `NOT (...)` (group negation; absent-key semantics defer to inner field emits).
- Edge case: empty `$not: {}` → composeNode returns '' → `$not` of nothing → throw `RetrieverError` ("$not requires a non-empty filter").

#### Pseudo-code / Signatures
```pseudocode
# in composeNode, alongside $and/$or:
if k == '$not':
  if isArray(v): throw RetrieverError('$not expects a filter object, not array')
  inner = composeNode(v, builder, depth+1)
  if inner == '': throw RetrieverError('$not requires a non-empty filter')
  return `NOT (${inner})`
# schema: TOP_LEVEL_OPERATORS = {$and, $or, $not}; $not -> RawMetadataFilterSchema (object)
# {$not:{status:"archived"}} on row {} -> matches (absent key); on {status:"archived"} -> excluded
```

#### Tasks
1. Add `$not` branch to `composeNode` (object-only, non-empty); NULL-safe wrap when the inner is a single non-`$` field key, plain `NOT(inner)` otherwise (EC-2).
2. Add `$not` to `TOP_LEVEL_OPERATORS` + schema union (value = nested filter).
3. Ensure `measureDepth`/`validateKeys` handle `$not`.
4. **(EC-1 MUST-FIX)** In `composeLogical`, when all children are empty: return `'FALSE'` for `$or` (vacuously false, match-none) and `''` for `$and` (vacuously true) — mirrors r2r `filters.py:107/132`. Fixes the empty-`$or`→match-ALL correctness hole exposed by HTTP `$or`.
5. **(EC-4 DOCUMENT)** Add a doc-comment note: `$not` is group-level (llama-index shape, ADR D1), a deliberate divergence from MongoDB's field-level `$not`.
6. Add composer + schema unit tests.

#### TDD
```
RED:     test_not_wraps_inner_with_NOT() — {$not:{a:"x"}} emits NOT (...)
RED:     test_not_absent_key_matches() — fragment includes IS NULL OR for single-field inner
RED:     test_not_over_operator_object_absent_key() — {$not:{score:{$gt:5}}} emits plain NOT(inner) (EC-2, pinned behavior)
RED:     test_not_rejects_array() — {$not:[...]} throws
RED:     test_not_empty_throws() — {$not:{}} throws
RED:     test_or_empty_array_is_FALSE() — {$or:[]} emits FALSE not '' (EC-1 MUST-FIX)
RED:     test_and_empty_array_is_vacuous_true() — {$and:[]} emits '' (no constraint)
RED:     test_schema_accepts_not() — MetadataFilterSchema.parse({$not:{a:"x"}}) ok
RED:     test_schema_not_depth_counted() — deep $not nesting > 8 rejected
GREEN:   Implement $not branch + empty-$or FALSE + schema
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- "filter-composer|metadata-filter"
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] `$not` wraps inner filter with `NOT (...)`, NULL-safe for single-field inner — verified by `pnpm --filter @usetheo/rag test -- filter-composer` green
- [ ] schema accepts `$not` + counts its depth — verified by `pnpm --filter @usetheo/rag test -- metadata-filter` green
- [ ] `$not` array / empty rejected — asserted in the suite
- [ ] Pass: complexity — `composeNode` cyclomatic ≤ 10 (manual audit)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- "filter-composer|metadata-filter"` ≥ 90% on changed branches
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — both files ≤ 500 lines (`wc -l`)

#### DoD
- [ ] All tasks completed and validated
- [ ] Tests passing — `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] File-size budget respected

---

## Phase 2: HTTP exposure + operator parity

**Objective:** Accept `$ne`/`$nin`/`$or`/`$not` over the retrievals API and guard against future lib↔HTTP drift.

### T2.1 — Expand HTTP allow-list + parity test

#### Objective
Accept the four operators over HTTP and guarantee HTTP==lib parity.

> **Implementation refinement (TDD-discovered):** the original mechanism (keep an `ALLOWED_OPERATORS` allow-list derived from `SUPPORTED_OPERATORS` + `findUnsupportedOperator`) turned out REDUNDANT — `MetadataFilterSchema` (the shared lib contract, already reused at parse) rejects unknown operators via `.strict()` + `validateKeys`. Keeping a second gate would be dead/duplicate code (violates KISS + risks a code-quality dead-code finding). **Final design: remove the allow-list entirely; `MetadataFilterSchema` is the single operator gate.** Parity becomes STRUCTURAL (HTTP reuses the lib schema, so drift is impossible) and is proven BEHAVIORALLY (a contract test asserts every `SUPPORTED_OPERATORS` value is accepted over HTTP). Unknown ops (`$regex`) now return `422 invalid_request` (from the schema) instead of `unsupported_operator`.

#### Why this step (action + reasoning)

1. **What this step does** — adds `$ne`/`$nin`/`$or`/`$not` to `ALLOWED_OPERATORS` (`retrievals.ts:64-72`), fixes `findUnsupportedOperator` (`:114`) to recurse into `$not`'s object value, and adds a parity test deriving both sets.
2. **Why it is necessary now** — the lib (Phase 1) now supports the full set; the HTTP wall (`retrievals.ts:64-72`) is the only thing rejecting it. The parity test prevents the drift that caused M4 to exist.

#### Evidence
`retrievals.ts:64-72` (allow-list), `:114-130` (`findUnsupportedOperator` recurses arrays but NOT objects → misses `$not`); blueprint Recommendation #3.

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — ALLOWED_OPERATORS += $ne,$nin,$or,$not; findUnsupportedOperator recurses into $not object
packages/api/tests/contract/retrievals.contract.test.ts — RED: $ne/$nin/$or/$not now accepted (200, not 422); $not wrapping a bad op → 422; parity test
```

#### Deep file dependency analysis
- `retrievals.ts` (Baseline row 6): `ALLOWED_OPERATORS` set grows; `findUnsupportedOperator` gains an object-recursion branch for `$not` (today only arrays recurse, `:119-126`). Downstream: none beyond the handler.
- Parity: derive the library operator set from a single exported constant so the test compares against truth, not a hardcoded copy. Add `SUPPORTED_OPERATORS` export to `filter-composer.ts` (or `metadata-filter.ts`) and assert `ALLOWED_OPERATORS ⊆/== SUPPORTED_OPERATORS`.

#### Deep Dives
- Invariant: value shapes are still validated by `MetadataFilterSchema` at parse; the allow-list only governs operator surface.
- Edge case: `{$not: {$regex: ...}}` (unsupported inner) → `findUnsupportedOperator` must descend into `$not`'s object and return `$regex` → 422.

#### Pseudo-code / Signatures
```pseudocode
ALLOWED_OPERATORS = {$eq,$gt,$gte,$lt,$lte,$in,$and, $ne,$nin,$or,$not}
# in findUnsupportedOperator, after the array branch:
else if k == '$not' and isObject(v): recurse(v)
# parity test: expect(ALLOWED_OPERATORS) toEqual(SUPPORTED_OPERATORS from lib)
```

#### Tasks
1. Export `SUPPORTED_OPERATORS` from the lib (single source of truth).
2. Add the four operators to `ALLOWED_OPERATORS`.
3. Recurse into `$not` object in `findUnsupportedOperator`.
4. Add contract tests (accept new ops; `$not`+bad-inner → 422) + parity test.

#### TDD
```
RED:     test_http_accepts_ne_nin_or() — filters with $ne/$nin/$or return 200
RED:     test_http_accepts_not() — {$not:{...}} returns 200
RED:     test_http_not_with_unsupported_inner_422() — {$not:{$regex:..}} → 422 (object recursion)
RED:     test_unsupported_op_inside_or_rejected() — {$or:[{a:{$regex:..}}]} → 422 (array recursion, EC-3)
RED:     test_operator_parity_http_equals_lib() — ALLOWED_OPERATORS == SUPPORTED_OPERATORS
GREEN:   Expand allow-list + recurse $not + export SUPPORTED_OPERATORS
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- retrievals
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] HTTP accepts `$ne`/`$nin`/`$or`/`$not` — verified by `pnpm --filter @usetheo/rag-api test -- retrievals` green
- [ ] `$not` with unsupported inner returns 422 — asserted in the suite
- [ ] parity test green (HTTP set == lib set) — `pnpm --filter @usetheo/rag-api test -- retrievals`
- [ ] Pass: complexity — `findUnsupportedOperator` cyclomatic ≤ 10 (manual audit)
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-api test -- retrievals` ≥ 90% on changed branches
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: size — `retrievals.ts` ≤ 500 lines (`wc -l`)

#### DoD
- [ ] All tasks completed and validated
- [ ] Tests passing — `pnpm --filter @usetheo/rag-api test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`
- [ ] File-size budget respected

---

## Phase 3: Integration proof (real pgvector) + SDK

**Objective:** Prove the NULL-safe negation against a real database and confirm the SDK + OpenAPI surface the operators.

### T3.1 — Real-pgvector absent-key negation test

#### Objective
Prove that an absent-key row matches `$ne`/`$not` against real pgvector — the gap r2r never tested.

#### Why this step (action + reasoning)

1. **What this step does** — extends `tests/integration/retrievers/filter-composer.test.ts` with seeded chunks (some lacking the key) and asserts `$ne`/`$not` include the absent-key row; asserts empty `$nin` throws.
2. **Why it is necessary now** — per `rules/testing.md` + the blueprint NULL-safe-negation + negative-finding ADRs, a real-DB test is the only proof of SQL NULL-semantics; unit fragment asserts cannot prove the actual row-matching behavior.

#### Evidence
`tests/integration/retrievers/filter-composer.test.ts` (existing real-pgvector suite); the blueprint negative-finding ADR ("r2r does not test absent-key negation"); `references/r2r/py/tests/integration/test_filters.py:79`.

#### Files to edit
```
packages/core/tests/integration/retrievers/filter-composer.test.ts — seed absent-key chunks; assert $ne/$not match them; empty $nin throws
```

#### Deep file dependency analysis
- Existing integration suite (Baseline row 5) already wires real pgvector. Add cases; no production code change in this task (proves T1.1/T1.2).

#### Deep Dives
- Setup: insert chunks with metadata `{color:"red"}`, `{color:"blue"}`, and `{}` (no color).
- Assert: `{color:{$ne:"red"}}` returns blue AND the no-color chunk; `{$not:{color:"red"}}` same; `{color:{$eq:"red"}}` returns only red (no regression).
- Invariant (Baseline): existing cases stay green.

#### Pseudo-code / Signatures
```pseudocode
seed: [{id:a, meta:{color:red}}, {id:b, meta:{color:blue}}, {id:c, meta:{}}]
retrieve(filter={color:{$ne:"red"}}) -> ids contains b AND c (not a)
retrieve(filter={$not:{color:"red"}}) -> ids contains b AND c
retrieve(filter={color:{$nin:[]}}) -> throws RetrieverError
```

#### Tasks
1. Seed absent-key chunk fixtures.
2. Add `$ne` absent-key assertion.
3. Add `$not` absent-key assertion.
4. Add empty-`$nin` throw assertion.

#### TDD
```
RED:     test_integration_ne_matches_absent_key() — absent-key row in results
RED:     test_integration_not_matches_absent_key() — absent-key row in results
RED:     test_integration_eq_no_regression() — $eq still excludes absent-key
GREEN:   (production code from Phase 1/2 already implements; this proves it)
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test:integration -- filter-composer
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] absent-key row matches `$ne`/`$not` against real pgvector — verified by `pnpm --filter @usetheo/rag test:integration -- filter-composer` green
- [ ] `$eq` no-regression asserted — same suite
- [ ] Pass: coverage — integration suite exercises the NULL-safe branches (observed green)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — test file ≤ 500 lines (`wc -l`)

#### DoD
- [ ] Integration tests passing — `pnpm --filter @usetheo/rag test:integration -- filter-composer` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`

### T3.2 — SDK round-trip + OpenAPI contract

#### Objective
Confirm the SDK passes the new operators through and the OpenAPI contract test stays green.

#### Why this step (action + reasoning)

1. **What this step does** — adds an SDK test asserting a filter with `$ne`/`$not` is serialized into the request body unchanged (filter is `Record<string, unknown>`, already permissive); confirms the OpenAPI contract test passes (filter is `oz.record(oz.unknown())`, no enum to change).
2. **Why it is necessary now** — closes the DoD "SDK + OpenAPI" item; proves no SDK type change is needed (honest scoping) and that the spec still validates.

#### Evidence
`packages/sdk/src/types.ts:41` (`filter?: Record<string, unknown>`); `retrievals.ts:142` (OpenAPI `filter: oz.record(oz.unknown())`); SDK resource `packages/sdk/src/resources/retrievals.ts`.

#### Files to edit
```
packages/sdk/src/resources/retrievals.test.ts — RED: filter with $ne/$not round-trips into request body (NEW or extend)
```

#### Deep file dependency analysis
- SDK `RetrievalParams.filter` is already `Record<string, unknown>` — no type change. The test asserts the body is passed through verbatim via the injected fake fetch.
- OpenAPI contract test (existing in api) already validates `GET /v1/openapi.json`; no change needed — assert it stays green.

#### Deep Dives
- Edge case: the SDK must NOT strip/transform the filter; assert deep-equality of the sent body's `filter`.

#### Pseudo-code / Signatures
```pseudocode
fakeFetch captures body
client.retrievals.create({collection_id, query, filter:{$not:{color:"red"}}})
assert captured.body.filter deepEquals {$not:{color:"red"}}
```

#### Tasks
1. Add SDK round-trip test for `$ne`/`$not` filters via injected fake fetch.
2. Confirm OpenAPI contract test green (no spec change).

#### TDD
```
RED:     test_sdk_passes_not_filter_verbatim() — body.filter deep-equals input
GREEN:   (no SDK code change expected — filter already permissive)
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test -- retrievals
```

#### Concurrency tests (only when applicable)

(none — single-threaded)

#### Acceptance Criteria
- [ ] SDK round-trips `$ne`/`$not` filters verbatim — verified by `pnpm --filter @usetheo/rag-sdk test -- retrievals` green
- [ ] OpenAPI contract test green — `pnpm --filter @usetheo/rag-api test -- openapi`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings
- [ ] Pass: size — test file ≤ 500 lines (`wc -l`)

#### DoD
- [ ] SDK tests passing — `pnpm --filter @usetheo/rag-sdk test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `$ne`/`$nin` NULL-safe (absent-key matches) | T1.1 | NULL-safe disjunction emit |
| 2 | `$not` condition-wrapper (composer + schema) | T1.2 | new `$not` branch + schema op |
| 3 | Expose `$ne`/`$nin`/`$or`/`$not` over HTTP | T2.1 | allow-list expansion + `$not` recursion |
| 4 | Parity guard (HTTP set == lib set) | T2.1 | exported `SUPPORTED_OPERATORS` + parity test |
| 5 | Prove absent-key negation on real pgvector | T3.1 | integration seed + assert |
| 6 | Empty-array `$nin` loud THROW (D3) | T1.1, T3.1 | retained throw + tests |
| 7 | SDK + OpenAPI surface the operators | T3.2 | round-trip test + contract green |
| 8 | Empty `$or:[]`→FALSE not match-all (EC-1) | T1.2 | `composeLogical` emits FALSE for empty `$or` |
| 9 | `$not`/`$or` reject unsupported nested op (EC-3) | T2.1 | object + array recursion in `findUnsupportedOperator` |

**Coverage: 9/9 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green (per-package runners)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased] § Added` (Unbreakable Rule 6)
- [ ] Backward compatibility — `$ne` semantic change (D2) documented; no other public-API break (SDK filter type unchanged)
- [ ] Plan-specific: operator parity test guards lib↔HTTP drift; absent-key negation proven on real pgvector
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move this plan to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The composer is pure string composition, but the composed SQL runs against pgvector via the retrievers (DB I/O). The relevant failure surface is the negation SQL behaving incorrectly on real data:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:chunks` (pgvector, DB) | absent-key row wrongly dropped from `$ne`/`$not` (the NULL footgun) | T3.1 seeds a chunk with no `color` key; queries `{color:{$ne:"red"}}` against the real container | the absent-key chunk IS returned (NULL-safe negation); no silent drop |
| `postgres:chunks` (pgvector, DB) | empty `$nin` silently returns everything | T3.1 queries `{color:{$nin:[]}}` | `RetrieverError` thrown (D3) — never a silent always-true |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the full chain works against real pgvector + the HTTP boundary.

### Execution
```
pnpm -r test                                            # all package unit/contract suites
pnpm --filter @usetheo/rag test:integration -- filter-composer   # real pgvector
pnpm -r typecheck
pnpm -r lint
```

### Acceptance Criteria
- [ ] All test suites green (unit + contract + integration)
- [ ] Coverage ≥ 90% on changed files (composer negation branches: 100%)
- [ ] Zero type errors
- [ ] Zero lint warnings
- [ ] Failure scenarios green — absent-key `$ne`/`$not` match + empty-`$nin` throw observed against real pgvector

### If Validation Fails
1. Separate plan-caused failures from pre-existing (the known `pnpm -r test` cross-package env-bleed in `worker-stage-executor` is pre-existing — validate via per-package runners).
2. Fix all plan-caused failures.
3. Re-run the chain.
