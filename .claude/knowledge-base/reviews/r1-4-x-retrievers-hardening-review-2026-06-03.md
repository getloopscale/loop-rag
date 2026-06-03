# Review: r1-4-x-retrievers-hardening

**Date:** 2026-06-03
**Plan:** [`.claude/knowledge-base/plans/r1-4-x-retrievers-hardening-plan.md`](../plans/r1-4-x-retrievers-hardening-plan.md) v1.1
**Branch:** `develop` @ commit `3596ac5` (4 commits ahead of `main`: `37b997e`, `4b9d009`, `05ecfb6`, `3596ac5`)
**Reviewers (spawned agents):** 7 (4 baseline: architecture / tests / wiring / cross-validation; 3 domain: retriever / chunker / embedder)
**Findings:** 38 total — BLOCKER: 0, CRITICAL: 1, MAJOR: 10, MINOR: 13, INFO: 14
**Verdict:** **READY_TO_MERGE_WITH_CAVEATS** (1 CRITICAL is documentation-only; can be fixed inline before merge OR explicitly dismissed via ADR + R1.5 follow-up)

---

## Verdict rationale

Per `cycle-review.md § Hard gates`, any CRITICAL finding HALTS merge unless explicitly dismissed with ADR-style rationale. R1.4.x has exactly **one CRITICAL**: the `Embedder.dispose?()` JSDoc at `src/embedders/types.ts:33` does not document the new ownership semantics introduced by T0.1 (`_ownsTokenizer` flag).

The functional behavior is correct and tested — the gap is purely contract-visibility for R1.5 multi-consumer adopters who read only the interface. Two paths forward:

1. **Fix before merge (recommended — 5-10 LoC):** Append ownership semantics paragraph to `Embedder.dispose?()` JSDoc + same on `OpenAIEmbedderOptions.tokenizer` JSDoc. Total diff: ~6 lines.
2. **Dismiss with ADR + defer to R1.5:** Acceptable because R1.5 is the FIRST plan that will exercise the multi-consumer pattern; the documentation gap surfaces in R1.5 design, not before.

This review does NOT pre-emptively choose — the human merger decides between (1) inline fix and (2) ADR dismissal.

All 10 MAJOR findings can be absorbed in an R1.4.x.1 follow-up slice OR rolled into R1.5 scope. None blocks merge.

---

## CRITICAL findings (1)

### F-1: `Embedder.dispose?()` JSDoc lacks ownership contract — R1.5 multi-consumer footgun

- **Severity:** CRITICAL (documentation only; functional behavior correct)
- **Found by:** domain-embedder (F-emb-1), domain-chunker (F-dom-chunker-1)
- **Files:** `src/embedders/types.ts:33`, `src/embedders/openai-embedder.ts:51-53`
- **Plan ref:** T0.1 ADR EC-1 — tokenizer ownership
- **Summary:** The plan T0.1 absorption introduced `_ownsTokenizer` flag distinguishing default-constructed (auto-dispose) vs injected (caller owns) tokenizers. The implementation honors this correctly. **But the only API surface R1.5 multi-consumer adopters will read** — `Embedder.dispose?()` in `types.ts` and `OpenAIEmbedderOptions.tokenizer` in `openai-embedder.ts` — does NOT document the new semantics. A caller writing `createOpenAIEmbedder({ tokenizer: createTiktokenTokenizer(...) })` will reasonably expect the embedder to own the tokenizer they just constructed for it; in reality, it does NOT, leading to silent WASM heap accumulation.
- **Evidence:** `types.ts:33` says only "Optional cleanup (tokenizer WASM heap, native handles). Idempotent." — NO mention of conditional dispose based on ownership.
- **Recommended action (path A — fix inline before merge):**
  - On `Embedder.dispose?()` JSDoc: add "Releases resources OWNED by the embedder. Resources INJECTED by the caller (e.g., `opts.tokenizer`) are NOT disposed — the caller owns their lifecycle."
  - On `OpenAIEmbedderOptions.tokenizer` JSDoc: add "When injected, the caller OWNS the tokenizer lifecycle — `embedder.dispose()` will NOT dispose it (required for the R1.5 multi-consumer pattern)."
- **Recommended action (path B — dismiss with ADR):** Document in this report's CAVEATS section + add an R1.5 prerequisite "document Embedder.dispose ownership contract before introducing multi-consumer pattern".

---

## MAJOR findings (10)

### F-2: T0.1 `default_tokenizer_dispose_chains` test is vacuous

- **Severity:** MAJOR
- **Found by:** tests (F-tests-1), domain-chunker (F-dom-chunker-2), domain-embedder (F-emb-3) — triple-flagged
- **File:** `tests/integration/embedders/openai-embedder.test.ts:424-443`
- **Plan ref:** T0.1 TDD RED criterion "spy on default tokenizer.dispose; assert called exactly once"
- **Summary:** Test asserts only `expect(() => e.dispose?.()).not.toThrow()` twice. Inline comment self-acknowledges the weakness ("brittle... instead we exercise the ownership branch by calling dispose twice"). The test would PASS even if `if (ownsTokenizer) tokenizer.dispose?.()` were deleted — body becomes no-op which also does not throw. The companion injected-tokenizer test (line 445-467) correctly uses `vi.fn()` spy; the asymmetry is the gap.
- **Recommended action:** Use `vi.spyOn(tiktoken-tokenizer module).createTiktokenTokenizer` to return a `Tokenizer` whose `dispose` is `vi.fn()`. Assert `defaultTokenizerSpy.dispose` called exactly once. Mirror the injected-tokenizer test rigor.

### F-3: ParamBuilder double-builder + replay violates ADR D3 spirit

- **Severity:** MAJOR
- **Found by:** architecture (F-arch-1), domain-retriever (F-dom-retriever-2)
- **Files:** `src/retrievers/vector-retriever.ts:108-117`, `src/retrievers/filter-composer.ts:58-69`
- **Plan ref:** ADR D3 — "centralize the convention"
- **Summary:** ADR D3 promised single source of truth for placeholder numbering. Implementation ships TWO builders:
  1. Outer builder in `vector-retriever.ts` binds `$1` (vec)
  2. `composeFilter(filter, builder.peekNext())` constructs INNER `ParamBuilder(paramOffset - 1)` (filter-composer.ts:66)
  3. Then outer replays: `for (const p of filterRes.params) builder.bind(p)`

  Two coupled invariants (seed offset + replay order) must stay aligned manually. If a future change to composer ever skips a `bind` for fragment-only operators, placeholders silently desync. The "no manual `paramOffset` arithmetic" claim is technically met by API but conceptually still present in `builder.peekNext()` + replay loop.
- **Recommended action:** Change `composeFilter(filter, builder)` to accept the SAME builder by reference. Eliminate inner builder + replay. This also removes `peekNext()` callsite and `ParamBuilder._offset` constructor parameter (F-arch-3 follows).

### F-4: `filter-composer` hardcodes `c.` alias — couples to JOIN topology

- **Severity:** MAJOR
- **Found by:** architecture (F-arch-2), domain-retriever (F-dom-retriever-10)
- **File:** `src/retrievers/filter-composer.ts:149, 179, 183, 202, 213` (7 occurrences)
- **Plan ref:** T3.1 (EC-6 absorption — unplanned scope)
- **Summary:** R1.4 v1.0 emitted unaliased `metadata->>$N::text = $M::text`. R1.4.x T3.1 changed every emit to `c.metadata->>` to fix the JOIN ambiguity surfaced by integration tests. **Now the public-surface `composeFilter` is coupled to `chunks AS c` aliasing.** R1.5 pipeline orchestrator + R2.1 hybrid (per ADR D1 of v1.1) cannot use a different alias without string-rewriting output. Fix is documented inline + in CHANGELOG `Changed` section but no ADR backfill in plan.
- **Recommended action:** Either (a) add JSDoc warning to `composeFilter` that emit fragments hardcode `c.` alias, OR (b) parameterize as `tableAlias = 'c'` default. (a) is acceptable given current consumer count = 1; (b) is forward-compatible.

### F-5: Three dead exports in `tests/_helpers/dogfood-evidence.ts`

- **Severity:** MAJOR
- **Found by:** wiring (F-wire-1)
- **File:** `tests/_helpers/dogfood-evidence.ts:63, 73, 78`
- **Plan ref:** T4.1 Deep Dive
- **Summary:** `computeAggregate`, `resetEvidence`, `readCurrentEvidence` have zero callers. The race-fix in `3596ac5` moved intersection logic to bash+jq, leaving these stranded. The helper's docstring (lines 5-7) still claims "the aggregator calls `computeAggregate(LOCKED_TITLES)`" — stale documentation will mislead the next contributor (e.g., R1.5 reuse).
- **Recommended action:** Delete the 3 dead exports; rewrite docstring lines 5-7 to reflect the bash-script-owns-intersection architecture (already documented in `zzz-hardening-aggregator.test.ts` top comment).

### F-6: Aggregator vitest test lost runtime aggregation coverage

- **Severity:** MAJOR
- **Found by:** tests (F-tests-2)
- **File:** `tests/integration/retrievers/zzz-hardening-aggregator.test.ts`
- **Plan ref:** T4.1 EC-2 — aggregator consolidates passed_titles
- **Summary:** Plan declared aggregator would "read passed_titles[] from evidence JSON, intersect with LOCKED 8 titles, assert count === 8". After race-fix `3596ac5`, file only asserts `expect(LOCKED_TITLES).toHaveLength(8)`. The bash script enforces the count at CI time, but a future regression to `computeAggregate()` in `dogfood-evidence.ts` would not be caught by any unit test (F-5 makes the function dead anyway; but if reinstated, no test).
- **Recommended action:** Combine with F-5 fix. After deleting `computeAggregate`, the gap closes automatically. OR if keeping the helper for R1.5 reuse, add unit tests at `tests/_helpers/__tests__/dogfood-evidence.test.ts`.

### F-7: EC-5 max_chunks_per_document — plan internal inconsistency; impl honored Deep Dive (no ADR backfill)

- **Severity:** MAJOR
- **Found by:** cross-validation (F-xval-1)
- **File:** `tests/integration/retrievers/vector-retriever.test.ts:172-177` (implementation choice documented inline)
- **Plan ref:** T2.2 — Deep Dive code (`!= null`) vs RED bullet text (null throws) were CONTRADICTORY
- **Summary:** Plan had self-contradictory T2.2 — Deep Dive code `if (params.max_chunks_per_document != null) throw` treats null as opt-out (NO throw), while the RED bullet `vector_retriever_max_chunks_per_document_null_throws` expected null TO throw. Impl chose Deep Dive principled path (null ≡ undefined ≡ opt-out). Documented in test comment + commit `4b9d009` body. **No ADR backfill in plan.**
- **Recommended action:** Add inline ADR note in plan T2.2 OR backfill an entry in `## ADRs § D4` explaining the semantic resolution. Prevents R1.5 from re-discovering the inconsistency.

### F-8: Two unplanned SQL hardening fixes — no ADR backfill

- **Severity:** MAJOR
- **Found by:** cross-validation (F-xval-2)
- **Files:** `src/retrievers/filter-composer.ts:149, 179, 183, 202, 213` (qualifier) + `:194-202` (jsonb_typeof guard)
- **Plan ref:** T3.1 / EC-6 — unplanned scope
- **Summary:** Two SQL fixes surfaced by real-pgvector integration tests, NOT declared in plan:
  1. `metadata->>` → `c.metadata->>` qualifier (ambiguous JOIN)
  2. NULLIF-only emit replaced with `jsonb_typeof(...) = 'number' AND ...` guard (raised on `{score: "abc"}`)

  Documented in commit `4b9d009` body + source comments + CHANGELOG `Changed` section. **No ADR backfill in plan.** This is exactly the kind of finding integration-against-real-pgvector was designed to surface — pure defensive hardening with no contract change.
- **Recommended action:** Optional backfill — add `## Decisions made during /implement` section to plan v1.2 OR project-level "SQL composition" pattern blueprint. CHANGELOG `Changed` is the canonical user-facing record; sufficient for now.

### F-9: HNSW index usage NOT verified by T3.1 integration suite

- **Severity:** MAJOR
- **Found by:** domain-retriever (F-dom-retriever-3)
- **File:** `tests/integration/retrievers/vector-retriever.integration.test.ts` (entire file)
- **Plan ref:** R0.2 schema HNSW + cycle-implement § wiring triad pillar (c)
- **Summary:** New integration suite (7 scenarios) exercises filter/score/JOIN correctness but does NOT verify the HNSW cosine index is used. After T2.1 ParamBuilder refactor changed how `$1::vector` is substituted, the planner *should* still hit HNSW — but small SQL changes can change planner choices. `tests/integration/retrieval/retrieval.test.ts:172` uses `SET enable_seqscan = off` precisely to catch this regression; T3.1 skips this check. Production scale would surface a missed index as latency degradation.
- **Recommended action:** Add ONE scenario wrapping a retrieve call with `SET LOCAL enable_seqscan = off` and asserting no error. Cheap insurance.

### F-10: ParamBuilder placeholder sequencing invariant unguarded

- **Severity:** MAJOR
- **Found by:** domain-retriever (F-dom-retriever-2)
- **File:** `src/retrievers/vector-retriever.ts:108-117`
- **Plan ref:** ADR D3 / T2.1
- **Summary:** Coupling between (a) `builder.peekNext()` seed value, (b) inner ParamBuilder offset, (c) replay loop ordering, and (d) `$N` literals embedded in `filterRes.where` is correct but completely implicit. No code-level invariant assertion. A future "fix" to `paramOffset - 1` in filter-composer.ts:66 or a reorder of `params.collection` / `params.top_k` binds would silently break with no test failure unless integration tests cover the specific filter shape affected.
- **Recommended action:** Resolves with F-3 (single shared builder) — eliminates the dual-builder coupling entirely. Interim: add an assertion after replay: `assert(builder.getCount() === 1 + filterRes.params.length)` to catch desync.

### F-11: Redundant OPENAI_API_KEY assignment is dead-code smell

- **Severity:** MAJOR
- **Found by:** domain-embedder (F-emb-7)
- **File:** `tests/integration/embedders/openai-embedder.test.ts:431`
- **Plan ref:** R1.3 F-tests-1 env restore hygiene (Coverage Matrix #7)
- **Summary:** `T0.1 default_tokenizer_dispose_chains` is inside `describe('T3.2')` block whose `beforeEach` (line 158-160) already sets `process.env.OPENAI_API_KEY = 'sk-test-1234'`. The test at line 431 ALSO sets it redundantly. Companion test (line 445) correctly omits. Dead code + smell — readers will think the test requires special setup.
- **Recommended action:** Delete line 431. Mirror the cleaner pattern of the sibling test at line 445.

---

## MINOR findings (13)

| # | Finding | Found by | File:line |
|---|---|---|---|
| M-1 | ParamBuilder `_offset` constructor param is debt from F-3 | architecture | `param-builder.ts:26-35` |
| M-2 | ParamBuilder Demeter leak — public composer depends on `_internal/` invariant | architecture | `index.ts` re-exports composer which depends on internal |
| M-3 | `architecture.md` DIP layers do NOT exist in codebase (deferred per ADR D1) | architecture | project rule vs `src/{chunkers,loaders,...}` |
| M-4 | Oversized fixture missing upper bound (`<= 16k` defensive) | tests + domain-chunker | `fixtures.test.ts:52` |
| M-5 | `seedCorpus` helper inline-duplicated across 2 integration tests | tests | `vector-retriever.integration.test.ts:264-331` + `dogfood-gate.test.ts:54-91` |
| M-6 | EC-6 mixed-type test doesn't probe each exclusion branch separately | tests | `vector-retriever.integration.test.ts:140-171` |
| M-7 | Fake-pool vector-retriever tests live in `tests/integration/` but never touch DB | tests | `vector-retriever.test.ts` (whole file) |
| M-8 | `readEvidence` silently swallows JSON errors (anti-pattern) | tests | `dogfood-evidence.ts:42-44` |
| M-9 | `generate-oversized-fixture.mjs` orphan tooling (no npm script wire-up) | wiring | `scripts/generate-oversized-fixture.mjs` |
| M-10 | Aggregator architecture changed mid-implementation (race fix) — documented | cross-validation | commit `3596ac5` |
| M-11 | `truncateToLimit` shrink-loop wrap path not unit-tested | domain-embedder + domain-chunker | `openai-embedder.ts:105-116` |
| M-12 | `c.metadata` qualifier may surprise alternate JOIN topology in R1.5 | domain-retriever | `filter-composer.ts` (same scope as F-4) |
| M-13 | `Tokenizer.dispose` JSDoc idempotency unspecified | domain-chunker | `chunkers/types.ts:27` |

---

## INFO findings (14)

All clean — no defects. Notable verifications:

- `_ownsTokenizer` ownership flag correctly tracked at construct time + consulted only in `dispose()`. SRP clean.
- `truncateToLimit` error wrapping preserves `cause` + adds stage-specific context. Contract consistent.
- `Boolean(rerank)`, `Boolean(recency_bias)`, `!= null` for `max_chunks_per_document` — ADR D4 honored.
- `_internal/` boundary preserved post-T1.1 (zero leaked imports).
- No `console.log` / `any` / CommonJS in production diff.
- Pyramid: 36 unit-test files + 11 integration files + 0 e2e. Shape healthy.
- `SCENARIO_TITLES` const-assertion defeats R1.3 silent-regex-drift correctly.
- Cosine score `1 - (e.vector <=> $1::vector)` + EC-10 tie-breaker `ORDER BY ... ASC, c.id ASC` preserved.
- All Mongo→SQL operators ($eq/$ne/$in/$nin/$and/$or/$gt/$gte/$lt/$lte) survive refactor.
- `composeFilter` public signature `(filter, paramOffset): ComposedFilter` preserved — R1.5/R2.1 consumers safe.
- Cross-collection isolation logic intact; EC-10 tie-breaker preserved.
- Matryoshka discrete dimensions unchanged by R1.4.x.
- CHANGELOG `Changed` entry covers the SQL behavior shift (F-dom-retriever-4 verification successful).

---

## Edge-case coverage report

Plan declared 9 ECs absorbed (per v1.1 changelog block). Cross-checked against tests:

| EC | Description | Test exists? | Verdict |
|---|---|---|---|
| EC-1 | T0.1 tokenizer DI lifecycle | ✓ 2 tests | COVERED (with weak default-case — F-2 above) |
| EC-2 | T4.1 8 EXACT scenario titles + aggregator | ✓ const-asserted | COVERED |
| EC-3 | T0.3 `>=9000` token margin | ✓ 1 test | COVERED |
| EC-4 | T1.1 pre-flight grep across entire repo | ✓ ran (0 hits) | COVERED |
| EC-5 | T2.2 `!= null` semantics | ✓ 4 tests | COVERED (with documented semantic clarification — F-7) |
| EC-6 | T3.1 mixed-type metadata seed | ✓ 1 test | COVERED (weak exclusion granularity — M-6) |
| EC-7 | T0.2 fail-loud Path A | ✓ 1 test | COVERED |
| EC-8 | T2.1 bind(undefined) caller responsibility | ✓ inline-documented | COVERED |
| EC-9 | T1.1 empty `_internal/` cleanup | ✓ directory removed | COVERED |

**Coverage: 9/9 (100%).** No missing ECs. Weaknesses are quality, not gap.

---

## Cross-validation summary

| Plan task | Commit(s) | AC met | DoD met | Divergence |
|---|---|---|---|---|
| T0.1 | `4b9d009` | ✓ | ✓ | None (weak test — F-2) |
| T0.2 | `4b9d009` | ✓ | ✓ | None |
| T0.3 | `4b9d009` | ✓ | ✓ | None |
| T1.1 | `4b9d009` | ✓ | ✓ | None |
| T2.1 | `4b9d009` | ✓ (5 tests > 4 planned) | ✓ | Extension, well-justified |
| T2.2 | `4b9d009` | ✓ | ✓ | Semantic divergence — F-7 |
| T3.1 | `4b9d009` | ✓ | ✓ | 2 unplanned SQL fixes — F-8 |
| T4.1 | `05ecfb6` + `3596ac5` | ✓ | ✓ | Aggregator redesign — M-10 |

- Plan tasks: 8
- Fully implemented: 8
- Partially: 0
- Missing: 0
- Diverged: 3 (T2.2 semantic, T3.1 unplanned, T4.1 redesign — all honestly documented)

**Coverage Matrix: 11/11 — verified.**

---

## Quality gates summary

| Gate | Status |
|---|---|
| `npm test` | PASS (197/197 contract tests) |
| `npm run test:integration` | PASS (215/219 — 4 SKIPPED OpenAI-gated) |
| `npm run typecheck` | PASS (0 errors) |
| `npm run lint` | PASS (0 warnings) |
| Coverage on critical paths | OBSERVED via integration suite (no coverage report tooling configured) |
| `bash scripts/dogfood-retrievers-hardening.sh` | PASS — metric=8 DETERMINÍSTICO (3 consecutive re-runs verified) |
| Wiring triad | 12/12 symbols pillar (a) PASS; 12/12 pillar (b) PASS; runtime metric (c) confirmed via integration test execution + dogfood log |
| File-size budgets | PASS (largest changed file: 326 LoC < 500) |
| CHANGELOG.md | PASS (Added + Changed entries present) |

---

## Spawned agents (audit trail)

- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/architecture.md` (haiku)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/tests.md` (haiku)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/wiring.md` (haiku)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/cross-validation.md` (opus)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/domain-retriever.md` (haiku)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/domain-chunker.md` (haiku)
- `.claude/agents/review-r1-4-x-retrievers-hardening-2026-06-03/domain-embedder.md` (haiku)

Paired knowledge skills generated at `.claude/skills/review-r1-4-x-retrievers-hardening-{role}-knowledge/SKILL.md` per cycle-review v1.1.

---

## Handoff decision

**READY_TO_MERGE_WITH_CAVEATS**

### Mandatory before merge (1 CRITICAL)

- **F-1** — Either (a) fix the 2 JSDoc gaps inline (`Embedder.dispose?()` + `OpenAIEmbedderOptions.tokenizer`) — ~6 lines total, OR (b) explicitly dismiss via ADR-style note in this report + add prerequisite to R1.5 plan.

### Recommended absorption (10 MAJOR)

Allocate to an R1.4.x.1 follow-up slice OR roll into R1.5 scope:

- **F-2** (vacuous test) + **F-11** (redundant env-set) → small follow-up commit
- **F-3** + **F-10** + **M-1** (ParamBuilder single-builder refactor) → R1.4.x.1 OR R1.5 prep
- **F-4** + **M-2** + **M-12** (composer alias decoupling) → R1.5 design decision
- **F-5** + **F-6** (dead exports + test gap) → small cleanup commit
- **F-7** (EC-5 semantic ADR backfill) → plan edit pre-archive
- **F-8** (SQL hardening ADR backfill) → plan edit pre-archive OR CHANGELOG already covers
- **F-9** (HNSW index test) → add 1 test in follow-up

### MINOR/INFO

Defer per discretion. All MINOR findings are forward-flags, not regressions.

### Next steps

1. **Decide F-1 path** (inline fix vs ADR dismissal — user decision)
2. Open PR `develop → main`
3. On merge: tag `v0.0.0-rc.5`
4. Archive plan to `.claude/knowledge-base/plans/completed/r1-4-x-retrievers-hardening-plan.md`
5. File R1.4.x.1 cleanup plan OR roll into R1.5 SEED with caveats absorbed
