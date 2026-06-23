# Review — M4 filter-parity ($ne / $nin / $or / $not + NULL-safe negation)

**Date:** 2026-06-23
**Slice:** M4 metadata-filter parity + NULL-safe negation
**Implementation:** commit `ed1925c` → absorption `ec264c6`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/api-design, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 1 | 1 | 3 |
| tests | READY_TO_MERGE | 0 | 0 | 1 | 1 | 1 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 2 | 1 |
| domain (api-design) | **NEEDS_FIXES** | 0 | 2 | 1 | 1 | 1 |
| wiring | READY_TO_MERGE | 0 | 0 | 1 | 1 | 1 |

0 BLOCKER. The single NEEDS_FIXES (api-design) raised 2 HIGH — both **contract-transparency gaps** (not behavioral defects) — plus a MEDIUM that converged with architecture + tests. All absorbed.

Independent confirmations: wiring proved end-to-end integration (export → barrel → handler → schema gate → retriever → composer → real SQL) with `findUnsupportedOperator` fully removed (no dead code); cross-validation mapped all 9 Coverage-Matrix gaps to evidence and validated the allow-list-removal refinement is documented + sound; tests confirmed the NULL-safe negation is proven against REAL pgvector with set-level assertions; architecture confirmed the single-gate design eliminates the drift class.

## The convergent finding (architecture MEDIUM + tests MEDIUM + api-design MEDIUM/HIGH)

Three reviewers flagged the `$not`-over-operator-object case: `{$not:{score:{$gt:5}}}` emitted plain `NOT(inner)` which, for an absent-key row, evaluates to `NOT(NULL) = NULL` → the row was **dropped** (Mongo-divergent: Mongo matches absent fields). The behavior was untested and the code comment was misleading.

## Resolution (absorbed 2026-06-23 — commit `ec264c6`)

| Finding | Sev | Reviewer(s) | Action |
|---|---|---|---|
| single-field `$not` over an operator-object dropped absent-key rows (Mongo-divergent), untested, misleading comment | MEDIUM | arch + tests + api-design | **FIXED** — `composeNot` now NULL-wraps ANY single-field inner via `composeField`: `(field IS NULL OR NOT(pred))`. `{$not:{score:{$gt:5}}}` now matches absent-key rows (Mongo-correct). Multi-field `$not` stays plain `NOT(...)` (documented). Added real-pgvector test `integration_filter_not_operator_object_absent_key_matches` + unit `test_not_over_single_field_operator_object_is_null_safe` + `test_not_over_multi_field_emits_plain_not`. |
| `$not` absent-key integration test asserted only `toHaveLength(2)` | MEDIUM | tests | **FIXED** — now asserts the returned set (`colors === ['(absent)','blue']`), mirroring the `$ne` test. |
| group-level `$not` vs MongoDB field-level `$not` divergence undocumented | HIGH | api-design | **FIXED** — documented in CHANGELOG `§ Added` + the OpenAPI `filter` field description (`{"$not":{<filter>}}` group-level; field-level unsupported → 422). |
| BREAKING error-contract change (`unsupported_operator`+`operator` → `invalid_request`) undocumented | HIGH | api-design | **FIXED** — CHANGELOG `§ Changed` BREAKING entry + 422 route-doc description updated. |
| present-but-null conflation in `negateNullSafe` undocumented | LOW | api-design | **FIXED** — code comment added (acceptable: null values schema-rejected at filter + storage). |
| stale "allow-list derived from" comment in parity test | INFO | wiring | **FIXED** — refreshed to "structural parity via shared schema". |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| arch LOW — schema accepts nested-filter object under arbitrary key; rejection deferred to compose-time throw | **ACCEPTED** — malformed input still rejected (composer `RetrieverError`); keys parameterized; backstop holds. Tightening is a non-blocking future option. |
| nested negation-of-negation `{$not:{x:{$ne:y}}}` not canonicalized | **ACCEPTED + DOCUMENTED** — pathological double-negative; write `{x:y}`. Noted in `composeNot` doc-comment. |
| api-design INFO — OpenAPI `filter` was opaque `record(unknown)` | **ADDRESSED** — enriched with an `.openapi({description})` documenting the operator surface. |
| tests LOW + wiring MEDIUM — integration suite flaky under shared-DB pollution | **ACCEPTED (pre-existing)** — the M4 file is `setupCleanDb`-isolated; flakiness is shared-dev-DB harness debt affecting baseline tests equally. Tracked separately. |
| schema-introspection integration test (8 vs 13 tables) | **ACCEPTED (pre-existing, unrelated)** — stale assertion not updated when api_keys/users/workspaces/elements tables shipped in prior milestones; environment-specific (shared dev DB). Not caused by M4 (no schema/table change). |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm --filter @usetheo/rag test` → **451** green; `@usetheo/rag-api` → **606** (+3 todo); `@usetheo/rag-sdk` → **54**
- `pnpm -r typecheck` → core + api + sdk **Done**, 0 errors
- `pnpm -r lint` → all packages exit 0 (3 pre-existing import/order warnings in untouched `pipeline/*` + `vector-retriever.ts`)
- Integration (real pgvector): all M4 tests green — `$ne`/`$not`/operator-object `$not` absent-key match + `$eq` no-regression proven; only the pre-existing schema-introspection test fails (unrelated)
- `run_validation.py filter-parity` → exit 0 (5 pass / 0 fail / 2 skip); `code_quality` **PASS**; `dogfood_run` **PASS**
- Zero new runtime dependencies; default filter behavior for existing callers preserved except the deliberate `$ne` NULL-safe semantic fix + empty-`$or` fix (both in CHANGELOG)

**Verdict:** READY_TO_MERGE — 0 BLOCKER; the 2 HIGH (contract-transparency) + convergent MEDIUMs + LOWs all absorbed; NULL-safe negation (incl. single-field operator-object `$not`) proven Mongo-correct against real pgvector; HTTP operator surface == lib surface by construction (single shared schema gate, no drift); `$not` group-level design + error-contract change documented in CHANGELOG + OpenAPI; zero new runtime deps. Filter parity is fully wired and the precision floor of RAG retrieval is raised.
