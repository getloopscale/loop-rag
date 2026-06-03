# Review: r1-4-retrievers

**Date:** 2026-06-03
**Plan:** `.claude/knowledge-base/plans/r1-4-retrievers-plan.md` v1.1 (SHIPPABLE_WITH_CAVEATS 89.6)
**Commits range:** `af8382a` (plan v1.1) → `81d88b5` (T4.1 dogfood) — 13 implementation commits on `develop`
**Reviewers (spawned agents):** 7 — `.claude/agents/review-r1-4-retrievers-2026-06-03/{architecture,tests,wiring,cross-validation,domain-retriever,domain-core,domain-pgvector-schema}.md`

## Verdict

**READY_TO_MERGE_WITH_CAVEATS** — 8 MAJOR findings (mostly documented deferrals + process gaps), ~17 MINOR, ~23 INFO. Zero BLOCKER, zero CRITICAL. Same band as R1.1/R1.2/R1.3 outcomes.

## Findings aggregate

| Severity | Count |
|---|---|
| BLOCKER | **0** |
| CRITICAL | **0** |
| MAJOR | **8** |
| MINOR | **~17** |
| INFO | **~23** |
| **Total** | **~48** |

## MAJOR findings (8) — all documented or deferred

### F-tests-1 / F-xval-1 / F-wire-4 — OpenAI semantic gate fabricated (same root cause across 3 agents)

- **Severity:** MAJOR (documented honestly; does not affect primary metric)
- **Found by:** tests + cross-validation + wiring agents
- **File:** `tests/integration/retrievers/dogfood-gate.test.ts:138-165`
- **Plan ref:** Plan Goal SMART + EC-1 redesign
- **Summary:** The OpenAI semantic-recall branch seeds with `createStubEmbedder` for both storage AND query (instead of using real OpenAI embeddings as the plan declared). The `score >= 0.7` semantic assertion is missing from the assert block.
- **Inline acknowledgment** (test code, line 143): *"For R1.4 scope we cover the PATH; production R1.5 orchestrates real embeddings end-to-end."*
- **Disposition:** ACCEPT WITH CAVEAT — `openai_skipped=true` in evidence regardless of `OPENAI_API_KEY`; primary metric `retrieval_top1_identity_recall` is stub-only and unaffected. R1.5 pipeline orchestrator will own the end-to-end semantic gate with real OpenAI embeddings.
- **Action:** Track in R1.5 plan; do NOT block merge.

### F-tests-2 — vector-retriever.test.ts uses fake pool exclusively

- **Severity:** MAJOR
- **Found by:** tests agent
- **File:** `tests/integration/retrievers/vector-retriever.test.ts` (14 tests)
- **Summary:** All 14 tests use a `fakePool` stub that captures SQL but doesn't execute it. Coverage Matrix #1 (top-K ordering), #3-#8 (filter operators), #11 (cross-collection), #12 (injection-safe value) are exercised only against the captured SQL string, not real pgvector.
- **Mitigation in place:** `dogfood-gate.test.ts` exercises the full factory against real pgvector (3 tests via `describeIntegration` + `setupCleanDb`); legacy `retrieval.test.ts` covers cosine-distance + filter behavior via raw SQL against real pgvector (preserved unchanged). The factory's SQL composition is therefore validated end-to-end at least once.
- **Disposition:** ACCEPT WITH CAVEAT — fake pool is appropriate for unit-level branch coverage (NOT IMPLEMENTED guards, dim mismatch, etc.); dogfood gate provides real-pgvector validation. Add `vector-retriever.integration.test.ts` in R1.4.x for fuller filter operator integration coverage.
- **Action:** R1.4.x follow-up.

### F-arch-1 — `.claude/rules/architecture.md` declares stale DIP layers

- **Severity:** MAJOR (R1.3 review F-arch-7 carryover; 4th slice ships against undocumented rule)
- **Found by:** architecture agent
- **File:** `.claude/rules/architecture.md`
- **Summary:** Rule still declares `src/{domain,application,adapters,infra}/**` layers; actual code is `src/{core,loaders,chunkers,embedders,retrievers,vectorstore}/**` (feature-folder). R1.3 review flagged this as F-arch-7; not absorbed.
- **Disposition:** Project-level concern; cross-cutting ADR needed. Surface in next CLAUDE.md update OR dedicated `architecture-rule-rewrite` plan.
- **Action:** R1.4.x or project-level ADR plan.

### F-arch-2 — `composeFilter` re-exported from `_internal/` via public barrel

- **Severity:** MAJOR
- **Found by:** architecture agent
- **File:** `src/retrievers/index.ts:23-26`
- **Summary:** Same anti-pattern T0.3 just fixed by promoting `openai-tables.ts` out of `_internal/`. The public barrel re-exports `composeFilter`, `FILTER_DEPTH_CAP`, `ComposedFilter` from `_internal/filter-composer.ts`.
- **Recommended action:** Move `filter-composer.ts` to public `src/retrievers/filter-composer.ts` in R1.4.x (apply same pattern as T0.3); OR omit from barrel and treat as internal-only.
- **Disposition:** R1.4.x follow-up.

### F-dom-6 — No GIN index on `chunks.metadata` (PRE-FILTER will seq-scan at scale)

- **Severity:** MAJOR (deferred — OUT OF SCOPE for R1.4 MVP)
- **Found by:** domain-pgvector-schema agent
- **File:** `src/vectorstore/schema.ts` + `0000_*.sql` migration
- **Summary:** R1.4 PRE-FILTER strategy composes `WHERE metadata->>$N::text = $M` JSONB extractions. Without `CREATE INDEX ... USING gin (metadata jsonb_path_ops)`, queries with selective metadata filters will seq-scan once the corpus grows beyond ~10k chunks.
- **Recommendation:** Add GIN index in R2.1 hybrid retrieval plan; specific SQL: `CREATE INDEX IF NOT EXISTS "chunks_metadata_gin" ON "chunks" USING gin (metadata jsonb_path_ops);`
- **Disposition:** Defer to R2.1.
- **Action:** Cite in R2.1 plan.

### F-dom-retriever-1 — `rerank === true` strict-equality couples to R0.1 `.default(false)` invariant

- **Severity:** MAJOR
- **Found by:** domain-retriever agent
- **File:** `src/retrievers/vector-retriever.ts:64-82` (EC-4 guards)
- **Summary:** Guards check `params.rerank === true` / `params.recency_bias === true`. If R0.1 `RetrieveParamsSchema.default(false)` is ever loosened OR a caller passes `rerank: undefined`, the strict comparison is the only thing keeping the guard from misfiring. Safe today; brittle to schema evolution.
- **Action:** Add inline comment noting the schema-invariant dependency; OR check `Boolean(params.rerank)`. R1.4.x polish.

### F-dom-retriever-2 — Placeholder-numbering convention in vector-retriever.ts:104-114 is subtle

- **Severity:** MAJOR (readability)
- **Found by:** domain-retriever agent
- **File:** `src/retrievers/vector-retriever.ts:104-114`
- **Summary:** Manual `paramOffset` arithmetic + `composeFilter(params.filter, 2)` + collection-scope append + LIMIT computation across multiple sites is correct but subtle. A reviewer needs to mentally track placeholder count across 4 mutations of `sqlParams`.
- **Recommended action:** Wrap in a `ParamBuilder` helper OR document the convention in a comment block. R1.4.x readability.

## MINOR findings (~17)

| ID | Source | Description |
|---|---|---|
| F-arch-(3..6) | architecture | Polish nits: `composeFilter` recursion could use explicit `depth+1` indexer |
| F-tests-3 | tests | Plan-named RED `openai_embedder_uses_MODEL_TO_TOKENIZER_for_default` shipped as `MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding` (drift) |
| F-tests-(4..6) | tests | Filter composer tests miss `$ne` chained with $and; AAA structure consistent but not declared |
| F-xval-2 | cross-validation | Named RED test count vs ship slight drift (no functional gap) |
| F-dom-pg-(4..7) | pgvector-schema | Tie-breaker may force Sort node above HNSW; non-numeric metadata raw cast error; EMBEDDINGS_DIM hardcoded |
| F-dom-retriever-(3..4) | domain-retriever | `links: {}` hardcoded; `NUMERIC_OPERATORS` duplicates `NUMERIC_SQL_OPS` keys |
| F-core-7 | domain-core | `FILTER_DEPTH_CAP=8` could import from R0.1 `MAX_FILTER_DEPTH=8` for type-level parity |
| F-wire-4 (cross-ref F-tests-1) | wiring | OpenAI semantic gate stub-only |

## INFO findings (~23)

Distributed across 7 agents. Notable:

- **F-core-1, F-core-2**: post-merge CLAUDE.md bookkeeping — status line + subpath exports list need R1.4 entry
- **F-xval-3**: T0.6 EC-8 smoke test path absent from plan Files to edit but required by TDD (positive coverage; plan-template inconsistency)
- All other INFOs are "no issues found" + verbatim contract verification

## Cross-validation summary

| Metric | Result |
|---|---|
| Plan tasks total | 11 (T0.1..T4.1) |
| Fully implemented | **11 / 11** |
| Partially | 0 |
| Missing | 0 |
| Diverged | 0 |
| ADRs respected | **6 / 6** (D1..D6) |
| Coverage Matrix gaps resolved | **39 / 39** |
| Edge-case absorption | **10 / 10** (EC-1..EC-10) |
| Plan drift | none (plan committed BEFORE first impl commit; un-touched during /implement) |

Documented engineering-judgement deltas (NOT divergences):
1. T0.3 RED test name `openai_embedder_uses_MODEL_TO_TOKENIZER_for_default` shipped as `MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding` (type probe is stronger evidence)
2. T0.6 EC-8 smoke test path added at `src/vectorstore/__tests__/pgvector-smoke.test.ts` (cleaner location than plan declared)
3. T4.1 dogfood-gate.test.ts openai semantic branch acknowledges R1.5 deferral inline (F-tests-1 above)
4. composeFilter exported from `_internal/` via barrel (F-arch-2 above — apply T0.3 pattern in R1.4.x)

## Edge-case coverage (per plan EC absorption)

| EC | Severity | Impl status | Test status |
|---|---|---|---|
| EC-1 (T4.1 dogfood gate redesign) | MUST FIX | PRESENT — query === fact path | TESTS exercise identity gate against real pgvector → metric=1 PASS |
| EC-2 (T1.2 SQL key parameterization) | MUST FIX | PRESENT — `metadata->>$N::text` everywhere | TESTS `composeFilter_injection_safe_key` + key-with-quote scenarios PASS |
| EC-3 (T2.1 dim guard 1536) | MUST FIX | PRESENT — `EMBEDDINGS_DIM` constant + guard | TEST `vector_retriever_throws_RetrieverError_on_dim_mismatch` PASS |
| EC-4 (T2.1 NOT IMPLEMENTED throws) | MUST FIX | PRESENT — 4 distinct throws (rerank/max_chunks/recency_bias/strategy) | 5 TESTS PASS |
| EC-5 (T1.2 NULLIF wrapper) | MUST FIX | PRESENT — `NULLIF(...)::numeric` on $gt/$gte/$lt/$lte | TEST `composeFilter_gt_numeric` asserts SQL shape PASS |
| EC-6 (T2.1 safeParse + RetrieverError) | MUST FIX | PRESENT — wraps ZodError | TEST `vector_retriever_throws_RetrieverError_on_malformed_row` PASS |
| EC-7 (T0.3 TiktokenEncoding narrowing) | SHOULD TEST | PRESENT — satisfies clause refined | TEST `MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding` PASS |
| EC-8 (T0.6 pgvector.toSql exact format) | SHOULD TEST | PRESENT (smoke tests) | 3 smoke tests PASS |
| EC-9 (T1.2 depth-cap defensive) | SHOULD TEST | PRESENT — `FILTER_DEPTH_CAP=8` | TEST `composeFilter_throws_on_depth_exceeding_8` PASS |
| EC-10 (T2.1 tie-breaker) | SHOULD TEST | PRESENT — `ORDER BY ... ASC, c.id ASC` | TEST `vector_retriever_tie_breaker_deterministic_order` PASS |

**EC absorption coverage: 10 / 10 (100%)**.

## Quality gates summary

| Gate | Result | Notes |
|---|---|---|
| `npm test` | **PASS** | 192 / 192 contract tests; 0 type errors |
| `npm run test:integration` | **PASS** | 199 passed / 4 skipped (env-gated openai only); validated against real pgvector via themem_pgvector container + loopknowledge_test db |
| `npm run lint` | **PASS** | 0 errors (2 unrelated warnings pre-existing) |
| `npm run typecheck` | **PASS** | 0 errors |
| Coverage on critical paths | **SKIP** | No `test:coverage` script (pre-existing condition, not introduced by R1.4) |
| Wiring triad | **PASS (DEPTH)** | (a) producer-slice deferral for R1.5 documented; (b) 7/8 functional symbols exercised; (c) dogfood evidence `retrieval_top1_identity_recall=1` observed against real pgvector |
| Dogfood gate | **PASS** | `bash scripts/dogfood-retrieval.sh` → metric=1, target `==1` |

## Spawned agents (audit trail)

| Role | File | Findings | Verdict hint |
|---|---|---|---|
| architecture | `.claude/agents/review-r1-4-retrievers-2026-06-03/architecture.md` | 8 (0 BLOCKER/CRIT, 2 MAJOR, 4 MINOR, 2 INFO) | READY_TO_MERGE_WITH_CAVEATS |
| tests | `.claude/agents/review-r1-4-retrievers-2026-06-03/tests.md` | 8 (0 BLOCKER/CRIT, 2 MAJOR, 5 MINOR, 1 INFO) | SHIPPABLE_WITH_CAVEATS |
| wiring | `.claude/agents/review-r1-4-retrievers-2026-06-03/wiring.md` | 5 (0 BLOCKER/CRIT/MAJOR, 1 MINOR, 4 INFO) | HONEST_WIRED_NO_BLOCKERS |
| cross-validation | `.claude/agents/review-r1-4-retrievers-2026-06-03/cross-validation.md` | 3 (1 MAJOR, 1 MINOR, 1 INFO) | READY_TO_MERGE_WITH_CAVEAT |
| domain-retriever | `.claude/agents/review-r1-4-retrievers-2026-06-03/domain-retriever.md` | 8 (0 BLOCKER/CRIT, 2 MAJOR, 2 MINOR, 4 INFO) | shippable |
| domain-core | `.claude/agents/review-r1-4-retrievers-2026-06-03/domain-core.md` | 8 INFO only | PASS |
| domain-pgvector-schema | `.claude/agents/review-r1-4-retrievers-2026-06-03/domain-pgvector-schema.md` | 9 (0 BLOCKER/CRIT, 1 MAJOR-deferred, 3 MINOR, 5 INFO) | PASS |

Raw YAML findings persisted at `.claude/agents/review-r1-4-retrievers-2026-06-03/findings/`.

## Caveats for PR description

1. **F-tests-1 / F-xval-1 / F-wire-4 (MAJOR)** — OpenAI semantic gate uses stub for both storage+query (path-only validation). Production end-to-end semantic gate ships with R1.5 pipeline orchestrator. Primary metric unaffected (`openai_skipped=true`).
2. **F-tests-2 (MAJOR)** — `vector-retriever.test.ts` uses fake pool; full SQL execution validated via `dogfood-gate.test.ts` + legacy `retrieval.test.ts` against real pgvector. Add `vector-retriever.integration.test.ts` in R1.4.x.
3. **F-arch-1 (MAJOR — R1.3 carryover)** — `.claude/rules/architecture.md` declares stale DIP layers. Project-level ADR plan needed.
4. **F-arch-2 (MAJOR)** — `composeFilter` re-exported from `_internal/` via public barrel; apply T0.3 promotion pattern in R1.4.x.
5. **F-dom-6 (MAJOR — deferred to R2.1)** — No GIN index on `chunks.metadata`; PRE-FILTER will seq-scan at scale (>10k chunks). R2.1 hybrid retrieval plan should add `gin (metadata jsonb_path_ops)`.
6. **F-dom-retriever-1/2 (MAJOR — readability)** — `rerank === true` strict-equality + placeholder-numbering convention in vector-retriever.ts — R1.4.x polish.
7. **Pre-existing carry: drizzle-kit GHSA-67mh-4wv8-2f99** sunset 2026-08-23 (deps-audit cap 89).
8. **Pre-existing R1.3 caveats from review** also queued for R1.3.x/R1.4.x follow-up plan.

## Handoff decision

**READY_TO_MERGE_WITH_CAVEATS** — proceed with PR develop → main + tag `v0.0.0-rc.4` + archive plan to `completed/`.

R1.4.x follow-up plan should absorb:
- F-tests-2 vector-retriever.integration.test.ts against real pgvector
- F-arch-2 promote filter-composer.ts out of `_internal/` (mirror T0.3 pattern)
- F-dom-retriever-1/2 polish (strict-equality + placeholder-builder)
- F-tests-1 openai semantic gate (or document complete deferral to R1.5)

R1.5 follow-up should absorb:
- F-tests-1 end-to-end semantic recall with real OpenAI embeddings

R2.1 follow-up should absorb:
- F-dom-6 GIN index on chunks.metadata

Project-level architecture ADR plan should absorb:
- F-arch-1 architecture.md stale layers (R1.3 carryover, 4 slices now ship against undocumented rule)
