# Review: r4-api-hybrid-retrieval

**Date:** 2026-06-22
**Verdict:** READY_TO_MERGE
**Post-absorption status:** READY_TO_USE — base review found 0 BLOCKER/HIGH/MEDIUM; the 4 highest-value LOW findings were FIXED in commit `03f088b` (not just documented). See § Resolution.
**Reviewers (spawned agents):** 5 (review-r4-api-hybrid-retrieval-architecture, review-r4-api-hybrid-retrieval-cross-validation, review-r4-api-hybrid-retrieval-domain-api-design, tests, review-r4-api-hybrid-retrieval-wiring)
**Total findings:** 15 (0 BLOCKER, 0 HIGH, 0 MEDIUM, 6 LOW, 9 INFO)

## Resolution (absorbed in commit 03f088b — re-validated PASS)

The base verdict was already READY_TO_MERGE (no BLOCKER/HIGH/MEDIUM). Per the FAANG-level / no-workaround mandate, the actionable LOW findings were FIXED:

| Finding | Sev | Resolution |
|---|---|---|
| F-dom-1 | LOW | OpenAPI 200 response description now documents strategy-dependent `score` semantics (cosine vs `ts_rank` vs RRF ~1/60) so codegen clients don't compare scores across strategies. |
| F-dom-2 | LOW/INFO | OpenAPI request `strategy` tightened from `string` to `enum(['vector','keyword','hybrid'])` — now that all three are implemented, the public contract advertises the supported values. |
| F-tests-1 | LOW | `test_concurrent_mixed_strategy_dispatch` now inspects each response body (`results` array + `trace_id`), proving no cross-talk — not just status 200. |
| F-tests-2 | LOW | `test_hybrid_strategy_returns_fused_chunks` now asserts a `'solar'` chunk surfaces, proving the keyword arm contributed to the RRF fusion (not just the vector arm trivially matching). |
| F-arch-7 | LOW | Accepted as-is — the `params.strategy ?? 'vector'` defensive default is type-unreachable but harmless + unit-tested; removing tested defensive code is not clearly better. |
| F-tests-3 / F-xval-1/2/3 / F-arch-8 / F-dom-2(INFO) / F-wire INFO | LOW/INFO | Accepted — EC-2 filter-parity test was explicitly OPTIONAL per the edge-case report; `grep 501` residual is an accurate doc-comment; under-declared test-helper files are necessary per the plan's TDD; no `{slug}-implementation.md` is an audit-trail nicety; check_wiring.py monorepo-path artifact. |

**Re-validation after the fixes:** `run_validation.py` exit 0 (4 PASS / 1 WARN dogfood / 2 SKIP / 0 FAIL); unit 559 passed; integration 81 passed (strategies 6/6); `pnpm -r typecheck` Done; lint 0 errors.

**Original findings below (pre-absorption snapshot).**

**Total findings:** 15

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 0 |
| LOW | 6 |
| INFO | 9 |

## LOW findings (6)

### F-arch-7: Defensive `?? 'vector'` is dead at the type level — RetrieveParams.strategy is non-optional after schema default.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 38
- **Plan reference:** T1.1 Deep Dives (params.strategy ?? 'vector')
- **Evidence:**

  ```ts
  retrieve(params) {
    return byStrategy[params.strategy ?? 'vector'].retrieve(params);
  }
  ```
  `RetrieveParamsSchema` declares `strategy: RetrievalStrategySchema.default('vector')`
  (retrieve-params.ts:28), so the inferred `RetrieveParams.strategy` is a required
  `RetrievalStrategy` — the `?? 'vector'` branch is unreachable through the parsed contract. The
  unit test `test_defaults_to_vector_when_strategy_undefined` only reaches it via an
  `as RetrieveParams` cast that fabricates an off-contract shape. This is harmless belt-and-
  suspenders, but it is testing a branch that the type system already forbids, which can read as
  coverage of a non-existent risk.

- **Recommended action:** Acceptable to keep as cheap defense at a composition boundary. If you prefer to keep the test
honest, either (a) drop the `?? 'vector'` and the cast-based test, or (b) add a one-line comment
noting the guard exists only for callers that bypass the Zod parse (none today). Non-blocking.


### F-arch-8: RetrievalStrategy imported from a deep subpath (@usetheo/rag/contract/retrieval) — verify it is an intended public export surface.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 17
- **Plan reference:** Baseline Context "imports ... RetrievalStrategy from @usetheo/rag/contract"
- **Evidence:**

  ```ts
  import type { RetrievalStrategy } from '@usetheo/rag/contract/retrieval';
  ```
  The handler/contract elsewhere reaches the enum via the same package; this is type-only so there
  is no runtime coupling and no boundary violation (API depends inward on the lib contract, allowed
  per architecture.md § 1). Flagged only because deep subpath imports can drift if the lib later
  reshapes its `contract` barrel; a type-only import keeps the blast radius to a compile error.

- **Recommended action:** No change required. Optionally confirm `@usetheo/rag/contract/retrieval` is a declared package
export (exports map) rather than reaching into internal dir structure, to keep the dependency on
the published contract surface. Non-blocking.


### F-xval-1: The literal AC oracle ('grep ... returns nothing') returns ONE match — but it is a documentation comment ("the lib vector/keyword/hybrid retriever by `req.strategy`. No 501 gate."), not a live code path. The intent of the AC (no 501 strategy gate / error code in the handler) is fully satisfied; the live 501 if-block and the OpenAPI 501 response were both removed.

- **Found by:** review-r4-api-hybrid-retrieval-cross-validation
- **File:** `packages/api/src/server/handlers/retrievals.ts:26`
- **Plan reference:** T1.2 Acceptance Criteria — 'grep -nE "501|strategy_not_implemented" ... returns zero matches'
- **Evidence:**

  grep output: 26: * ... No 501 gate.   (a JSDoc comment)
  The if (req.strategy !== 'vector') 501 block is deleted; the 501: response key is
  removed from retrievalsRouteDefs.

- **Recommended action:** Optional cosmetic: reword the comment to avoid the bare "501" token if a future CI gate runs this exact grep as a hard check. No functional change needed.

### F-xval-2: Three files changed by the implementing commit are not enumerated in either task's "Files to edit": tests/contract/retrievals.contract.test.ts (501→200 assertions), tests/integration/_helpers/db.ts (FTS column mirror for migration 0002), tests/integration/_helpers/seed-corpus.ts (parameterized collection name). All three are LEGITIMATE and necessary — each is required by the plan's own TDD/Deep-Dive sections (D3 removes 501 so the contract test MUST change; keyword/hybrid SQL needs the FTS column per gaps 6/7; EC-1 two-collection test needs the name param). Not scope creep; a Files-to-edit under-declaration in the plan.

- **Found by:** review-r4-api-hybrid-retrieval-cross-validation
- **File:** `commit 0a1fe7e — 3 files not in T1.x "Files to edit"`
- **Plan reference:** T1.1/T1.2 Files-to-edit lists
- **Evidence:**

  git show 0a1fe7e --name-only lists 9 files; T1.1+T1.2 declared 6.
  Each extra file maps to a documented plan requirement (D3 / gap 6,7 / EC-1).

- **Recommended action:** None required — accept. For future plans, list test-harness helpers + contract tests in "Files to edit" so the declared/actual file sets match exactly.

### F-xval-3: No implementation summary artifact was produced for this slice. The validation-gate report and code-quality PASS audit exist, but the per-cycle implementation summary (final wiring-triad checklist per task) is missing. This is an audit-trail gap, not a code defect, and does not affect the correctness of the implementation.

- **Found by:** review-r4-api-hybrid-retrieval-cross-validation
- **File:** `.claude/knowledge-base/implementations/r4-api-hybrid-retrieval-implementation.md (absent)`
- **Plan reference:** cycle-implement.md § Output ('{slug}-implementation.md — final summary')
- **Evidence:**

  find .claude/knowledge-base/implementations -iname "*hybrid*" → none
  (validate + code-quality audit reports DO exist under knowledge-base/audits/.)

- **Recommended action:** Generate the implementation summary before/at release for traceability, or note its omission in the PR description. Does not block READY_TO_MERGE.

### F-dom-1: Score semantics now differ by strategy (vector = pgvector cosine ~0.7-1.0; keyword/hybrid = RRF fractions ~1/60), but the OpenAPI 200 response schema documents results only as `array(object().passthrough())` — the `score` field and its strategy-dependent range are invisible to API consumers and codegen clients. The plan acknowledged this (Q2) and the CHANGELOG notes it, but only in prose (Portuguese), not in the machine-readable contract that typed clients actually consume. A consumer that previously branched on `score > 0.7` for vector will silently get near-zero scores for hybrid and may discard valid results.

- **Found by:** review-r4-api-hybrid-retrieval-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 136
- **Plan reference:** Unresolved Q2 — hybrid RRF score range (~1/60) vs cosine (~0.7-1.0); ADR D3
- **Domain anchor:** domain-api-design.md § api-design — error/response shape consistency across endpoints; OpenAPI contract is the consumer source of truth
- **Evidence:**

  ```ts
  // retrievals.ts:136 — 200 response schema is fully opaque on `score`
  200: { description: 'Retrieval results', content: { 'application/json': {
    schema: oz.object({ trace_id: oz.string(),
      results: oz.array(oz.object({}).passthrough()) }) } } },
  ```
  CHANGELOG (prose only): "scores são frações ~1/60, **não** cosseno".
  No `score` typing in the OpenAPI spec; no README/docs note.

- **Recommended action:** Either (a) type the ScoredChunk shape in the 200 response schema and add a one-line `description` on the score field stating it is strategy-dependent (cosine for vector, RRF ~1/60 for keyword/hybrid, not comparable across strategies), or (b) accept as documented caveat for this slice and file a follow-up to enrich the retrievals response schema. Low severity because behavior is correct and the caveat is recorded; the gap is contract discoverability, not correctness.


## INFO findings (9)

### F-arch-1: createDispatchingRetriever correctly applies SRP + DIP + the established selection-provider idiom.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 35
- **Plan reference:** ADR D1 / D2; T1.1
- **Evidence:**

  ```ts
  export function createDispatchingRetriever(opts: RetrieverSelectionOptions): Retriever {
    const { pool, embedder, overrides } = opts;
    const vector = overrides?.vector ?? createVectorRetriever({ pool, embedder });
    const keyword = overrides?.keyword ?? createKeywordRetriever({ pool });
    const hybrid = overrides?.hybrid ?? createHybridRetriever({ pool, embedder });
    const byStrategy: Record<RetrievalStrategy, Retriever> = { vector, keyword, hybrid };
    return { retrieve(params) { ... }, dispose() { ... } };
  }
  ```
  Composition (building the three concrete retrievers) lives in `providers/`, not in the
  handler nor the lib — exactly mirroring `embedder-selection.ts` / `llm-provider-selection.ts`.
  The dispatcher depends only on the `Retriever` PORT (`@usetheo/rag/retrievers`) + the lib
  factory functions + `pg.Pool` + `Embedder` — all inward/external dependencies. DIP holds:
  the handler still depends on the single injected `Retriever` interface (unchanged seam).

- **Recommended action:** No action — canonical Strategy-dispatch composition. Approve.

### F-arch-2: Record<RetrievalStrategy, Retriever> is exhaustive over the enum — OCP-safe routing.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 31
- **Plan reference:** ADR D1
- **Evidence:**

  ```ts
  const byStrategy: Record<RetrievalStrategy, Retriever> = { vector, keyword, hybrid };
  ```
  Using the total `Record<RetrievalStrategy, ...>` (vs a partial map or switch) means adding a
  4th value to `RetrievalStrategySchema = z.enum(['vector','keyword','hybrid'])` becomes a
  COMPILE error here until the new arm is supplied. Extension by addition, not modification of a
  switch/case — correct OCP application and the strongest possible variation-point guard.

- **Recommended action:** No action.

### F-arch-3: Composition-root swap is minimal and back-compat — only the pool-derived default changed.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/app.ts` line 252
- **Plan reference:** ADR D2; T1.2
- **Evidence:**

  ```ts
  const retriever =
    options.retriever ??
    (options.pool !== undefined
      ? createDispatchingRetriever({ pool: options.pool, embedder })
      : undefined);
  ```
  Wiring stays at the composition root (`buildPipelineDeps`, private to `createApp`). The
  `options.retriever` explicit override is preserved (existing vector-regression test seam intact),
  and the now-dead `createVectorRetriever` import was removed (no dead import — clean per
  code-quality D1). Boundary direction unchanged (interface → lib contract).

- **Recommended action:** No action.

### F-arch-4: 501 gate removed and req.strategy threaded — handler remains dumb (no routing leaked in).

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 201
- **Plan reference:** ADR D3; T1.2
- **Evidence:**

  ```ts
  const scored = await retriever.retrieve({
    query: req.query,
    top_k: req.top_k,
    strategy: req.strategy,   // was hardcoded 'vector'
    ...
  });
  ```
  The `if (req.strategy !== 'vector') return 501` block and the OpenAPI `501` response entry were
  both deleted. Routing was NOT pushed into the handler (ADR D1 alternative (c) correctly
  rejected) — the handler still calls a single `Retriever.retrieve(...)`. SRP preserved at the
  interface layer; stale-contract 501 removed from the public spec.

- **Recommended action:** No action.

### F-arch-5: Naming + module hygiene clean — kebab-case file, camelCase factory, no any, no console, ESM.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 1
- **Plan reference:** architecture.md naming + no-any/no-console
- **Evidence:**

  File `retriever-selection.ts` (kebab-case), export `createDispatchingRetriever` (camelCase),
  interface `RetrieverSelectionOptions` (PascalCase). `git diff ... -- packages/api/src/**`
  yields zero `any` and zero `console.` hits. Imports use ESM `.js` extensions
  (`./providers/retriever-selection.js`). 61 LoC — well under the 500 budget.

- **Recommended action:** No action.

### F-arch-6: overrides? seam is a justified DIP injection point, not premature abstraction.

- **Found by:** review-r4-api-hybrid-retrieval-architecture
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 25
- **Plan reference:** ADR D2 (overrides? test seam)
- **Evidence:**

  ```ts
  readonly overrides?: Partial<Record<RetrievalStrategy, Retriever>>;
  ```
  The seam has a concrete second consumer NOW (the unit test injects spy sub-retrievers to prove
  routing without a real pool), so it is not a YAGNI/premature-abstraction violation
  (architecture.md § 6). It also keeps the unit test at the top of the pyramid (pure routing) while
  integration proves real SQL — correct test layering.

- **Recommended action:** No action.

### F-dom-2: Pre-existing (NOT introduced by this slice): the OpenAPI request body schema types `strategy: oz.string().optional()` and `filter: oz.record(oz.unknown())` rather than the actual strict enum (RetrievalStrategySchema) and MetadataFilterSchema the live handler enforces. With keyword/hybrid now real, the spec advertising a free-form `strategy: string` slightly under-documents the enum to consumers. The 501-removal itself is complete and correct; this is a noted opportunity, not a regression.

- **Found by:** review-r4-api-hybrid-retrieval-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 134
- **Plan reference:** ADR D3 — drop the 501 OpenAPI response; r4-api-openapi-public register-only
- **Domain anchor:** domain-api-design.md § api-design — endpoint shapes match the OpenAPI contract section
- **Evidence:**

  ```ts
  // retrievals.ts:134 — request body strategy/filter are loosely typed in the spec
  request: { body: { content: { 'application/json': { schema: oz.object({
    query: oz.string(), strategy: oz.string().optional(),
    top_k: oz.number().optional(), filter: oz.record(oz.unknown()).optional(),
    collection_id: oz.string() }) } } } },
  ```

- **Recommended action:** Optional follow-up: tighten the OpenAPI request schema strategy to an enum (vector|keyword|hybrid) so the public contract advertises the now-supported values. Out of scope for this slice (it predates it); INFO only.

### F-wire-1: Static check_wiring.py reports pillar (b) FAIL for createDispatchingRetriever ("No tests/integration/ directory found") — a tooling false-negative, not a real wiring gap. The script hardcodes a repo-root tests/integration/ path, but this is a pnpm monorepo where integration tests live at packages/api/tests/integration/. The /implement validation report likewise shows wiring_triad=SKIP for the same path-assumption reason.

- **Found by:** review-r4-api-hybrid-retrieval-wiring
- **File:** `.claude/skills/implement/scripts/check_wiring.py`
- **Plan reference:** cycle-implement § Wiring triad — pillar (b) integration test
- **Evidence:**

  check_wiring.py --symbol createDispatchingRetriever:
    pillar a_static_caller: PASS (1 caller: packages/api/src/server/app.ts)
    pillar b_integration_test: FAIL "No tests/integration/ directory found in project"
  Reality: packages/api/tests/integration/retrievals-strategies.integration.test.ts
  EXISTS and drives the dispatcher end-to-end via createApp + app.request
  across all 3 strategies (manually verified above).

- **Recommended action:** No code change required for this slice. Pillar (b) is genuinely satisfied by manual inspection. OPTIONAL backlog: teach check_wiring.py to discover monorepo package-level tests/integration/ dirs so the static gate stops false-negativing on this layout (would have turned the SKIP/FAIL into PASS).

### F-wire-2: RetrieverSelectionOptions is exported but consumed only as a parameter type of createDispatchingRetriever in the same module (not re-exported via a public index and not imported elsewhere). This is the normal idiom for an exported options interface paired with its factory; not dead code, but worth noting it has no cross-module consumer today.

- **Found by:** review-r4-api-hybrid-retrieval-wiring
- **File:** `packages/api/src/server/providers/retriever-selection.ts` line 27
- **Plan reference:** T1.1 — RetrieverSelectionOptions export
- **Evidence:**

  grep RetrieverSelectionOptions packages/api → only the definition +
  its use in createDispatchingRetriever's signature in retriever-selection.ts.

- **Recommended action:** Keep as-is. Exporting the options type alongside the factory is the established embedder-selection.ts / llm-provider-selection.ts pattern in this codebase and aids future direct callers. No action.


## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-hybrid-retrieval-2026-06-22/review-r4-api-hybrid-retrieval-architecture.md`
- `.claude/agents/review-r4-api-hybrid-retrieval-2026-06-22/review-r4-api-hybrid-retrieval-cross-validation.md`
- `.claude/agents/review-r4-api-hybrid-retrieval-2026-06-22/review-r4-api-hybrid-retrieval-domain-api-design.md`
- `.claude/agents/review-r4-api-hybrid-retrieval-2026-06-22/tests.md`
- `.claude/agents/review-r4-api-hybrid-retrieval-2026-06-22/review-r4-api-hybrid-retrieval-wiring.md`
