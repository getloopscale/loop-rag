# /review consolidated report — r1-5-pipeline-orchestrator

**Plan:** `.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md` v1.1 (SHIPPABLE_WITH_CAVEATS 73.6, attested SHA256 `4b275183…`)
**Run completed:** 2026-06-04
**Diff base:** `6689857` (attestation) → `d5d7a27` (HEAD on `develop`); 16 commits shipping 13/13 plan tasks
**Reviewers spawned:** 7 (4 baseline + 3 domain)
**Verdict:** **NEEDS_FIXES** (1 CRITICAL + 4 distinct MAJORs after dedup)

Per [`cycle-review.md` § Hard gates](.claude/rules/cycle-review.md): CRITICAL findings cannot merge without explicit ADR-style dismissal. **Merge to release branch is BLOCKED until F-arch-1 is resolved.**

> Note: `consolidate_findings.py` reported READY_TO_MERGE because 3 of the 7 YAML findings files had local YAML-syntax errors (unquoted colons + backticks in lists) that caused the script to silently skip them — including the file carrying F-arch-1. The verdict and tallies below were rebuilt by hand from the same agent files. The script bug is recorded as a follow-up (see § Process drift).

## Agent verdict matrix

| Role | Agent verdict | Findings tally | Load-bearing |
|---|---|---|---|
| architecture | NEEDS_FIXES | 0 / 1 / 2 / 5 / 8 | F-arch-1 CRITICAL, F-arch-2 + F-arch-11 MAJOR |
| tests | READY w/ MAJOR drift | 0 / 0 / 2 / 3 / 3 | F-tests-1 + F-tests-2 MAJOR |
| wiring | READY_TO_MERGE | 0 / 0 / 0 / 0 / 1 | (clean) |
| cross-validation | NEEDS_FIXES | 0 / 0 / 1 / 2 / 1 | F-xval-1 MAJOR (dupe of F-tests-1+2) |
| domain-pipeline | NEEDS_FIXES | 0 / 0 / 2 / 2 / 4 | F-dom-1 + F-dom-2 MAJOR |
| domain-core | PASS | 0 / 0 / 0 / 0 / 5 | (clean) |
| domain-embedder | PASS | 0 / 0 / 0 / 0 / 5 | (clean) |

Tally legend: BLOCKER / CRITICAL / MAJOR / MINOR / INFO

## Aggregate after dedup

| Severity | Count | Stable IDs |
|---|---|---|
| BLOCKER | **0** | — |
| CRITICAL | **1** | F-arch-1 |
| MAJOR | **4** | F-arch-2 (=F-dom-4) · F-arch-11 · F-dom-1 · F-tests-1+2 (=F-xval-1) |
| MINOR | **10** | F-arch-3 · F-arch-4 · F-arch-5 (=F-xval-2) · F-arch-8 · F-arch-13 · F-dom-3 · F-tests-3 · F-tests-4 · F-tests-5 · F-xval-3 |
| INFO | **22** | (positive confirmations across all 7 agents) |

## CRITICAL — MUST resolve before merge

### F-arch-1 — Embedding metadata `provider` and `model` hardcoded to literal `'stub'` / `'pipeline'`

- **Severity:** CRITICAL
- **Agents flagging:** architecture (F-arch-1) + domain-pipeline (F-dom-2 cross-classifies as MAJOR)
- **File:** `src/pipeline/ingest.ts:65-76`
- **Plan ref:** T3.2 Deep Dive + R0.2 schema unique index `(chunk_id, provider, model)` + R1.3 `ChunkedEmbeddingMeta` (`src/embedders/types.ts:48-60`)
- **Evidence:**
  ```ts
  await client.query(
    `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector)
     VALUES ($1, $2, $3, $4, $5, $6::vector)`,
    [
      embeddingId,
      chunkId,
      'stub',        // hardcoded regardless of injected Embedder
      'pipeline',    // hardcoded regardless of injected Embedder
      vector.length,
      `[${vector.join(',')}]`,
    ],
  );
  ```
- **Why it is CRITICAL:**
  1. R1.3 explicitly defined `ChunkedEmbeddingMeta { provider: 'stub' | 'openai'; model: string; dimensions: number }` and documented “R1.5 pipeline orchestrator zips ChunkedFragment + ChunkedEmbedding into a persisted embeddings row”. R1.5 ignores that contract — calls `embedBatch(texts) → number[][]` which discards metadata.
  2. A consumer wiring `createOpenAIEmbedder` will silently persist rows with `provider='stub'`, `model='pipeline'`. The R0.2 unique constraint `(chunk_id, provider, model)` will deduplicate across provider switches incorrectly; R2.1 hybrid retrieval that filters by `provider/model` is broken from day 1; observability/telemetry is misleading.
  3. Violates Inquebrável Rule 3 (extreme honesty at the data layer).
- **Recommended action — pick ONE:**
  - **(a) Interface extension:** Add `Embedder.provider: 'stub' | 'openai' | …` and `Embedder.model: string` as required interface properties. `src/pipeline/ingest.ts` reads `deps.embedder.provider` / `deps.embedder.model` and threads them into INSERT. This is a small R1.3 contract change rippling to 2 factories (stub + openai). Preferred — minimal surface change, immediate fix.
  - **(b) Per-call return shape:** Promote `Embedder.embedBatch` to return `ChunkedEmbedding[]` (or add `embedBatchWithMeta`). Aligns with R1.3 `ChunkedEmbeddingMeta` stated intent. Bigger change; touches every existing Embedder consumer.
  - **(c) ADR-DEFER:** Document the limitation in a new ADR (D6) with a sunset date ≤ 30 days. Honestly mark R1.5 embeddings rows as “provider=stub label is provisional; will be corrected in R1.5.x interface bump.” Acceptable ONLY if a follow-up slice is committed. NOT recommended — schema honesty defect ships into production.

**Per [`cycle-review.md` § Hard gates rule 3](.claude/rules/cycle-review.md): merge MUST NOT proceed until this CRITICAL is resolved.** Either path (a) / (b) / (c) restores the contract; choosing path (c) requires an explicit ADR with sunset date in the plan.

## MAJOR — surface to human; fix OR explicit WITH_CAVEATS in PR

### F-arch-2 / F-dom-4 — `DEFAULT_COLLECTION_ID = 'col_default'` magic literal will FK-fail

- **File:** `src/pipeline/ingest.ts:80`
- **Issue:** literal sentinel does NOT conform to R0.1 `IdSchema('col')` shape (`col_` + 24-char cuid2) and no code in this slice ensures the row exists. The integration test e2e uses `setupCleanDb` which truncates the `collections` table; in production, every ingest without explicit `collection_id` would FAIL the FK constraint — defeating EC-1’s fail-fast intent with a raw pgvector error.
- **Recommended action:** make `IngestInput.collection_id` REQUIRED (fail-fast Rule 8) OR auto-INSERT the default collection row within the same transaction. Option (a) preferred per Rule 11 YAGNI.

### F-arch-11 — `as never` double-casts defeat Loader/Chunker DIP type safety

- **File:** `src/pipeline/ingest.ts:107-114`
- **Issue:** `deps.loader.load(input.source as never)` and `deps.chunker.chunk(loaded as AsyncIterable<never>)` bypass the generic `TIn` parameter on Loader and the input shape on Chunker. `PipelineDeps.loader: Loader<unknown>` already widens to `unknown`; `as never` is worse than `unknown` because `never` accepts nothing structurally. Silences typechecker without enforcing runtime validation.
- **Recommended action:** thread the generic `TIn` through `PipelineDeps<TIn>` for compile-time checks OR document that `source` is `unknown` by contract and rely on the concrete loader’s runtime validation. Drop the `as never` cast.

### F-dom-1 — `ingest.ts` catch wraps Loader/Chunker/Embedder errors, breaking parity with `query.ts` + `answer.ts`

- **File:** `src/pipeline/ingest.ts:173-180`
- **Issue:** the catch only unwraps `PipelineError`, but query.ts unwraps `RetrieverError` and answer.ts unwraps `LlmProviderError` + `PipelineError`. Callers lose the ability to discriminate (loader-fail vs chunker-fail vs pgvector-reject). Inconsistent with the JSDoc contract on `PipelineError` and Inquebrável Rule 8.
- **Recommended action:**
  ```ts
  if (e instanceof PipelineError) throw e;
  if (e instanceof Error && (e.name === 'LoaderError' || e.name === 'ChunkerError' || e.name === 'EmbedderError')) throw e;
  throw new PipelineError('ingest pipeline failed', e, { docId, sourceUri });
  ```

### F-tests-1 + F-tests-2 + F-xval-1 — Two plan-declared integration test files never created

- **Files declared in plan but absent:**
  - `tests/integration/llm-providers/openai-llm-provider.test.ts` (plan line 90)
  - `tests/integration/llm-providers/stub-llm-provider.test.ts` (plan line 89)
- **Filesystem reality:** `tests/integration/llm-providers/` directory exists but is **empty** (no files).
- **Plan refs:** T1.2 + T1.3 NEW integration tests sub-table + Coverage Matrix row #28 (EC-8 absorbed)
- **Mitigation observed:** unit-test equivalents exist at `src/llm-providers/__tests__/{stub,openai}-llm-provider.test.ts` (6 + 12 tests respectively) and pipeline e2e at `tests/integration/pipeline/e2e.test.ts` exercises the stub provider end-to-end (scenario “stub LLM determinism: 3 consecutive answer() runs identical”). The openai SDK auth path is already validated by R1.3 embedder live-smoke at `tests/integration/embedders/openai-embedder.test.ts`.
- **JSDoc dangling reference:** `src/llm-providers/openai-llm-provider.ts:24-25` references the absent integration test path.
- **Recommended action — pick ONE:**
  - **(a)** Create the two integration test files per plan (preferred for the “openai-llm-provider live smoke” row given the plan’s explicit EC-8 declaration). Bumps integration count from 6 to 8.
  - **(b)** Amend plan v1.1 → v1.2 with an ADR-DEFER row consolidating the deferral rationale (unit tests + R1.3 live smoke cover the surface), and **remove the dangling JSDoc reference** in `openai-llm-provider.ts:24-25`. Update CHANGELOG `[Unreleased]` accordingly.

## MINOR — log; merge can proceed after CRITICAL/MAJOR resolved

| ID | Summary | File:line |
|---|---|---|
| F-arch-3 | `EMBEDDINGS_DIM` imported from impl file (`vector-retriever.js`) not from `index.js` barrel — cross-domain leakage of internal | `src/pipeline/ingest.ts:23` |
| F-arch-4 | `ingestImpl` exposes unused 3rd `pool` parameter never reached from public factory — KISS + YAGNI | `src/pipeline/ingest.ts:82-86` |
| F-arch-5 / F-xval-2 | Citation regex `[a-z0-9_]{7,8}` accepts `_` but cuid2 alphabet is `[a-z0-9]` — silent literal drift (no behavioral impact today) | `src/pipeline/_internal/citations.ts:42` |
| F-arch-8 | `(new OpenAI(…) as unknown as OpenAIChatClient)` double-cast hides DIP narrowing | `src/llm-providers/openai-llm-provider.ts:92-96` |
| F-arch-13 | Hardcoded `'completed'` status + `.name === 'PipelineError'/'LlmProviderError'` string compare (vs `instanceof`) — typo-prone across module boundaries | `src/pipeline/answer.ts:55,68` |
| F-dom-3 | Misleading JSDoc on citations.ts case-preservation lookup — cuid2 invariant makes second lookup dead defensive branch | `src/pipeline/_internal/citations.ts:69-75` |
| F-tests-3 | Q7 error hierarchy partially tested — AuthenticationError + ConnectionError + LengthFinishReason absent (only RateLimit named) | `src/llm-providers/__tests__/openai-llm-provider.test.ts:102-114` |
| F-tests-4 | `generate_consumes_execute_with_backoff` test from plan TDD absent — only import is exercised | `src/llm-providers/__tests__/openai-llm-provider.test.ts` |
| F-tests-5 | Scratch-pad dead variables `c1,c2,c1b,c2b` in EC-3 collision test silenced via `void [...]` instead of removed | `src/pipeline/__tests__/citations.test.ts:43-52` |
| F-xval-3 | Retroactive implement-validate skips inventory conflates “skipped” with “not created” | `.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-implement-validate-2026-06-04.md` |

## Cross-validation summary (line-by-line plan vs implementation)

- **Plan tasks:** 13
- **Fully implemented:** 12 (T1.1, T1.3, T1.4, T2.1, T2.2, T3.1, T3.2*, T3.3, T3.4, T3.5, T4.1, T5.1, T6.1) — * T3.2 carries the F-arch-1 CRITICAL
- **Partially implemented:** 1 (T1.2 — unit tests landed in `src/llm-providers/__tests__/` instead of declared `tests/integration/llm-providers/`)
- **Missing:** 0
- **Diverged:** 0 (no scope creep, no untracked refactors; plan was frozen 11 min before the first /implement commit — no drift in the plan itself)
- **5 ADRs:** all 5 (D1 orchestrator shape, D2 LlmProvider DIP, D3 marker citations, D4 zero new deps, D5 cross-domain `_internal/`) honored in code
- **Goal SMART:** 3/3 assertions satisfied; metric `e2e_assertions_passing = 3` validated deterministically in 3 consecutive runs
- **9 ECs from edge-case-plan v1.1:** 7 fully covered (EC-1 to EC-6 + EC-9), 2 PARTIAL (EC-7 reframed as “consumer dedups”; EC-8 missing dedicated integration file per F-tests-1/2)
- **R0.1 contract layer (`src/core/`):** zero diff confirmed
- **2 NEW `package.json#exports` subpaths:** `./llm-providers` + `./pipeline` both declared and resolve

## Edge-case coverage analysis

The `edge_case_coverage.py` script reported `coverage_ratio = 0.07` (2 covered / 29 “edge case-like items” extracted). This is a script artifact — the heuristic extracts ALL `[ ]` checkboxes from the plan (DoD items, ADR alternatives rejected, task summaries) as candidates. The 9 real ECs are tracked separately via the per-agent EC table in `findings/tests.yml` and the cross-validation EC ledger. **Real EC coverage: 7/9 FULL, 2/9 PARTIAL (EC-7 reframed; EC-8 unmet integration file) — actual ratio 0.78–0.89 depending on PARTIAL weighting.**

## Quality gates (Step 5 — tighter thresholds than `/implement`)

| Gate | Result | Threshold |
|---|---|---|
| `npm test` (contract) | **280 passed / 37 files / 0 type errors** | 100% PASS required |
| `npm run lint` | **0 errors / 0 warnings** | 0 errors AND 0 warnings (tighter than `/implement` default) |
| `npm run typecheck` | **0 errors** | 0 errors |
| `npm run test:integration` | **228 passed / 4 skipped / 31 files** | 4 skips inventoried (env-gated OpenAI, pre-existing carry-over) |
| Wiring triad pillar (a) static caller | **14/14** | non-negotiable |
| Wiring triad pillar (b) integration test | **13/14** (createOpenAILlmProvider env-gated ADR-defer per EC-8) | non-negotiable OR ADR-DEFER |
| Wiring triad pillar (c) runtime metric | **BEHAVIORAL** (dogfood gate metric=3 in 3 deterministic runs) | metric observed non-zero |
| Coverage on critical paths | **100%** on R1.5 critical path (pipeline e2e exercises ingest+query+answer end-to-end) | 100% target |
| R0.1 contract layer `src/core/` | **zero diff** vs pre-slice | no contract mutation |

## Regression validation (prior dogfood gates) — STILL PASS

- `loaded_chunks_count = 4` (R1.1) — STILL PASS
- `chunks_within_token_budget = 1.0` (R1.2) — STILL PASS
- `embeddings_determinism_and_separation = 1` (R1.3) — STILL PASS
- `retrievers_hardening_gates_passed = 8` (R1.4.x) — STILL PASS
- `review_caveats_absorbed = 10` (R1.4.x.1) — STILL PASS
- `hnsw_test_robustness_passed = 5` (R1.4.x.2) — STILL PASS

Zero regressions in upstream slice gates.

## Process drift surfaced during /review

1. **YAML parse failures in 3 of 7 findings files (architecture, tests, domain-pipeline).** Agents wrote values with unquoted colons (e.g., `plan_ref: T3.2 — IngestInput.collection_id?: string`) and backticks in list items. `yaml.safe_load` raised; `consolidate_findings.py` silently swallowed and missed the CRITICAL F-arch-1. **Recommended follow-up:** strengthen the agent .md templates to wrap `plan_ref`/`summary`/`evidence` lines in `"..."` or `|` block scalars; add an upstream YAML lint step in `consolidate_findings.py` that fails loudly on parse error instead of skipping.
2. **`edge_case_coverage.py` over-extracts plan items as edge cases.** Heuristic catches all `[ ]` bullets plus ADR alternatives. The headline 0.07 ratio is misleading and may auto-trigger NEEDS_DEEPER verdict downstream. **Recommended follow-up:** narrow extraction to bullets under explicit `## Edge Cases` / `### Deep Dives` headings only.

Neither drift affects the plan or implementation correctness — only the review tooling itself.

## Spawned agents (audit trail)

- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/architecture.md` + `findings/architecture.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/tests.md` + `findings/tests.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/wiring.md` + `findings/wiring.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/cross-validation.md` + `findings/cross-validation.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/domain-pipeline.md` + `findings/domain-pipeline.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/domain-core.md` + `findings/domain-core.yml`
- `.claude/agents/review-r1-5-pipeline-orchestrator-2026-06-04/domain-embedder.md` + `findings/domain-embedder.yml`

Paired knowledge skills generated under `.claude/skills/review-r1-5-pipeline-orchestrator-{role}-knowledge/` (audit-trail-rotation 30-day grace period).

## Handoff decision

**Verdict: NEEDS_FIXES** — cycle MUST loop back to `cycle-implement` to resolve F-arch-1 (CRITICAL) OR a new ADR dismissing it must be added to plan v1.1 → v1.2 with explicit sunset.

The 4 MAJOR findings are surfaceable to human review for triage:
- **F-arch-2** + **F-arch-11** + **F-dom-1**: small targeted fixes (≤15 LoC each); recommend including in the same recovery slice as F-arch-1
- **F-tests-1+2/F-xval-1**: either create the 2 declared integration test files OR amend the plan with ADR-DEFER + remove dangling JSDoc reference at `openai-llm-provider.ts:24-25`

Recommended path: open a small follow-up slice `r1-5-x-pipeline-review-caveats` (mirrors R1.4.x.1 review-caveats-cleanup precedent), address F-arch-1 + the 4 MAJORs in one atomic cycle-implement run, re-invoke `/review` to confirm clean state, then proceed to PR `develop → main` + tag `v0.0.0-rc.8` + archive plan.

Once F-arch-1 is resolved (fix OR documented ADR-DEFER):
- The 10 MINORs may be tracked in `[Unreleased]` `Changed` notes for cleanup in a future slice (none are merge-blocking).
- The 22 INFOs are positive confirmations and require no action.
