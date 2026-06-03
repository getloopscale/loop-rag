# Plan: R1.4.x Retrievers hardening — absorb R1.4 review caveats

> **Version 1.1** — Absorve 4 MAJOR caveats do `/review r1-4-retrievers` (F-tests-2 integration tests against real pgvector; F-arch-2 promote `filter-composer.ts` out of `_internal/`; F-dom-retriever-1 strict-equality invariant; F-dom-retriever-2 `ParamBuilder` extraction) + R1.3 review deferreds (F-arch-1 default tokenizer DI; F-tests-2/F-tests-3 oversized.txt fixture + fail-loud contract). Polish-only slice — sem nova surface pública nem novo subpath. Slice gate: contract suite stays green com cobertura ampliada para vector-retriever integration path.
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 9 edge cases de `.claude/knowledge-base/reviews/r1-4-x-retrievers-hardening-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): T0.1 tokenizer ownership — `_ownsTokenizer` flag distingue default (auto-dispose) vs injected (caller owns; nunca auto-dispose). Critical p/ R1.5 onde múltiplos embedders compartilham tokenizer.
> - EC-2 (MUST FIX): T4.1 dogfood aggregation — tabela explícita com EXACT 8 scenario titles + file paths + dedicated aggregator `dogfood-gate.test.ts` (NEW) que consolida named results de 5+ test files.
> - EC-3 (SHOULD TEST): T0.3 oversized.txt safety margin `>= 9000` tokens (não `> 8191`) para absorver tiktoken BPE drift sem flakes.
> - EC-4 (SHOULD TEST): T1.1 pre-flight grep across ENTIRE REPO (não só consumers enumerados) antes do file move.
> - EC-5 (SHOULD TEST): T2.2 `params.max_chunks_per_document != null` (handles null+undefined) — strict `!== undefined` deixava `null` slip.
> - EC-6 (SHOULD TEST): T3.1 NULLIF integration test precisa seed deliberadamente misto (numeric + string + missing) — factory extension documentada.
> - EC-7 (DOCUMENT): T0.2 fail-loud contract decision — Path A (tighten test + try/catch wrap) escolhido per Inquebrável Rule 8.
> - EC-8 (DOCUMENT): T2.1 ParamBuilder.bind(undefined) — caller responsibility per YAGNI; documented inline.
> - EC-9 (DOCUMENT): T1.1 cleanup of empty `_internal/__tests__` dir documented como passo opcional.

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
| `tests/integration/retrievers/zzz-hardening-aggregator.test.ts` | EC-2: aggregator reads `passed_titles[]` from evidence JSON, intersects with LOCKED 8 titles, asserts count === 8 | `dogfood-evidence.ts` helper | (none — reads file) |

### Test helpers introduced
| Helper file | Purpose | Consumers |
|---|---|---|
| `tests/_helpers/scenario-titles.ts` | Const-asserted object with 8 EXACT title strings; single source of truth | All 7 source test files + aggregator |
| `tests/_helpers/dogfood-evidence.ts` | `recordScenarioPass(title)` + `computeAggregate(titles)` | All 7 source tests append; aggregator computes final metric |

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

### T0.1 — R1.3 F-arch-1: default tokenizer DI lifecycle (EC-1 absorbed)

#### Objective

`createOpenAIEmbedder` currently constructs default `tokenizer` via `createTiktokenTokenizer(...)` but does NOT distinguish ownership in its `dispose()`. EC-1 absorbed: track ownership via `_ownsTokenizer` flag; default tokenizer auto-disposes; injected tokenizer NEVER auto-disposes (caller owns lifecycle — pattern required by R1.5 where multiple embedders share one tokenizer instance).

#### Files to edit

```
src/embedders/openai-embedder.ts — Track _ownsTokenizer flag + conditional dispose
tests/integration/embedders/openai-embedder.test.ts — Add 2 lifecycle tests
```

#### Deep Dive (EC-1)

```ts
export function createOpenAIEmbedder(opts: OpenAIEmbedderOptions = {}): Embedder {
  // ... existing validation ...
  const _ownsTokenizer = opts.tokenizer === undefined;
  const tokenizer = opts.tokenizer ?? createTiktokenTokenizer({ encoding: MODEL_TO_TOKENIZER[model] });
  // ...
  return {
    // ... embed/embedBatch ...
    dispose() {
      if (_ownsTokenizer) tokenizer.dispose?.();
      // Injected tokenizer is the caller's responsibility.
    },
  };
}
```

#### TDD

```
RED:    openai_embedder_disposes_default_tokenizer_only() — factory without tokenizer; spy on default tokenizer.dispose; assert called exactly once after embedder.dispose
RED:    openai_embedder_does_not_dispose_injected_tokenizer() — factory with opts.tokenizer = injectedSpy; assert injectedSpy.dispose NOT called after embedder.dispose
GREEN:  Add _ownsTokenizer flag + conditional dispose
REFACTOR: None
VERIFY: npm run test:integration -- openai-embedder
```

#### Acceptance Criteria
- [ ] `_ownsTokenizer` flag tracks default vs injected
- [ ] Default tokenizer dispose called from embedder dispose
- [ ] Injected tokenizer NEVER auto-disposed
- [ ] 2 lifecycle tests pass
- [ ] Lint+typecheck clean

#### DoD
- [ ] Tests green; injected-tokenizer pattern safe for R1.5 multi-consumer use

### T0.2 — R1.3 F-tests-3: fail-loud tokenizer contract (EC-7 absorbed — Path A chosen)

#### Objective

**EC-7 decision: Path A (tighten test + try/catch wrap)** chosen per Inquebrável Rule 8 (fail-fast with typed domain error). Rationale: raw tiktoken `Error` leaking through `embed()` violates the typed-error contract that R1.3 EC-1/EC-3/EC-6 already established for sibling failure modes. Path B (document caller responsibility) rejected — caller cannot reasonably distinguish a raw `Error` from an `EmbedderError` without inspecting the cause chain. Wrapping costs ~3 LoC; benefit is contract consistency across all openai-embedder failure paths.

#### Files to edit
```
src/embedders/openai-embedder.ts — Add try/catch wrap in truncateToLimit
tests/integration/embedders/openai-embedder.test.ts — Tighten fail-loud test
```

#### TDD
```
RED:    openai_embedder_wraps_raw_tokenizer_error_in_EmbedderError() — mock tokenizer throws plain Error; assert propagated EmbedderError with cause === original Error
GREEN:  Wrap truncateToLimit body in try/catch that re-throws as EmbedderError with cause preserved
REFACTOR: None
VERIFY: npm run test:integration -- openai-embedder
```

#### Acceptance Criteria
- [ ] truncateToLimit wraps raw tokenizer errors in EmbedderError
- [ ] cause preserved (assertion: `err.cause === originalError`)
- [ ] Test asserts wrapping + cause chain

#### DoD
- [ ] Tests green

### T0.3 — R1.3 F-tests-2: oversized.txt fixture (EC-3 absorbed)

#### Objective

R1.3 plan task-3-2 originally declared `tests/integration/embedders/fixtures/oversized.txt` but a synthetic fake was used at implementation time. Create real fixture file. **EC-3 absorbed**: safety margin `>= 9000` tokens (not `> 8191`) to absorb tiktoken BPE drift across versions/content variations without intermittent flakes.

#### Files to edit
```
tests/integration/embedders/fixtures/oversized.txt — NEW (~50KB Lorem Ipsum repetido; ~10k-11k tokens cl100k_base)
tests/integration/embedders/fixtures.test.ts — extend meta-test
```

#### TDD
```
RED:    oversized_txt_exists_and_exceeds_9000_tokens() — EC-3: read file + tokenize + assert >= 9000 tokens (safety margin above 8191; absorbs BPE drift)
GREEN:  Create fixture (Lorem Ipsum repeated ~50KB; verify token count once during creation)
VERIFY: npm run test:integration -- fixtures
```

#### Acceptance Criteria
- [ ] File exists at declared path
- [ ] Token count `>= 9000` verified (EC-3 safety margin above 8191 hard limit)
- [ ] Lorem Ipsum or equivalent neutral content; no PII; no copyright

#### DoD
- [ ] Test green

---

## Phase 1: filter-composer promotion (T1.*)

### T1.1 — Promote `filter-composer.ts` out of `_internal/` (F-arch-2 + EC-4 + EC-9 absorbed)

#### Objective
Mirror T0.3 pattern: move file + update imports + update barrel. **EC-4 absorbed**: pre-flight grep across ENTIRE REPO (not just enumerated consumers) to catch any unlisted consumer. **EC-9 absorbed**: cleanup of empty `tests/integration/retrievers/_internal/` directory after file move (optional cosmetic step).

#### Files to edit
```
src/retrievers/filter-composer.ts — NEW (mv from _internal/)
src/retrievers/_internal/filter-composer.ts — REMOVE
tests/integration/retrievers/filter-composer.test.ts — NEW (mv from _internal/)
tests/integration/retrievers/_internal/filter-composer.test.ts — REMOVE
src/retrievers/index.ts — Update barrel re-export
src/retrievers/vector-retriever.ts — Update import
```

#### EC-4 pre-flight checklist (mandatory before file move)

Run BEFORE the mv:

```bash
grep -rn "filter-composer" src/ tests/ scripts/ 2>/dev/null | grep -v ".git"
grep -rn "_internal/filter-composer" src/ tests/ scripts/ 2>/dev/null
```

Every line returned must be in the "Files to edit" list above. If a consumer is found outside the enumerated set, ADD it to "Files to edit" and update its import in the same task. Common candidates to verify: R0.x retrieval test, future hybrid retriever stubs, scripts.

#### EC-9 cleanup (optional cosmetic)

After file move + tests pass:

```bash
rmdir tests/integration/retrievers/_internal 2>/dev/null || true
# Will fail silently if dir is not empty (other _internal tests). Acceptable.
```

#### TDD
```
RED:    Existing 19 composer tests pass from new location
RED:    filter_composer_resolves_at_public_path() — import composeFilter from `@usetheo/rag/retrievers` (subpath barrel) and from `'../filter-composer.js'` (direct relative); assert both work
GREEN:  Move + update imports
REFACTOR: Cleanup empty _internal dir (EC-9)
VERIFY: npm run lint && npm run typecheck && npm test && npm run test:integration
```

#### Acceptance Criteria
- [ ] EC-4 pre-flight grep enumerates ALL consumers before move
- [ ] grep `_internal/filter-composer` returns 0 ACROSS ENTIRE REPO (not just src/retrievers/)
- [ ] Subpath `@usetheo/rag/retrievers` still resolves composeFilter
- [ ] 19 composer tests green from new location
- [ ] EC-9 empty dir removed (or left if other _internal files present)

#### DoD
- [ ] Tests green; subpath verified; no orphan references to old path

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
  /** Bind a value; returns the `$N` placeholder for that binding.
   * EC-8 absorbed: `value` accepts `undefined` per Inquebrável Rule 11
   * (YAGNI). RetrieveParamsSchema.parse() upstream guarantees no undefined
   * in filter values; ParamBuilder does NOT revalidate. If a caller
   * bypasses Zod and binds undefined, the pg driver raises at query
   * time — typed domain-error wrapping is the consumer's job. */
  bind(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
  /** Return a defensive copy so caller mutation does not affect state. */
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

### T2.2 — Boolean(...) invariant guards (F-dom-retriever-1 + EC-5 absorbed)

#### Objective
Per ADR D4. Replace strict-equality with truthy guard for `rerank` + `recency_bias`. **EC-5 absorbed**: `max_chunks_per_document` uses `!= null` (handles both null AND undefined) instead of `!== undefined` strict check — caller bypassing Zod with `{max_chunks_per_document: null}` was silently slipping the strict-equality guard.

#### Files to edit
```
src/retrievers/vector-retriever.ts — Replace strict-equality guards
tests/integration/retrievers/vector-retriever.test.ts — Add invariant tests
```

#### Deep Dive
```ts
// BEFORE (R1.4 v1.1):
if (params.rerank === true) throw new RetrieverError(...);
if (params.max_chunks_per_document !== undefined) throw new RetrieverError(...);
if (params.recency_bias === true) throw new RetrieverError(...);

// AFTER (R1.4.x EC-5 absorbed):
if (Boolean(params.rerank)) throw new RetrieverError(...);
if (params.max_chunks_per_document != null) throw new RetrieverError(...);  // != catches both null + undefined
if (Boolean(params.recency_bias)) throw new RetrieverError(...);
```

#### TDD
```
RED:    vector_retriever_rerank_truthy_but_not_true_still_throws — rerank=1 (truthy non-bool) → RetrieverError
RED:    vector_retriever_rerank_undefined_does_not_throw — explicit undefined (post-Zod default) → success
RED:    vector_retriever_max_chunks_per_document_null_throws — EC-5: caller bypassing Zod with null → RetrieverError (was silent slip)
RED:    vector_retriever_max_chunks_per_document_undefined_does_not_throw — explicit undefined → success
GREEN:  Use Boolean(params.rerank) + Boolean(params.recency_bias) + `!= null` for max_chunks_per_document
REFACTOR: None
VERIFY: All 14 vector-retriever tests stay green; 4 new pass
```

#### Acceptance Criteria
- [ ] Boolean guard in place for rerank + recency_bias
- [ ] `!= null` guard in place for max_chunks_per_document (EC-5)
- [ ] 4 new invariant tests pass
- [ ] All 14 existing vector-retriever tests stay green (regression)

#### DoD
- [ ] Tests green

---

## Phase 3: Integration tests against real pgvector (T3.*)

### T3.1 — `vector-retriever.integration.test.ts` (F-tests-2 + EC-6 absorbed)

#### Objective
Per ADR (cross-ref F-tests-2). Add full-factory tests against real pgvector via setupCleanDb. **EC-6 absorbed**: NULLIF scenario MUST seed deliberately mixed-type metadata (numeric + string + missing field) to actually exercise the defensive cast — otherwise the test is decorative.

#### Files to edit
```
tests/integration/retrievers/vector-retriever.integration.test.ts — NEW (7 scenarios via describeIntegration + setupCleanDb)
tests/integration/_helpers/factories.ts — EXTEND makeChunkRow accepting overrides.metadata override (already accepted but document the mixed-type pattern)
```

#### EC-6 mixed-type seed spec (for `integration_filter_gt_nullif_handles_string_metadata`)

Seed exactly 3 chunks for this scenario via `setupCorpus(...)`:

| Chunk | Text | Metadata | Expected under `$gt: 0.5` |
|---|---|---|---|
| A | "alpha" | `{score: 0.8}` (numeric) | **MATCH** (0.8 > 0.5) |
| B | "beta" | `{score: 0.3}` (numeric) | NO MATCH (0.3 < 0.5) |
| C | "gamma" | `{score: "abc"}` (string) | NO MATCH (NULLIF cast yields NULL; WHERE excludes) |
| D | "delta" | `{}` (no `score` field) | NO MATCH (metadata->>'score' is NULL; NULLIF passes; cast yields NULL) |

The test asserts:
1. `results.length === 1` (only chunk A)
2. `results[0].id === chunkA.id`
3. **NO SQL error raised** (proves NULLIF + cast is defensive, not silently swallowing)

If the corpus only contains numeric-score chunks, the test does NOT exercise the NULLIF path — the SQL would succeed without it. The mixed-type seed is what makes the test meaningful.

#### TDD
```
RED:    integration_top_k_ordering — seed 5 chunks; assert top_k=3 returns 3 by score
RED:    integration_filter_eq_real_pgvector
RED:    integration_filter_in_real_pgvector
RED:    integration_filter_gt_nullif_handles_string_metadata — EC-6 absorbed: corpus per spec above; assert only chunk A returned + no SQL error
RED:    integration_filter_and_or_real_pgvector
RED:    integration_cross_collection_isolation_real_pgvector
RED:    integration_injection_safe_filter_value_real_pgvector
GREEN:  Existing vector-retriever impl satisfies; only test plumbing needed
VERIFY: bash scripts/dogfood-retrievers-hardening.sh — gate passes
```

#### Acceptance Criteria
- [ ] 7 integration tests pass against real pgvector
- [ ] EC-6 NULLIF test uses mixed-type seed per spec table above
- [ ] env-gated via describeIntegration
- [ ] No regression in fake-pool unit tests

#### DoD
- [ ] Real pgvector validation green

---

## Phase 4: Dogfood gate (T4.1)

### T4.1 — Dogfood script + aggregate metric

#### Files to edit
```
scripts/dogfood-retrievers-hardening.sh                          — NEW (mirror R1.3/R1.4 pattern)
tests/integration/retrievers/zzz-hardening-aggregator.test.ts    — NEW (aggregator; `zzz-` prefix forces alphabetical-last execution)
tests/_helpers/dogfood-evidence.ts                               — NEW (shared recordScenarioPass + computeAggregate helpers)
tests/_helpers/scenario-titles.ts                                — NEW (single source of truth for the 8 EXACT titles; imported by all source tests + aggregator)
.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json — NEW (committed per R1.3/R1.4 precedent)
```

#### Deep Dive — EC-2 absorbed

**EC-2 (MUST FIX):** R1.3 dogfood enfrentou naming drift entre os títulos declarados no plano e os títulos reais nos testes, causando re-runs do gate por regex mismatch. R1.4.x previne com **tabela explícita de scenarios + arquivo agregador dedicado**.

**8 named scenarios with EXACT test titles + file paths** (locked contract — bash script regex MUST match these literal strings):

| # | EXACT test title (used in `describe`/`it`) | Test file (relative to repo root) | Source task |
|---|---|---|---|
| 1 | `T0.1 default_tokenizer_dispose_chains` | `tests/integration/embedders/openai-embedder.test.ts` | T0.1 |
| 2 | `T0.1 injected_tokenizer_lifecycle_not_disposed` | `tests/integration/embedders/openai-embedder.test.ts` | T0.1 |
| 3 | `T0.2 wraps_raw_tokenizer_error_in_embedder_error` | `tests/integration/embedders/openai-embedder.test.ts` | T0.2 |
| 4 | `T0.3 oversized_txt_exists_and_exceeds_safety_margin` | `tests/integration/embedders/fixtures.test.ts` | T0.3 |
| 5 | `T1.1 filter_composer_resolves_at_public_path` | `tests/integration/retrievers/filter-composer.test.ts` (POST-move; T1.1 moves out of `_internal/`) | T1.1 |
| 6 | `T2.1 ParamBuilder_bind_returns_placeholder_and_pushes_value` | `src/retrievers/__tests__/param-builder.test.ts` (co-located, per Integration Tests section row + ADR D3) | T2.1 |
| 7 | `T2.2 rerank_undefined_does_not_throw` | `tests/integration/retrievers/vector-retriever.test.ts` | T2.2 |
| 8 | `T3.1 integration_filter_gt_real_pgvector` | `tests/integration/retrievers/vector-retriever.integration.test.ts` | T3.1 |

Note: count is 7 source tasks producing 8 scenarios (T0.1 produces 2 — the default-disposes test AND the injected-not-disposed test — both required by EC-1). Original v1.0 math "8 from 7 tasks" stands once EC-1's two assertions are counted separately.

**Aggregator file `tests/integration/retrievers/zzz-hardening-aggregator.test.ts` (NEW):**
- `zzz-` prefix forces it to run AFTER all sibling test files (vitest sorts alphabetically by default). Documented as the ordering invariant in the file's top-level comment.
- Each source test, at the END of its passing `it()` block, calls `recordScenarioPass(scenarioTitles.{T0_1_default_tokenizer_dispose_chains, ...})` which appends to `.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json`'s `passed_titles[]`.
- Aggregator calls `computeAggregate(LOCKED_TITLES)` → counts how many of the 8 EXACT titles appear in `passed_titles[]` → writes final `retrievers_hardening_gates_passed: <count>` to the same file.
- Asserts `count === 8` — its own assertion (the 9th observable) does NOT count toward the metric (Goodhart-safe).
- Locked-titles invariant: `scenarioTitles` constant exports all 8 strings; source tests use `scenarioTitles.X` and aggregator uses `LOCKED_TITLES = Object.values(scenarioTitles)`. Drift impossible: a typo in any source test fails `recordScenarioPass(typo)` because typo ∉ `scenarioTitles`; TypeScript catches it at compile time via const-assertion type.

**Bash script `scripts/dogfood-retrievers-hardening.sh`:**
```sh
#!/usr/bin/env bash
set -euo pipefail
EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json"
rm -f "$EVIDENCE"
# 1) Run CONTRACT suite first (covers src/retrievers/__tests__/param-builder.test.ts — scenario #6)
#    Each source test calls writeScenarioPass(N, title) which appends to $EVIDENCE
npm test -- src/retrievers/__tests__/ src/embedders/__tests__/ 2>&1 || true
# 2) Run INTEGRATION suite (covers scenarios 1-5, 7, 8 + the aggregator file itself)
npm run test:integration -- tests/integration/retrievers/ tests/integration/embedders/
# 3) Aggregator (last in integration suite) writes final $EVIDENCE with passed_count
VALUE=$(jq -r '.retrievers_hardening_gates_passed' "$EVIDENCE")
if [ "$VALUE" -ne 8 ]; then
  echo "DOGFOOD FAIL: retrievers_hardening_gates_passed=$VALUE (want 8)"
  exit 1
fi
echo "DOGFOOD PASS: retrievers_hardening_gates_passed=$VALUE"
```

**Evidence-write helper `tests/_helpers/dogfood-evidence.ts` (NEW, shared):**
```ts
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const PATH = '.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json';
type Passed = { passed_titles: string[] };
export function recordScenarioPass(title: string): void {
  const current: Passed = existsSync(PATH) ? JSON.parse(readFileSync(PATH, 'utf-8')) : { passed_titles: [] };
  if (!current.passed_titles.includes(title)) current.passed_titles.push(title);
  writeFileSync(PATH, JSON.stringify(current, null, 2));
}
export function computeAggregate(lockedTitles: readonly string[]): number {
  const current: Passed = JSON.parse(readFileSync(PATH, 'utf-8'));
  const passed = lockedTitles.filter((t) => current.passed_titles.includes(t)).length;
  const final = { ...current, retrievers_hardening_gates_passed: passed };
  writeFileSync(PATH, JSON.stringify(final, null, 2));
  return passed;
}
```

Each source test calls `recordScenarioPass(scenarioTitles.T0_1_default_tokenizer_dispose_chains)` (etc.) AFTER its expect chain succeeds. The aggregator file (last in integration suite, runs alphabetically after sibling files OR via vitest `testOrder` hint) calls `computeAggregate(LOCKED_TITLES)` and asserts result === 8. The bash script's jq then reads the final value.

#### TDD

RED — aggregator file written first, runs against in-progress (incomplete) source suites; expects `passed_count < 8` until all 7 source files pass.

GREEN — after T0.1-T3.1 all PASS, aggregator emits evidence file with `retrievers_hardening_gates_passed: 8` and own assertion succeeds.

REFACTOR — extract `_internal/scenario-titles.ts` constant array exporting the 8 EXACT strings; aggregator imports it; source-suite tests CAN also import the same constant to derive their own `it(scenarioTitles.T0_1_default_tokenizer_dispose_chains, ...)` — single source of truth, no drift.

#### Acceptance Criteria
- [ ] `tests/integration/retrievers/zzz-hardening-aggregator.test.ts` exists and runs LAST in `npm run test:integration` (verify via vitest output order)
- [ ] `tests/_helpers/scenario-titles.ts` exports the 8 EXACT title strings as a `const` (TypeScript const-assertion) — single source of truth
- [ ] `tests/_helpers/dogfood-evidence.ts` exports `recordScenarioPass(title)` + `computeAggregate(titles)` helpers
- [ ] Every source test (param-builder.test.ts, filter-composer.test.ts post-move, vector-retriever.test.ts, vector-retriever.integration.test.ts, openai-embedder.test.ts, fixtures.test.ts) imports `scenarioTitles` and calls `recordScenarioPass(scenarioTitles.X)` at the END of its passing assertion block
- [ ] Aggregator writes final `.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json` with `retrievers_hardening_gates_passed: 8`
- [ ] Bash script `bash scripts/dogfood-retrievers-hardening.sh` exits 0 with `DOGFOOD PASS` message
- [ ] grep verification: each of the 8 EXACT titles appears verbatim in its declared file:
  ```sh
  for entry in \
    "T0.1 default_tokenizer_dispose_chains:tests/integration/embedders/openai-embedder.test.ts" \
    "T0.1 injected_tokenizer_lifecycle_not_disposed:tests/integration/embedders/openai-embedder.test.ts" \
    "T0.2 wraps_raw_tokenizer_error_in_embedder_error:tests/integration/embedders/openai-embedder.test.ts" \
    "T0.3 oversized_txt_exists_and_exceeds_safety_margin:tests/integration/embedders/fixtures.test.ts" \
    "T1.1 filter_composer_resolves_at_public_path:tests/integration/retrievers/filter-composer.test.ts" \
    "T2.1 ParamBuilder_bind_returns_placeholder_and_pushes_value:src/retrievers/__tests__/param-builder.test.ts" \
    "T2.2 rerank_undefined_does_not_throw:tests/integration/retrievers/vector-retriever.test.ts" \
    "T3.1 integration_filter_gt_real_pgvector:tests/integration/retrievers/vector-retriever.integration.test.ts" \
  ; do
    title="${entry%%:*}"; file="${entry##*:}"
    grep -q "$title" "$file" || { echo "MISSING: $title in $file"; exit 1; }
  done
  ```
- [ ] No regex / substring matching used by aggregator — only literal EXACT title comparison via `Array.includes()` (prevents R1.3 naming drift)

#### DoD
- [ ] Gate green; evidence committed at `.claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json`
- [ ] `tests/_helpers/scenario-titles.ts` shipped as single source of truth
- [ ] All 7 source test files import `scenarioTitles` (TypeScript catches any typo at compile time)
- [ ] CHANGELOG.md updated under `[Unreleased] > Changed` (R1.4.x hardening summary)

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
| 11 | Dogfood evidence + 8 named scenarios aggregator | T4.1 | Script + aggregator test file write evidence; EC-2 absorbed via locked title table + dedicated aggregator |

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
