# Plan: R1.4.x Retrievers hardening — absorb R1.4 review caveats

> **Version 1.0** — Absorve 4 MAJOR caveats do `/review r1-4-retrievers` (F-tests-2 integration tests against real pgvector; F-arch-2 promote `filter-composer.ts` out of `_internal/`; F-dom-retriever-1 strict-equality invariant; F-dom-retriever-2 `ParamBuilder` extraction) + R1.3 review deferreds (F-arch-1 default tokenizer DI; F-tests-2/F-tests-3 oversized.txt fixture + fail-loud contract). Polish-only slice — sem nova surface pública nem novo subpath. Slice gate: contract suite stays green com cobertura ampliada para vector-retriever integration path.

## Goal

> "Harden R1.4 retrievers + R1.3 embedders by absorbing 4 R1.4 review MAJOR caveats + 4 R1.3 deferred caveats inline, measured by `retrievers_hardening_gates_passed == 8` — 4 R1.4.x absorptions (integration coverage + promote composer + invariant guard + ParamBuilder) + 4 R1.3 deferred absorptions, each producing at least one new test OR test refactor that proves the fix."

## Dogfood Evolution

- **metric_name**: `retrievers_hardening_gates_passed`
- **target_value**: `== 8` (1 per absorption: F-tests-2 integration tests against real pgvector; F-arch-2 composer promoted; F-dom-retriever-1 invariant test; F-dom-retriever-2 ParamBuilder unit tests; F-arch-1 default tokenizer DI test; F-tests-2/F-tests-3 fixture meta-test + fail-loud contract test; F-tests-1 R1.3 env restore audit)
- **validation_command**: `bash scripts/dogfood-retrievers-hardening.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json`
- **severity**: blocking

## Context

R1.4 (Vector retrieval) merged 2026-06-03 (PR #4, tag `v0.0.0-rc.4`). `/review` returned READY_TO_MERGE_WITH_CAVEATS with 8 MAJOR findings:
- **F-tests-1 / F-xval-1 / F-wire-4** (same root cause) — DEFERRED to R1.5 (real OpenAI semantic gate)
- **F-tests-2** — vector-retriever.test.ts uses fake pool exclusively; add integration variant ← THIS PLAN
- **F-arch-1** — architecture.md stale layers; project-level ADR concern (NOT this plan)
- **F-arch-2** — composeFilter from `_internal/` via barrel ← THIS PLAN
- **F-dom-6** — GIN index on chunks.metadata DEFERRED to R2.1 (NOT this plan)
- **F-dom-retriever-1** — `rerank === true` strict-equality brittle ← THIS PLAN
- **F-dom-retriever-2** — placeholder convention subtle ← THIS PLAN

R1.3 (Embedders) review deferred items still pending:
- F-arch-1 default tokenizer DI (DEFERRED to R1.5; bring forward — small change)
- F-tests-2 oversized.txt fixture (R1.4.x scope)
- F-tests-3 fail-loud tokenizer contract (R1.4.x scope)
- F-arch-7 architecture.md TODOs (project-level — NOT this plan)

## Integration Tests

### Existing contracts consumed
| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/retrievers` | Refactor barrel re-exports (filter-composer promotion); types unchanged | R1.4 ADR D1 |
| `@usetheo/rag/embedders` | F-arch-1 default tokenizer DI tweak | R1.3 ADR D1 |
| `@usetheo/rag/contract/retrieval` | RetrieveParams (invariant test for rerank/recency_bias) | R0.1 D4 |

### Existing integration tests this plan TOUCHES
| Test file | What changes | Why |
|---|---|---|
| `tests/integration/retrievers/vector-retriever.test.ts` | Tighten fake-pool branch coverage; ADD invariant assertion for `rerank=undefined` vs `rerank=true` (F-dom-retriever-1) | Cross-ref F-dom-retriever-1 |
| `tests/integration/retrievers/_internal/filter-composer.test.ts` | Move to `tests/integration/retrievers/filter-composer.test.ts` (path follows file move) | F-arch-2 |
| `tests/integration/embedders/openai-embedder.test.ts` | Add fail-loud tokenizer contract test (R1.3 F-tests-3 absorption) | R1.3 carryover |

### NEW integration tests this plan ADDS
| Test file | Scenarios | Fixtures | Env vars |
|---|---|---|---|
| `tests/integration/retrievers/vector-retriever.integration.test.ts` | Full factory exercised against real pgvector: top-K ordering; PRE-FILTER $eq/$in/$gt/$and/$or/cross-collection/injection-safe via createVectorRetriever NOT raw SQL | `seed-corpus.json` (reused) | `THEORAG_PG_URI` (gated via describeIntegration) |
| `src/retrievers/__tests__/param-builder.test.ts` | ParamBuilder helper unit tests: increment + bind + getCurrent + reset | (none) | (none) |
| `tests/integration/embedders/fixtures.test.ts` (extend) | `oversized.txt` fixture meta-test + load assertion (R1.3 F-tests-3) | NEW `tests/integration/embedders/fixtures/oversized.txt` | (none) |

### NEW public contracts EXTENDED
| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/retrievers` | `src/retrievers/index.ts` (re-export path change only) | F-arch-2 — composer moves out of `_internal/`; barrel re-export path updated; SAME public surface |

### Integration scenarios coverage matrix
| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | createVectorRetriever top-K against real pgvector | vector-retriever.integration.test.ts | top-1 chunk_id match + score order |
| 2 | PRE-FILTER $eq narrows results in real pgvector | vector-retriever.integration.test.ts | filter matches |
| 3 | PRE-FILTER $in array operator real pgvector | vector-retriever.integration.test.ts | matches expected subset |
| 4 | PRE-FILTER $gt numeric NULLIF unaffected by string data | vector-retriever.integration.test.ts | mixed-type metadata + $gt returns numeric matches only |
| 5 | $and / $or nested composition real pgvector | vector-retriever.integration.test.ts | composes correctly |
| 6 | Cross-collection isolation real pgvector | vector-retriever.integration.test.ts | only target collection chunks |
| 7 | Injection-safety: filter value with quote real pgvector | vector-retriever.integration.test.ts | no SQL error; 0 rows |
| 8 | rerank=undefined respects schema default false (invariant) | vector-retriever.test.ts | succeeds (does not throw) |
| 9 | rerank=true throws RetrieverError (existing) | vector-retriever.test.ts | throws |
| 10 | ParamBuilder helper API | param-builder.test.ts | next() returns N + binds; reset clears |
| 11 | filter-composer.ts at public path | filter-composer.test.ts | imports from new path |
| 12 | openai-embedder fail-loud on tokenizer error (real path) | openai-embedder.test.ts | propagates RetrieverError typed |
| 13 | oversized.txt fixture meta-test | fixtures.test.ts (extended) | file exists + readable + > 8191 tokens |
| 14 | default tokenizer DI lifecycle (R1.3 F-arch-1) | openai-embedder.test.ts | tokenizer.dispose called by embedder.dispose |

## ADRs

### D1 — Bring forward only the polishable subset of deferred R1.3 review caveats; defer architecture-rule rewrite to project-level ADR

**Decision:** R1.4.x absorbs F-arch-1 (default tokenizer DI) + F-tests-2 (oversized.txt fixture) + F-tests-3 (fail-loud contract) from R1.3 review. F-arch-7 (architecture.md TODO layers) + R1.4 F-arch-1 (same surface) stay deferred to a dedicated project-level ADR plan.

**Rationale:** R1.4.x is a code-polish slice; architecture-rule rewrite touches every cycle's expectations and deserves its own discussion + sign-off. Bundling would dilute scope.

**Alternatives considered:** (a) absorb everything — rejected, scope blow-up; (b) defer everything to R1.5+ — rejected, F-arch-2 + ParamBuilder are R1.4 hygiene already past-due.

### D2 — `filter-composer.ts` promoted via same pattern as T0.3 `openai-tables.ts`

**Decision:** Move `src/retrievers/_internal/filter-composer.ts` → `src/retrievers/filter-composer.ts`. Mirror tests path. Update barrel re-export to point at new location. Same public symbols (`composeFilter`, `ComposedFilter`, `FILTER_DEPTH_CAP`). No new types.

**Rationale:** R1.4 T0.3 already established the pattern; consistency.

**Alternatives:** keep at `_internal/` and omit from barrel — rejected; R1.5 pipeline orchestrator + R2.1 hybrid will both want the composer; making it advanced-public is correct.

### D3 — ParamBuilder helper at `src/retrievers/_internal/param-builder.ts`

**Decision:** Extract placeholder-numbering convention from `vector-retriever.ts:104-114` into a small `ParamBuilder` class: `bind(value): {placeholder: '$N', index: N}`, `getParams(): unknown[]`, `getCount(): number`. Vector-retriever consumes it; filter-composer ALSO consumes it (currently does manual `paramOffset` arithmetic).

**Rationale:** Reviewer mental load tracking placeholder counts across 4 mutations of `sqlParams` was flagged MAJOR. Helper centralizes the convention.

**Alternatives:** inline comments — rejected, doesn't reduce cognitive load; refactor each consumer separately — rejected, duplication.

### D4 — Invariant guard for rerank/recency_bias uses `Boolean(...)`, NOT strict-equality

**Decision:** Replace `params.rerank === true` with `if (params.rerank) throw ...`. Same for `recency_bias`. `max_chunks_per_document !== undefined` stays as-is (different invariant: presence vs truthiness).

**Rationale:** R0.1 schema `.default(false)` makes `params.rerank` exactly `true` OR `false` after Zod parse. But a caller bypassing Zod with raw object + `rerank: 1` (truthy number) would currently slip through the strict-equality guard. `Boolean(...)` honors caller intent regardless of bypass.

**Alternatives:** add comment about schema invariant — rejected, doesn't fix the gap.

## Dependency Graph

T0 (R1.3 caveat absorption — independent) ⇒ T1 (filter-composer promotion) ⇒ T2 (ParamBuilder + invariant guard) ⇒ T3 (integration tests) ⇒ T4 (dogfood gate).

## Dependencies

### Existing
- All R0.x + R1.1 + R1.2 + R1.3 + R1.4 subpaths consumed as-is.

### New
(none)

### Removed
(none)

---

## Phase 0: R1.3 deferred caveat absorption (T0.*)

### T0.1 — R1.3 F-arch-1: default tokenizer DI lifecycle

#### Objective

`createOpenAIEmbedder` currently constructs default `tokenizer` via `createTiktokenTokenizer(...)` but does NOT call `tokenizer.dispose()` in its own `dispose()`. Add lifecycle assertion test + verify dispose chains.

#### Files to edit

```
src/embedders/openai-embedder.ts — Verify dispose chains tokenizer.dispose
tests/integration/embedders/openai-embedder.test.ts — Add lifecycle test
```

#### TDD

```
RED:    openai_embedder_default_tokenizer_dispose_chains() — assert tokenizer.dispose called by embedder.dispose
GREEN:  Verify or add chaining
VERIFY: npm test -- src/embedders/__tests__
```

#### Acceptance Criteria
- [ ] Default tokenizer dispose called from embedder dispose
- [ ] Test passes
- [ ] Lint+typecheck clean

#### DoD
- [ ] Tests green

### T0.2 — R1.3 F-tests-3: fail-loud tokenizer contract

#### Objective

Existing fail-loud test relies on EmbedderError mock; real tiktoken throws generic `Error`. Tighten test to assert wrapping (or DOCUMENT acceptance via comment).

#### Files to edit
```
tests/integration/embedders/openai-embedder.test.ts — Tighten EC-6 fail-loud test
```

#### TDD
```
RED:    openai_embedder_wraps_raw_tokenizer_error_in_EmbedderError() — mock tokenizer throws plain Error; assert propagated EmbedderError with cause
GREEN:  Add try/catch wrap in openai-embedder.ts truncateToLimit if missing OR document contract
VERIFY: npm run test:integration -- openai-embedder
```

#### Acceptance Criteria
- [ ] Behavior matches documented contract
- [ ] Test asserts wrapping

#### DoD
- [ ] Tests green

### T0.3 — R1.3 F-tests-2: oversized.txt fixture

#### Objective

Plan T3.2 declared `tests/integration/embedders/fixtures/oversized.txt` but synthetic fake was used. Create real fixture file (>8191 tokens of any plausible text).

#### Files to edit
```
tests/integration/embedders/fixtures/oversized.txt — NEW
tests/integration/embedders/fixtures.test.ts — extend meta-test
```

#### TDD
```
RED:    oversized_txt_exists_and_exceeds_8191_tokens() — read file + tokenize + assert > 8191
GREEN:  Create fixture (e.g., Lorem Ipsum repeated)
VERIFY: npm run test:integration -- fixtures
```

#### Acceptance Criteria
- [ ] File exists at declared path
- [ ] Token count > 8191 verified

#### DoD
- [ ] Test green

---

## Phase 1: filter-composer promotion (T1.*)

### T1.1 — Promote `filter-composer.ts` out of `_internal/` (F-arch-2)

#### Objective
Mirror T0.3 pattern: move file + update imports + update barrel.

#### Files to edit
```
src/retrievers/filter-composer.ts — NEW (mv from _internal/)
src/retrievers/_internal/filter-composer.ts — REMOVE
tests/integration/retrievers/filter-composer.test.ts — NEW (mv from _internal/)
tests/integration/retrievers/_internal/filter-composer.test.ts — REMOVE
src/retrievers/index.ts — Update barrel re-export
src/retrievers/vector-retriever.ts — Update import
```

#### TDD
```
RED:    Existing 19 composer tests pass from new location
GREEN:  Move + update imports
VERIFY: npm run lint && npm run typecheck && npm test && npm run test:integration
```

#### Acceptance Criteria
- [ ] grep `_internal/filter-composer` returns 0
- [ ] Subpath `@usetheo/rag/retrievers` still resolves composeFilter
- [ ] 19 composer tests green

#### DoD
- [ ] Tests green; subpath verified

---

## Phase 2: ParamBuilder + invariant guards (T2.*)

### T2.1 — `ParamBuilder` helper + consume in vector-retriever + filter-composer

#### Objective
Per ADR D3. Extract placeholder-numbering convention.

#### Files to edit
```
src/retrievers/_internal/param-builder.ts — NEW
src/retrievers/__tests__/param-builder.test.ts — NEW
src/retrievers/vector-retriever.ts — Consume ParamBuilder
src/retrievers/filter-composer.ts — Consume ParamBuilder (signature stays composeFilter(filter, builder))
```

#### Deep Dive
```ts
export class ParamBuilder {
  private params: unknown[] = [];
  bind(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
  getParams(): unknown[] { return [...this.params]; }
  getCount(): number { return this.params.length; }
}
```

#### TDD
```
RED:    ParamBuilder_bind_returns_dollar_placeholder
RED:    ParamBuilder_increment_per_bind
RED:    ParamBuilder_getParams_returns_ordered_array
RED:    vector_retriever_consumes_ParamBuilder (regression — composed SQL unchanged)
GREEN:  Implement + thread through both consumers
VERIFY: Full test suite
```

#### Acceptance Criteria
- [ ] 4 unit tests pass
- [ ] Existing 14 vector-retriever tests pass unchanged
- [ ] Existing 19 composer tests pass unchanged

#### DoD
- [ ] All tests green; placeholder convention centralized

### T2.2 — Boolean(...) invariant guards (F-dom-retriever-1)

#### Objective
Per ADR D4. Replace strict-equality with truthy guard for `rerank` + `recency_bias`.

#### Files to edit
```
src/retrievers/vector-retriever.ts — Replace strict-equality guards
tests/integration/retrievers/vector-retriever.test.ts — Add invariant test
```

#### TDD
```
RED:    vector_retriever_rerank_truthy_but_not_true_still_throws — rerank=1 (truthy non-bool) → RetrieverError
RED:    vector_retriever_rerank_undefined_does_not_throw — explicit undefined (post-Zod default) → success
GREEN:  Use Boolean(params.rerank) instead of === true
VERIFY: All 14 vector-retriever tests stay green; 2 new pass
```

#### Acceptance Criteria
- [ ] Boolean guard in place
- [ ] 2 new invariant tests pass

#### DoD
- [ ] Tests green

---

## Phase 3: Integration tests against real pgvector (T3.*)

### T3.1 — `vector-retriever.integration.test.ts` (F-tests-2)

#### Objective
Per ADR (cross-ref F-tests-2). Add full-factory tests against real pgvector via setupCleanDb.

#### Files to edit
```
tests/integration/retrievers/vector-retriever.integration.test.ts — NEW (7 scenarios via describeIntegration + setupCleanDb)
```

#### TDD
```
RED:    integration_top_k_ordering — seed 5 chunks; assert top_k=3 returns 3 by score
RED:    integration_filter_eq_real_pgvector
RED:    integration_filter_in_real_pgvector
RED:    integration_filter_gt_nullif_handles_string_metadata
RED:    integration_filter_and_or_real_pgvector
RED:    integration_cross_collection_isolation_real_pgvector
RED:    integration_injection_safe_filter_value_real_pgvector
GREEN:  Existing vector-retriever impl satisfies; only test plumbing needed
VERIFY: bash scripts/dogfood-retrievers-hardening.sh — gate passes
```

#### Acceptance Criteria
- [ ] 7 integration tests pass against real pgvector
- [ ] env-gated via describeIntegration
- [ ] No regression in fake-pool unit tests

#### DoD
- [ ] Real pgvector validation green

---

## Phase 4: Dogfood gate (T4.1)

### T4.1 — Dogfood script + aggregate metric

#### Files to edit
```
scripts/dogfood-retrievers-hardening.sh — NEW (mirror R1.3/R1.4 pattern)
```

#### TDD
Aggregate: 8 named scenarios from T0.1-T0.3 + T1.1 + T2.1 + T2.2 + T3.1; each must pass for metric=8.

#### Acceptance Criteria
- [ ] Script writes evidence with `retrievers_hardening_gates_passed == 8`

#### DoD
- [ ] Gate green; evidence committed

---

## Coverage Matrix

| # | Gap | Task | Resolution |
|---|---|---|---|
| 1 | F-tests-2 vector-retriever integration | T3.1 | 7 integration tests against real pgvector |
| 2 | F-arch-2 promote filter-composer | T1.1 | mv + barrel update |
| 3 | F-dom-retriever-1 invariant guard | T2.2 | Boolean(...) + 2 new tests |
| 4 | F-dom-retriever-2 ParamBuilder | T2.1 | Helper extracted + consumed |
| 5 | R1.3 F-arch-1 tokenizer DI lifecycle | T0.1 | dispose chain test |
| 6 | R1.3 F-tests-2 oversized.txt fixture | T0.3 | Real fixture + meta-test |
| 7 | R1.3 F-tests-3 fail-loud contract | T0.2 | Tightened test |
| 8 | F-arch-1 architecture.md (project-level) | DEFERRED — own ADR plan | Out of scope per D1 |
| 9 | F-tests-1 OpenAI semantic gate | DEFERRED to R1.5 | Out of scope |
| 10 | F-dom-6 GIN index metadata | DEFERRED to R2.1 | Out of scope |
| 11 | Dogfood evidence at declared path | T4.1 | Script writes evidence |

**Coverage: 11/11 (100%)**

## Global Definition of Done
- [ ] All phases complete
- [ ] `npm test` + `npm run test:integration` green
- [ ] `npm run lint` 0 errors + `npm run typecheck` 0 errors
- [ ] File-size budgets respected (all under 500 LoC)
- [ ] CHANGELOG.md updated under [Unreleased] (R1.4.x absorption summary)
- [ ] `bash scripts/dogfood-retrievers-hardening.sh` → metric = 8
- [ ] Plan archived to `completed/` after merge

## Final Phase: Integration Validation

1. `npm test` green
2. `npm run test:integration` green against real pgvector container
3. `npm run lint` + `npm run typecheck` clean
4. `bash scripts/dogfood-retrievers-hardening.sh` → metric = 8
5. Manual smoke: subpath imports unchanged
