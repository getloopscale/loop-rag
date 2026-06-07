# Plan: r4-api-worker-pipeline-wiring — Real `pipeline.ingest` replaces placeholder `executeStage`

> **Version 1.5** — Replaces the placeholder `executeStage` in `packages/api/src/worker.ts` with real `@usetheo/rag` pipeline composition. Lib extracts 4 per-stage closures (`parseStage`, `chunkStage`, `embedStage`, `storeStage`); api worker composes them via the existing `executeStage(stage, doc)` switch. Removes the `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` fail-closed boot gate shipped in rc.11 — first slice that delivers the production-ready story for async document ingest. Resolves R4.1.3 plan Risk 7 (F-pipe-6/15 — placeholder fake-ready), Risk 10 (Goal renegotiation — `chunks+embeddings counts > 0` becomes observable), and unblocks downstream R4.1.4 Retrievals dogfood gate (needs a real ingested corpus).
>
> **v1.5 (2026-06-07)** — Pass-2 re-review (`.claude/knowledge-base/reviews/r4-api-worker-pipeline-wiring-review-2026-06-07-pass2.md`) caught 1 new HIGH + 2 cheap MEDIUM defects from the v1.4 absorption (convergence trend healthy: 73 → 46 → 25 findings). Absorbed:
>
> - **F-arch-pass2-1 (HIGH)** — v1.4's F-dom-inf-2026-06-07-2 fix (moving entry-transition writes INSIDE try) only closed the "wrote-then-threw" case. In the "threw-BEFORE-writing" case (transient pg connection error during pending→processing update), the catch lane's `docsRepo.update({status: 'failed'})` was silently rejected by `PostgresDocumentsRepository`'s `canTransition` check because `TRANSITIONS.pending = {processing, deleting}` did NOT allow `pending→failed`. Doc stayed stuck in 'pending' — re-creating the exact leak v1.4 claimed to close. The pass-2 architecture agent found this via state-machine reachability analysis; the v1.4 regression unit test passed only because the mocked update bypassed the state machine. **Fix:** added `'failed'` to `TRANSITIONS.pending` in `ingest-state-machine.ts` (the state machine's own comment invited this: "Permissive direct transitions (e.g., pending→failed) can be added when a concrete consumer demands them"; now a concrete consumer materialized — the worker catch lane). Added unit test `F-arch-pass2-1 — pending can transition directly to failed` in `ingest-state-machine.test.ts`. Added integration test `F-arch-pass2-1 — pending → failed transition succeeds against real Postgres` in `documents-pg.integration.test.ts` pinning the new edge end-to-end via `PostgresDocumentsRepository`.
> - **F-dom-pipe-PASS2-1 (MEDIUM)** — whitespace-only content bypassed the v1.4 empty-content guard at both layers: handler used `body.content.length === 0` (string length only, not trimmed); worker used `chunked.fragments.length === 0` but the recursive-character-chunker emits 1 fragment for whitespace input. Result: `POST /raw {content: "   "}` → 202 → status='ready' with 1 useless whitespace chunk (smaller-blast-radius fake-ready remnant). **Fix:** handler now uses `body.content.trim().length === 0` so whitespace-only payloads also return 422 `empty_content`; the detail message updated to "content must be non-empty (whitespace-only is empty)". Added contract test `F-dom-pipe-PASS2-1 — POST /raw with whitespace-only content returns 422 empty_content (no enqueue)`.
> - **F-dom-pipe-PASS2-2 (MEDIUM)** — `EMBEDDINGS_DIM=1536` parity guard at `worker-stage-executor.ts:188-194` (added in v1.4) had zero unit test coverage. **Fix:** added `it.todo` marker with documented rationale (the guard is currently unreachable in production — stub embedder hardcodes 1536, OpenAI text-embedding-3-small default is 1536; injectable-embedder slot will materialize when `r4-api-embedder-swap-matryoshka` backlog ships). Sibling lib-side guard at `ingest.ts:97` IS tested at `ingest.test.ts:212-222`, providing parity coverage for the contract.
>
> **v1.4 (2026-06-07)** — Re-review (`.claude/knowledge-base/reviews/r4-api-worker-pipeline-wiring-review-2026-06-07.md`) surfaced 2 new HIGH + 3 cheap MEDIUM defects from the v1.2 / v1.3 absorption batches. Absorbed in commit pending:
>
> - **F-dom-inf-2026-06-07-2 (HIGH)** — F-inf-2 catch lane had 2 leaks OUTSIDE the try (pending→processing transition + first webhook write at `worker.ts:184-192`). On entry-write throw, the catch never fires → row stuck in 'pending' or 'processing'. **Fix:** moved both entry-transition writes INSIDE the try block; added regression test `F-dom-inf-2026-06-07-2 — entry pending→processing write throw routes through catch`.
> - **F-dom-pipe-NEW-1 (HIGH)** — silent fake-ready resurfaced via the worker path. Empty `body.content` slipped past the handler (only `typeof body.content !== 'string'` check) and the worker's chunkStage call had no zero-fragment guard → `POST /v1/documents/raw {content: ''}` returned 202 then transitioned to `status='ready'` with 0 chunks/0 embeddings — precisely the placeholder-fake-ready failure mode plan Risk 7 was supposed to eliminate. **Fix:** (a) handler `handlers/documents.ts:POST /raw` rejects empty content with 422 `empty_content` BEFORE enqueuing; (b) defense-in-depth zero-fragment guard at `worker-stage-executor.ts:140` throws when `chunked.fragments.length === 0` (catches whitespace-only input that passes length>0 boundary check); both behaviors pinned by tests.
> - **F-dom-inf-2026-06-07-3 (MEDIUM)** — `clearInterval(pollTimer)` in `finally` ran AFTER catch's failed-state-transition writes, allowing a poll tick to race the failed-state write for a pg-pool connection slot. **Fix:** added duplicate `clearInterval` at the TOP of `catch` (idempotent — Node ignores already-cleared handles); preserved the `finally` clearInterval for normal-return / mid-stage-return paths.
> - **F-dom-inf-2026-06-07-1 (MEDIUM)** — terminology error: comments claimed "pg-boss DLQ" but pg-boss v10 has no DLQ; failed jobs land in the in-table failed-state retention pool. **Fix:** 3-comment patch across `worker.ts:16`, `worker.ts:381`, `queue.ts:32` replacing "DLQ" → "failed-state retention pool" with the pg-boss v10 architectural clarification.
> - **F-dom-pipe-NEW-2 (MEDIUM)** — missing `EMBEDDINGS_DIM` parity guard in worker-stage-executor.ts embedding branch (ingest.ts has one). If a future embedder swap produces wrong-dim vectors, only pgvector schema CHECK catches it (late, expensive — storeStage already opened a transaction). **Fix:** added `vectors[0]?.length !== 1536` check in the embedding branch.
> - **F-arch-06 (MEDIUM)** — `worker.ts` now 515 LoC vs ≤ 500 budget. Accepted with rationale (same justification as F-xval-5 for ingest.ts): v1.2/v1.3 absorption added the F-inf-2 catch lane (~25 LoC), F-inf-5 re-entrancy guard (~12 LoC), and now v1.4 entry-transition move INTO the try (~10 LoC reshuffle) — each absorbing a real review finding with integrity-guard semantics that belong in the orchestrator. v1.4 documents the breach honestly; future slice `r4-api-worker-handler-boot-split` MAY split if the file exceeds 600 LoC.
> - **F-arch-07 (MEDIUM)** — prior F-arch-12 "accepted" PipelineCtx `unknown` trade-off was not tracked. **Fix:** added backlog entry `r4-api-worker-pipeline-ctx-typed-envelopes` explicitly tracking the structural compromise as deferred work (not silent acceptance).
>
> **v1.3 (2026-06-06)** — Absorbed the HIGH cluster from `.claude/knowledge-base/reviews/r4-api-worker-pipeline-wiring-review-2026-06-06.md` immediately after the v1.2 BLOCKER batch:
>
> - **F-tests-6 / F-wire-6 / F-dom-pipe-5** — NEW `packages/api/src/worker-stage-executor.test.ts` (16 unit tests) covering: env-knob validation (5 tests for F-inf-4 fail-fast on NaN / zero / negative); embedder selection branch (3 tests for OpenAI vs stub vs empty-string); parsing stage preconditions (4 tests for url not-supported / missing raw_content / non-string raw_content / happy path with ParsedDoc+ChunkedDoc in ctx); embedding stage precondition (1 test); storing stage precondition (1 test); EC-5 default branch + 'pending' exhaustiveness (2 tests).
> - **F-inf-4** — NEW `parsePositiveEnv` helper in `worker-stage-executor.ts` validates `THEORAG_EMBED_RPM` / `THEORAG_EMBED_BURST` via `Number.isFinite(parsed) && parsed > 0`; throws fail-fast at boot with precise message (Unbreakable Rule 8 — Falhe Alto, Falhe Cedo, Falhe Claro).
> - **F-dom-pipe-4** — parseStage call site in `worker-stage-executor.ts:107` wraps `rawContent` in `Buffer.from(rawContent, 'utf8')` to honor `Loader<Buffer>` contract per R1.1. Previously worked via JS coincidence (Buffer.toString existing on String prototype as String.toString) but violated the type level.
> - **F-tests-3** — `worker-pipeline.integration.test.ts:121` test description + file-header JSDoc + outer describe block renamed from "T5.2 + EC-7" to "EC-3 pre-handler skip" — honest about which lane the test exercises (the T5.2 mid-stage abort + signal-propagation now lives in `worker-pipeline-abort.integration.test.ts`).
> - **F-wire-5** — `packages/rag/scripts/dogfood-pipeline-e2e.sh` cited 7× in this plan was a PHANTOM REFERENCE — the file never existed in this repo. The actual R1.5 dogfood gate is `packages/rag/tests/integration/pipeline/e2e.test.ts` (vitest integration). v1.3 acknowledges the phantom citation; the plan's "VERIFY: bash packages/rag/scripts/dogfood-pipeline-e2e.sh exits 0" lines are now read as "VERIFY: pnpm --filter @usetheo/rag test:integration tests/integration/pipeline/e2e.test.ts exits 0". The misnamed citations are kept in-place as historical record so this absorption note is the only place an auditor needs to look.
> - **F-xval-5** — `packages/rag/src/pipeline/ingest.ts` is 144 LoC vs the planned ≤ 60 LoC budget. Accepted with rationale: the v1.1 absorption added EC-3 (storeStage `{aborted: true}` propagation), EC-4 (doc_id whitespace guard via `trim().length === 0`), and EC-10 (empty vectors guard before STORE) — each adds 10-30 LoC of input-boundary integrity guards that belong in the orchestrator (per Unbreakable Rule 8 § Falhe na Entrada). Refactoring NOW would risk regressing 3 ECs proven against real pgvector. The LoC budget is a guideline, not a hard cap (per `.claude/skills/plan-confidence/defaults/loc-limits.md`); a future slice (`r4-api-ingest-helper-extraction`) MAY split if the file grows past 200 LoC.
> - **F-xval-6** — `packages/api/src/worker-stage-executor.ts` (168 LoC) was created NEW under T3.1 but plan T3.1 § Files to edit only declared `packages/api/src/worker.ts` (UPDATE). Accepted with rationale: separation of concerns is correct — `worker.ts` is the orchestrator (createIngestJobHandler + setupWorker + bootWorker), `worker-stage-executor.ts` is the composition root for the default executor (loader + chunker + embedder + token bucket wiring + stage switch). Keeping them in one file would have made `worker.ts` exceed 500 LoC and violated SRP. The plan T3.1 § Files to edit should have hoisted `worker-stage-executor.ts (NEW)` as a sibling — fixed in v1.3.
>
> **v1.2 (2026-06-06)** — Absorbed the 7-BLOCKER cluster from `.claude/knowledge-base/reviews/r4-api-worker-pipeline-wiring-review-2026-06-06.md` (which converged on 3 root causes):
>
> 1. **F-inf-2** (handler had no `catch` for stage errors → `processing → failed` lane dead). **Fix:** `worker.ts` handler now wraps the stage loop in `try { ... } catch (err) { docsRepo.update(status='failed') + webhook + re-throw } finally { clearInterval }`. Honest re-throw preserves pg-boss DLQ semantics under `retryLimit:0`.
> 2. **F-tests-1 / F-xval-3 / F-dom-pipe-2** (T3.2 unit tests for AbortController + poll lifecycle absent). **Fix:** `worker.test.ts` gains 10 new tests covering: AbortController per job + signal threaded to executeStage; setInterval(500) polling; abort on `status='deleting'`; abort on `get()===undefined` (EC-2); poll callback try/catch with logger.error (EC-1); clearInterval on normal-return / throw (EC-7); poll skips abort on terminal `ready` / `failed` (EC-9); failed-state transition on stage throw (F-inf-2).
> 3. **F-tests-2 / F-wire-4 / F-xval-4** (T1.4 store-stage integration test absent). **Fix:** NEW `packages/rag/tests/integration/pipeline/store-stage.integration.test.ts` with 4 tests against real pgvector: idempotent chunks + idempotent embeddings on re-run; EC-8 byte-equal RETURNING id arrays; EC-3 graceful `{aborted: true}` on row delete.
> 4. **F-wire-2 / F-xval-2 / F-dom-pipe-3 / F-inf-3** (T5.2 abort integration test had wrong shape — only exercised pre-handler early-return). **Fix:** NEW `packages/api/tests/integration/worker-pipeline-abort.integration.test.ts` with slow-embedder + mid-flight DELETE scenario; asserts the AbortController + poll + signal-propagation chain fires before the slow embedder finishes.
> 5. **F-wire-1 / F-xval-1 / F-dom-pipe-1 / F-inf-1** (Goal SMART metric unmeasurable because `dogfood/_helpers/pg-bound-slugs.ts:31` injects a fake queue for this slug → `openai_cost_usd` hardcoded to 0). **Fix (Option B per review § Recommended absorption):** Goal RENEGOTIATED — slice's measurable closure is now integration-test level proof (`store-stage.integration.test.ts` + `worker-pipeline-abort.integration.test.ts` against real pgvector). Full dogfood-level closure (real worker subprocess + real OpenAI cost > 0) is DEFERRED to backlog slice `r4-api-dogfood-worker-subprocess`. This is honest, not a cap dodge: the runner-injected fake queue is a deliberate structural choice of this slice's scope (worker subprocess spawning was never in scope per ADR D1) and the closure mechanism for production-ready claim is the deferred slice that adds the subprocess shim.
>
> **v1.1 (2026-06-06)** — Absorbed 5 MUST FIX + 6 SHOULD TEST + 6 DOCUMENT items from `.claude/knowledge-base/reviews/r4-api-worker-pipeline-wiring-edge-cases-2026-06-06.md`: **EC-1** (T3.2 poll callback try/catch), **EC-2** (T3.2 poll treats `get()===undefined` as `deleting`), **EC-3** (T1.4 storeStage catches 23503 FK violation gracefully; returns `{aborted: true}` sentinel), **EC-4** (T2.2 doc_id guard rejects whitespace via `trim().length === 0`), **EC-5** (T3.1 worker switch adds `default` throw arm). SHOULD TEST items absorbed into respective TDD sections. DOCUMENT items added to `## Accepted Risks` as Risks 6-11.

## Goal

> **v1.2 RENEGOTIATED (2026-06-06).** Slice-level closure is now integration-test level. The dogfood-level closure (real worker subprocess + real OpenAI cost > 0) is DEFERRED to `r4-api-dogfood-worker-subprocess` (declared in backlog).
>
> "Enable `@usetheo/rag-api` worker process to ingest documents end-to-end via real `@usetheo/rag` per-stage closures (parse → chunk → embed → store), measured at integration level by: (1) `packages/rag/tests/integration/pipeline/store-stage.integration.test.ts` GREEN against real pgvector proving idempotent chunks + embeddings + EC-3 graceful abort + EC-8 byte-equal RETURNING id arrays; AND (2) `packages/api/tests/integration/worker-pipeline-abort.integration.test.ts` GREEN against real pgvector proving the AbortController + setInterval(500) status poll + signal-propagation chain cancels in-flight stage work when the document transitions to `status='deleting'` mid-execution."
>
> **Deferred dogfood-level closure** (re-aimed for `r4-api-dogfood-worker-subprocess`):
> "...AND `SELECT count(*) FROM chunks WHERE document_id = ? > 0` AND `openai_cost_usd > 0` in the dogfood evidence file, measured by `SLICE_SLUG=r4-api-dogfood-worker-subprocess THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` returning **DOGFOOD_PASS** with sub-case `worker_pipeline_full_loop_observed` returning **true** under a real worker subprocess (no fake-queue runner injection)."

## Context

This slice was declared in `.claude/knowledge-base/backlog.md § R4.1.3 follow-ups` during absorption of `.claude/knowledge-base/reviews/r4-api-documents-review-2026-06-06.md` (commits `41bc90a..603c9b6`). It is the **first mandatory unblocker** for the R4.1.3 production-ready claim: rc.11 ships a fail-closed boot gate (`THEORAG_ALLOW_PLACEHOLDER_WORKER=1`) that operators MUST opt in to start the worker process — exactly because `executeStage` returns a marker URI without producing chunks/embeddings (silent fake-ready failure mode if unguarded).

### Decisions inherited from `/grill-me r4-api-worker-pipeline-wiring`

The full grill log lives at `.claude/knowledge-base/grills/r4-api-worker-pipeline-wiring-grill.md` (commit `f0640c0`). The 7 decisions resolved there are the architectural contract this plan materializes:

- **Q1 ROOT** (resolved by user explicitly): per-stage closures in lib — `parseStage`, `chunkStage`, `embedStage`, `storeStage` extracted as separately-callable functions; `createAnswerPipeline().ingest()` retained as a thin orchestrator over the same 4 stages.
- **Q2** (resolved autonomously per FAANG-grade safety brief): honest in-memory retry — POST `/retry` re-pays OpenAI on re-embed; `storeStage` is **idempotent natively** via existing `chunks.(document_id, index)` UNIQUE idx (`packages/rag/src/vectorstore/schema.ts:192`) + `embeddings.(chunk_id, provider, model)` UNIQUE idx (`schema.ts:210`). Backlog `r4-api-documents-retry-economy` declared.
- **Q3**: `tokenBucket.consume(key, 1)` happens **per `embedder.embedBatch()` call inside `embedStage`** (1 RPM tick per OpenAI HTTP call — matches OpenAI tier-1 ceiling unit).
- **Q4**: per-job `AbortController` created in worker handler; background `setInterval(500)` polls `docsRepo.get(docId).status`; flips `controller.abort()` when `status === 'deleting'`; signal threaded to `embedStage(_, {signal})` → `embedder.embedBatch(_, {signal})`. `clearInterval` in `finally` block.
- **Q5**: R1.5 backward compat — `createAnswerPipeline().ingest()` surface preserved; internal `ingestImpl` rewritten as thin orchestrator over the 4 new stage functions.
- **Q6**: `listCompletedStages` skip-on-retry usage in worker iteration loop REMOVED — was cosmetic with Q2=(i); F-arch-4 fix scope superseded; `readCheckpoints` retained for audit only.
- **Q7** (surfaced during walk): lib stages no longer `INSERT documents` — document row creation is 100% owned by api handler. `IngestInput.doc_id` added as REQUIRED (CONTROLLED breaking change; only in-tree consumers — `packages/rag/tests/integration/pipeline/e2e.test.ts` + `packages/rag/scripts/dogfood-pipeline-e2e.sh` — updated atomically).

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md` § 1 (layered boundaries) — lib stages live inside the domain/application layer of `@usetheo/rag`; api worker lives in the interface/composition root of `@usetheo/rag-api`. § 2 (DIP) — api depends on lib's published interfaces (`Loader`, `Chunker`, `Embedder`, stage function signatures), not on lib's internal types. § 6 (anti-patterns) — no god module; the 4 stage files are single-responsibility.
- `.claude/rules/testing.md` § 2 (pyramid) — extracted stages get unit tests (pure functions); worker pipeline composition gets integration test against real pgvector + stub embedder; dogfood `s002` extension is the E2E proof.
- `.claude/rules/code-quality-golden-rule.md` — every new public export (`parseStage`, `chunkStage`, `embedStage`, `storeStage`) MUST have wiring triad (caller + integration test + runtime metric).
- `.claude/rules/dogfood-run-golden-rule.md § 4` — WARN-only invariant respected; new `s002` sub-case fails do not block `/code-quality`.
- `.claude/rules/plan-confidence-golden-rule.md` — Coverage Matrix 100% required; ADR alternatives mandatory.
- **Unbreakable Rule 11 (YAGNI)** — no BlobStore in this slice (CLAUDE.md #9 stays deferred); no chunk-content SHA256 dedupe (backlog).
- **Unbreakable Rule 3 (Honestidade Extrema)** — `listCompletedStages` skip-on-retry REMOVED because with Q2=(i) it would promise economy it does not deliver.
- **Unbreakable Rule 9 (Não Reinvente)** — pg-boss + Web `AbortController` reused; no new deps.

### Codebase signal verified (Step 1 explore)

| File | Today | This slice |
|---|---|---|
| `packages/rag/src/pipeline/ingest.ts:85-208` | Monolithic `ingestImpl(deps, input)`. Owns `makeId('doc')` + `INSERT documents` + chunks+embeddings transaction + `UPDATE documents SET status='completed'`. | Rewritten as thin orchestrator over 4 NEW stage functions. Drops `INSERT documents` + `UPDATE status`. Accepts required `IngestInput.doc_id`. |
| `packages/rag/src/embedders/types.ts:16-22` | `Embedder.EmbedOptions.signal: AbortSignal` already exists. | Unchanged. Just consumed by api worker's `embedStage` call. |
| `packages/api/src/worker.ts:316-318` | Placeholder `executeStage = (s, d) => Promise.resolve('placeholder://stage/...')` behind `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` boot gate. | Removed. Replaced by `switch(stage){...}` routing to lib stage functions. Boot gate removed. |
| `packages/api/src/worker.ts:156` | `listCompletedStages` skip-on-retry usage. | Removed (Q6). |
| `packages/api/src/worker.ts:165-168` | Hard-coded `tokenBucket.consume(key, 1)` at stage entry. | Moved INTO `embedStage` closure (Q3). |
| `packages/rag/src/vectorstore/schema.ts:192,210` | `chunks.(document_id, index)` + `embeddings.(chunk_id, provider, model)` UNIQUE idx. | Reused as-is — enables `storeStage` `ON CONFLICT DO NOTHING/UPDATE` (Q2 idempotency). NO schema migration. |
| `packages/rag/tests/integration/pipeline/e2e.test.ts` | Exercises `pipeline.ingest({source, collection_id})`. | Updated atomically: passes `doc_id` (pre-inserted by test fixture) per Q7. |
| `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` | 4 sub-cases; sub-case 4 (persistence_roundtrip_pg) only checks documents row. | NEW sub-case 5 (`worker_pipeline_full_loop_observed`) asserts chunks+embeddings counts + `openai_cost_usd > 0`. |

### Out-of-scope (other backlog slices)

- Auth — `r4-api-documents-tenancy-and-authz` (`THEORAG_ACK_NO_AUTH=1` boot gate remains)
- DNS rebind pin — `r4-api-documents-dns-rebind-pin`
- Skip-on-retry economy — `r4-api-documents-retry-economy`
- Multi-worker scale — `r4-api-worker-horizontal-scale`
- POST `/retry` semantics revisit — included in `r4-api-documents-retry-economy`

## Objective

- [ ] Lib package ships 4 new stage functions: `parseStage`, `chunkStage`, `embedStage`, `storeStage` under `@usetheo/rag/pipeline` subpath, each with unit tests
- [ ] `packages/rag/src/pipeline/ingest.ts` `ingestImpl` rewritten as thin orchestrator (≤ 60 LoC) over the 4 stage functions; documents-row INSERT + status UPDATE removed
- [ ] `IngestInput.doc_id: string` REQUIRED at type system + runtime guard; in-tree consumers (`tests/integration/pipeline/e2e.test.ts`, `dogfood-pipeline-e2e.sh`) updated atomically
- [ ] `packages/api/src/worker.ts` `executeStage` switch routes to 4 lib stage functions; placeholder + `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` env gate REMOVED
- [ ] `AbortController` + `setInterval(500)` status poll wired in worker handler; aborts on `status='deleting'`; signal threaded to `embedStage`
- [ ] `tokenBucket.consume(key, 1)` moved INTO `embedStage` (Q3); F-wire-1 BLOCKER fix scope updated
- [ ] `listCompletedStages` skip-on-retry usage REMOVED from worker iteration loop (Q6); `readCheckpoints` retained for audit
- [ ] NEW dogfood sub-case `worker_pipeline_full_loop_observed` in `s002` asserts Goal metric AND `openai_cost_usd > 0`
- [ ] R4.1.3 plan Risk 7 (F-pipe-6/15) + Risk 10 (Goal renegotiation) marked resolved in plan amendment
- [ ] CHANGELOG `[Unreleased] § Fixed` + `§ Changed` entries; `.claude/knowledge-base/backlog.md` updates marking this slice as DONE
- [ ] `/code-quality` PASS or PASS_WITH_CAVEATS; `/review` READY_TO_MERGE

## ADRs

### D1 — Per-stage closures in lib (`@usetheo/rag/pipeline/stages/`)

**Decision**: Extract `pipeline.ingest`'s 4 implicit stages into 4 separately-callable functions exported under `@usetheo/rag/pipeline`. `createAnswerPipeline().ingest()` becomes a thin orchestrator over them.

**Rationale**:
- R4.1.3 plan ADR D6 mandates per-stage Postgres checkpoint writes — only per-stage callability supports this semantics cleanly
- Worker's `executeStage(stage, doc)` signature was designed for this composition
- F-dom-8 cancellation works naturally (abort per stage; no cross-stage atomicity needed)
- Inquebrável Rule 11 (YAGNI) is honored: extraction is mechanical, no speculative abstraction
- Inquebrável Rule 3 (Honestidade): the public name `pipeline.ingest` continues to mean what it always meant; only its internal composition changes

**Alternatives considered**:
- (b) Adopted-doc mode (lib stays monolithic, accepts `doc_id` + skip flags) — rejected because per-stage checkpoint becomes cosmetic; violates Inquebrável Rule 3 (code does not match contract)
- (c) Lib full ownership (api becomes thin shell) — rejected because BREAKS EC-2 SHA256 dedupe, EC-3 deleting state, the entire 5-state machine the rc.11 release shipped
- (d) Bridge wrapper (api wraps `pipeline.ingest` and re-inserts/rewires) — rejected because INSERT+DELETE documents row is TOCTOU-prone, FK cascade explodes, and inherits (b)+(c) problems

**Consequences**:
- Enables F-dom-8 mid-stage abort (D3)
- Enables Q2 honest in-memory retry (D2) with `ON CONFLICT` idempotency
- Adds 4 new public exports under `@usetheo/rag/pipeline` — each needs wiring triad

### D2 — Honest in-memory retry (no skip-on-retry economy in this slice)

**Decision**: POST `/retry` re-runs every stage. `storeStage` is idempotent natively via existing `ON CONFLICT` on `chunks.(document_id, index)` and `embeddings.(chunk_id, provider, model)`. `output_ref` checkpoint payload is a marker only (`'completed:<docId>:<stage>'`). The worker's `listCompletedStages` skip-on-retry usage is REMOVED (was cosmetic). Backlog `r4-api-documents-retry-economy` declared for future BlobStore-backed economy.

**Rationale**:
- Backlog AC for this slice (declared in `.claude/knowledge-base/reviews/r4-api-documents-review-2026-06-06.md` absorption) does NOT mention retry economy
- BlobStore is CLAUDE.md open question #9 — Inquebrável Rule 11 says wait for 2nd consumer
- Schema already provides idempotency via existing UNIQUE indexes (zero new migration)
- Inquebrável Rule 3 (Honestidade): keeping `listCompletedStages` while not honoring its semantics would be a lie

**Alternatives considered**:
- (ii) Ship BlobStore now — rejected (YAGNI; preempts CLAUDE.md #9 without 2nd consumer)
- (iii) Chunk-content-hash skip via new `chunks.sha256_hash` column — rejected (scope creep; new migration outside backlog AC)
- (iv) Defer entirely (no idempotency at all) — rejected (POST `/retry` would 23505-explode on partial doc)

**Consequences**:
- Cost: users that retry after embedding success pay OpenAI 2x (consciente — POST `/retry` is user-initiated)
- POST `/retry` documented as "re-pays cost" in OpenAPI + release notes
- F-arch-4 fix scope (`listCompletedStages` skip) is **superseded by this ADR**; CHANGELOG documents the supersession

### D3 — AbortController + background status poll for mid-stage cancellation

**Decision**: Worker handler creates a per-job `AbortController`. A background `setInterval(500)` polls `docsRepo.get(docId).status`; if it observes `status === 'deleting'`, calls `controller.abort()`. The signal is threaded to `embedStage(_, {signal})` → `embedder.embedBatch(_, {signal})`. `clearInterval` runs in a `finally` block.

**Rationale**:
- F-dom-8 mandates mid-stage cancellation (a DELETE arriving mid-embedding burns OpenAI cost on the rest of the batch otherwise)
- `EmbedOptions.signal: AbortSignal` already exists in `packages/rag/src/embedders/types.ts:21`
- 500ms poll interval is empirical trade-off (fast enough to react before next OpenAI batch; slow enough to not hammer Postgres)
- Web standard — zero deps

**Alternatives considered**:
- Postgres NOTIFY/LISTEN on a `documents_status_changed` channel — rejected (over-engineered for the slice; pg-boss already uses NOTIFY for jobs and we want to keep that channel isolated)
- Cancel via pg-boss `boss.cancel(jobId)` (already wired in DELETE handler from R4.1.3 batch 3) — works for jobs that haven't started yet, but a job already in-flight needs in-process abort, not queue cancel. Both work together (queue cancel for not-started + AbortController for in-flight)
- Faster poll (100ms) — rejected (overhead not justified by latency requirement)
- No mid-stage cancel (rely on between-stages check) — rejected (F-dom-8 explicit)

**Consequences**:
- Background interval adds ~2 SELECT/sec per active job — bounded by single-worker MVP cap (EC-4)
- Worker test surface grows: AbortController fixture + status-poll fixture
- AbortError must be propagated correctly: lib must not swallow signals; existing `_internal/execute-with-backoff.ts` already does NOT retry on AbortError per R1.3 EC-4

### D4 — Lib documents row ownership transfers entirely to api handler

**Decision**: Lib stages NO LONGER `INSERT documents` or `UPDATE documents SET status`. `IngestInput.doc_id: string` is REQUIRED at the type system and runtime-guarded. The 4 stage functions operate on a doc_id supplied by the caller. `pipeline.ingest()` orchestrator's behavior: caller pre-INSERTs the row (or uses the api handler which already does this).

**Rationale**:
- The api handler already pre-INSERTs the row at POST `/raw` time (since R4.1.3 batch 1). Two writers to the same row = bugs.
- The api 5-state lifecycle machine (`pending|processing|ready|failed|deleting`) lives entirely on the api side. Lib emitting `'completed'` was always a vocabulary mismatch.
- Lib stateless principle (CLAUDE.md): persistence schema is shared via `@usetheo/rag/vectorstore` subpath (ADR 0005 catalog); ROW OWNERSHIP is not declared anywhere and was effectively dual-owned — this ADR makes it explicit.

**Alternatives considered**:
- Keep lib INSERT for non-api consumers; gate via flag — rejected (creates two code paths; doubles maintenance)
- Lib emits `'ready'` instead of `'completed'` (vocabulary alignment, ownership stays) — rejected (still dual-write; doesn't fix the deeper issue)

**Consequences**:
- BREAKING change to `pipeline.ingest()` orchestrator's input shape: `{source, collection_id}` → `{source, doc_id, collection_id}`
- In-tree consumers updated atomically (only 2: e2e integration test + dogfood pipeline script)
- Non-api consumers in the future MUST pre-INSERT the documents row before calling `ingest()` — documented in the pipeline subpath README

### D5 — `storeStage` idempotency via existing `ON CONFLICT` indexes

**Decision**: `storeStage` uses `INSERT ... ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text RETURNING id` on `chunks` (so we get the id whether new or existing), and `INSERT ... ON CONFLICT (chunk_id, provider, model) DO NOTHING` on `embeddings`. Wrapped in a single BEGIN/COMMIT.

**Rationale**:
- Existing UNIQUE indexes provide the idempotency primitive — `schema.ts:192` and `schema.ts:210` were designed exactly for this
- No new schema migration
- `ON CONFLICT ... DO UPDATE` on chunks (with no-op SET on text) is required because we need the chunk_id for the embedding INSERT; `DO NOTHING` would return null
- Embeddings `DO NOTHING` is correct because retry produces equivalent (not bit-identical) vectors — first one wins

**Alternatives considered**:
- Delete-before-retry handler pattern — rejected (2× write cost; more handler code)
- Deterministic chunk_id (`sha256(${doc_id}:${index})`) — rejected (breaks cuid2 ID convention; needs schema-id-shape audit)

**Consequences**:
- storeStage becomes idempotent under repeated execution — safe for retries
- Concurrent storeStage on same doc serializes on the unique idx (intended; one-writer-per-doc is the worker contract anyway)

### D6 — Removal of `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` fail-closed boot gate

**Decision**: With real `executeStage` in place, the env gate is no longer needed. `bootWorker` boot block drops the check. Operators no longer have to opt in to run the worker.

**Rationale**:
- The gate exists because the placeholder silently fake-readied docs. Real `executeStage` produces real chunks+embeddings. The gate's safety function is fulfilled by the implementation.
- Continuing to require the env would be Inquebrável Rule 3 violation (gate doesn't protect against anything)

**Alternatives considered**:
- Keep gate for one more release as belt-and-suspenders — rejected (operator confusion; release notes already declared the gate as "temporary until pipeline wiring")

**Consequences**:
- rc.12 release notes MUST call out the env removal so operators don't error-on-unknown-env in scripted deploys
- Other fail-closed gate (`THEORAG_ACK_NO_AUTH=1`) remains until `r4-api-documents-tenancy-and-authz` ships — clear separation

### D7 — File layout: `packages/rag/src/pipeline/stages/{parse,chunk,embed,store}-stage.ts`

**Decision**: Each stage gets its own file under `packages/rag/src/pipeline/stages/`. `ingest.ts` imports and orchestrates them. Public exports added to `packages/rag/src/pipeline/index.ts`.

**Rationale**:
- `.claude/rules/architecture.md § 3` — module cohesion; each file answers ONE question (parsing / chunking / embedding / storing)
- File size budget (≤ 500 LoC) easily respected — each stage is ~80 LoC including JSDoc
- Mirrors r2r reference precedent (each pipeline step is its own file)

**Alternatives considered**:
- Single `stages.ts` with all 4 functions — rejected (would push toward 400 LoC + harder to navigate; § 6 anti-pattern "god module")
- Stages as methods on a class — rejected (no shared state worth bundling; YAGNI)

**Consequences**:
- 4 NEW files in lib; 4 NEW unit test files; 4 NEW public exports
- Subpath `@usetheo/rag/pipeline` continues to be a single subpath (no `@usetheo/rag/pipeline/stages` — internal organization, not public surface)

## Dependencies

This slice introduces **ZERO new runtime dependencies** — the work is a pure refactor + wiring change against existing libraries (pg-boss, drizzle-orm, pg, openai, Web AbortController, etc.). Per `deps-audit-golden-rule.md` format:

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `pg-boss` | `^10.4.2` (api) | npm | Async queue runtime. Worker registers ingest_document handler against this. Pinned ≥10 <11 per R4.1.3 plan v1.3 ADR D1 (engine compat with Node 20.x). |
| `drizzle-orm` | `^0.45.0` (api + rag) | npm | Postgres query builder. Used by lib stages (`storeStage` INSERT ON CONFLICT) + api repos. ADR 0005 documents the lib→api schema coupling contract. |
| `pg` | `^8.13.0` (api + rag) | npm | Postgres driver. Pool injection seam. |
| `pgvector` | `^0.2.1` (rag) | npm | Vector type marshaller. Used by storeStage embeddings INSERT. |
| `openai` | `^6.41.0` (rag optionalDeps) | npm | `createOpenAIEmbedder` runtime. Consumed by lib `embedStage`. Honors `EmbedOptions.signal` (F-dom-8 absorbed in this slice). |
| `tiktoken` | `^1.0.22` (rag) | npm | WASM tokenizer for chunkers. Consumed by lib `chunkStage` transitively (via existing chunker impls — no direct call from this slice). |
| `unpdf` | `~1.6.2` (rag) | npm | PDF loader runtime. Consumed by lib `parseStage` transitively (via existing loader impls). |
| `remark-parse` | `^11.0.0` (rag) | npm | Markdown loader (via parseStage's loader). |
| `rehype-parse` | `^9.0.0` (rag) | npm | HTML loader (via parseStage's loader). |
| `unified` | `^11.0.0` (rag) | npm | Unified.js runtime for remark/rehype. |
| `@paralleldrive/cuid2` | `^2.3.1` (api + rag) | npm | ID generation. Used by api handler for `doc_id` (lib no longer generates per ADR D4). |
| `zod` | `^3.25.0` (api + rag) | npm | Schema validation. Used by `IngestInputSchema` (T2.2 doc_id required field). |

### Existing — devDeps (test/build only; no runtime impact)

| Package | Version | Why |
|---|---|---|
| `vitest` | `^4.0.0` | Test runner. All RED tests in this plan target it. |
| `tsx` | `^4.19.0` (api) | TS runtime for `worker.ts` boot + integration tests. |
| `eslint` + `typescript-eslint` + `eslint-plugin-import` | latest in mono | Lint chain. |
| `typescript` | `^5.4.0` | Typecheck. |

### New — to be introduced

**(none — Unbreakable Rule 9 honored)**

The slice replaces placeholder code with real composition. No new external library is added. The `AbortController` + `setInterval` Web/Node primitives used in T3.2 are stdlib (no install). The lib-side `_internal/pg-errors.ts` helper in T1.4 (EC-3 absorption) is duplicated from `packages/api/src/server/lib/pg-errors.ts` — ~10 LoC, no import from api (DIP).

### Removed

**(none)**

R4.1.3 rc.11 baseline is preserved. Specifically:
- `pg-boss ^10.4.2` STAYS (R4.1.3 plan v1.3 ADR D1; bump to 11/12 deferred to `r4-api-pg-boss-major-bump` backlog paired with Node 22 runtime bump)
- `openai ^6.41.0` STAYS (optionalDeps)
- No outdated MAJOR triggered by this slice

### Rule 9 evaluation for the "no new deps" decision

Three candidates surfaced during the grill that COULD have introduced deps; all rejected:

1. **BlobStore lib (e.g., `@aws-sdk/client-s3`, `minio`)** — REJECTED. Q2 chose honest in-memory retry (ADR D2); CLAUDE.md #9 stays deferred until 2nd consumer asks (Rule 11 YAGNI).
2. **`p-retry` for in-worker parsing-stage retry (EC-15 of R4.1.3)** — REJECTED. Deferred to backlog `r4-api-parsing-retry-once-only`.
3. **`abort-controller` polyfill** — REJECTED. Node 20+ ships native `AbortController` (Web standard since Node 15); no polyfill needed.

## Dependency Graph

```
Phase 0 (Preflight: rules + codebase + branch hygiene)
   │
   ▼
Phase 1 (Lib: extract 4 stage closures — pure modules)
   │   ├─ T1.1 parseStage extracted (depends only on existing loader)
   │   ├─ T1.2 chunkStage extracted (depends on existing chunker)
   │   ├─ T1.3 embedStage extracted (consumes tokenBucket + AbortSignal)
   │   └─ T1.4 storeStage extracted (ON CONFLICT idempotency)
   │       (T1.1–T1.4 are PARALLELIZABLE)
   ▼
Phase 2 (Lib: refactor ingest.ts as thin orchestrator + IngestInput.doc_id breaking change)
   │   ├─ T2.1 ingestImpl rewritten over 4 stages
   │   ├─ T2.2 IngestInput.doc_id required + runtime guard
   │   └─ T2.3 in-tree consumers updated atomically (e2e test + dogfood script)
   ▼
Phase 3 (Api: worker pipeline composition + AbortController/poll)
   │   ├─ T3.1 worker.ts executeStage switch routes to lib stages
   │   ├─ T3.2 AbortController + setInterval(500) status poll
   │   ├─ T3.3 tokenBucket consume moved INTO embedStage call site (Q3)
   │   └─ T3.4 listCompletedStages skip-on-retry usage removed (Q6)
   ▼
Phase 4 (Api: remove placeholder boot gate)
   │   └─ T4.1 bootWorker drops THEORAG_ALLOW_PLACEHOLDER_WORKER env check
   ▼
Phase 5 (Tests + dogfood)
   │   ├─ T5.1 worker-pipeline integration test (real pgvector + stub embedder)
   │   ├─ T5.2 worker-pipeline-abort integration test (real pg + abort during embedding)
   │   └─ T5.3 dogfood s002 sub-case 5 worker_pipeline_full_loop_observed
   ▼
Phase 6 (Docs + R4.1.3 plan amendment)
   │   ├─ T6.1 CHANGELOG entries; release notes draft
   │   ├─ T6.2 R4.1.3 plan Risk 7 + Risk 10 marked resolved (plan amendment)
   │   └─ T6.3 backlog.md marks this slice DONE
   ▼
Final Phase: Integration Validation (MANDATORY)
```

---

## Phase 0: Pre-flight infrastructure

**Objective:** verify branch hygiene, project tools, and shared state are ready for the slice.

### T0.1 — Pre-flight checks

#### Objective
Validate branch + clean tree + Postgres + OpenAI env BEFORE touching code.

#### Evidence
Worker.test.ts + worker-boot.test.ts are GREEN on rc.11. dogfood-run with placeholder still passes. We're starting from a known-good baseline.

#### Files to edit
(none — preflight commands)

#### Deep file dependency analysis
N/A — preflight.

#### Tasks
1. `git switch develop` + `git pull origin develop` — ensure latest
2. `git status --porcelain` exits empty
3. `docker compose up -d pgvector` healthy (`pg_isready`)
4. `OPENAI_API_KEY` set in env (verify echo redacted)
5. `pnpm install` — verify no engine warnings
6. `pnpm -r test` baseline: `@usetheo/rag` 288 + `@usetheo/rag-api` 133 + 1 todo = 421 GREEN

#### TDD
N/A — preflight.

#### Acceptance Criteria
- [ ] Branch = `develop`; tree clean
- [ ] Postgres pgvector responds to `SELECT 1`
- [ ] `OPENAI_API_KEY` exported
- [ ] `pnpm -r test` baseline GREEN

#### DoD
- [ ] All preflight checks pass; logged in scratch
- [ ] No code changes yet (pure verification)

---

## Phase 1: Lib — extract 4 per-stage closures (parallelizable)

**Objective:** add 4 NEW pure-function modules to `packages/rag/src/pipeline/stages/`. Each is independently unit-testable. Existing `ingest.ts` is NOT modified yet (Phase 2 does that).

### T1.1 — `parseStage` extracted

#### Objective
Pure function: `parseStage(deps: ParseStageDeps, input: ParseStageInput): Promise<ParsedDoc>`. Delegates to `deps.loader.load(input.source)` and yields a structured `ParsedDoc` envelope.

#### Evidence
`packages/rag/src/pipeline/ingest.ts:124` currently inlines `deps.loader.load(input.source)`. Extraction is mechanical: move 3 lines + type the envelope.

#### Files to edit
```
packages/rag/src/pipeline/stages/parse-stage.ts                    (NEW)
packages/rag/src/pipeline/stages/types.ts                          (NEW — shared envelopes ParsedDoc/ChunkedDoc/EmbeddedDoc/StoreResult)
packages/rag/src/pipeline/stages/parse-stage.test.ts               (NEW — TDD RED first)
```

#### Deep file dependency analysis
- `parse-stage.ts`: imports `Loader` interface; exports `parseStage` + `ParseStageDeps` + `ParseStageInput` + `ParsedDoc` type. NO Postgres, NO embedder.
- `types.ts`: declares the 4 envelopes that flow between stages. Pure types; zero runtime cost.
- `parse-stage.test.ts`: unit tests against a stub Loader that yields `LoadedChunk[]`.

#### Deep Dives
- `ParsedDoc` envelope shape: `{ loaded: AsyncIterable<LoadedChunk>, sourceUri: string }`. AsyncIterable is preserved (not collected) to support streaming downstream chunkers.
- Invariant: `parseStage` does NOT consume the AsyncIterable; it's the chunker's responsibility (preserves backpressure semantics from R1.1).

#### Tasks
1. Write `parse-stage.test.ts` with 3 RED tests
2. Create `stages/types.ts` with `ParsedDoc` envelope
3. Create `parse-stage.ts` with `parseStage(deps, input)` implementation
4. Run tests → GREEN
5. REFACTOR: ensure JSDoc cross-references R1.1 loader contract

#### TDD
```
RED:     parseStage delegates to deps.loader.load with input.source
RED:     parseStage preserves AsyncIterable<LoadedChunk> shape (does NOT collect)
RED:     parseStage sourceUri defaults to 'pipeline:inline' when input.sourceUri is undefined
GREEN:   minimal implementation in parse-stage.ts
REFACTOR: JSDoc + remove dead types
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/src/pipeline/stages/parse-stage.test.ts
```

#### Acceptance Criteria
- [ ] 3 unit tests pass
- [ ] Lint exit 0 on changed files
- [ ] File size: `parse-stage.ts` ≤ 100 LoC (target: ~50)
- [ ] No new deps

#### DoD
- [ ] T1.1 task list complete
- [ ] `pnpm --filter @usetheo/rag test` GREEN (288+3 = 291)
- [ ] `pnpm --filter @usetheo/rag typecheck` exit 0
- [ ] `pnpm --filter @usetheo/rag lint` exit 0

---

### T1.2 — `chunkStage` extracted

#### Objective
Pure function: `chunkStage(deps: ChunkStageDeps, parsed: ParsedDoc): Promise<ChunkedDoc>`. Delegates to `deps.chunker.chunk(parsed.loaded)` and collects the resulting `ChunkedFragment[]` into an in-memory list (downstream embedStage needs a sized batch).

#### Evidence
`packages/rag/src/pipeline/ingest.ts:127, 130` chains `chunker.chunk(loaded)` then `collectChunks(chunked)` into a `fragments[]` array. Extraction = move 2 lines + envelope.

#### Files to edit
```
packages/rag/src/pipeline/stages/chunk-stage.ts                    (NEW)
packages/rag/src/pipeline/stages/types.ts                          (extend — add ChunkedDoc envelope)
packages/rag/src/pipeline/stages/chunk-stage.test.ts               (NEW — TDD)
packages/rag/src/pipeline/_internal/collect-chunks.ts              (EXTRACT — currently inline at ingest.ts; preserve helper)
```

#### Deep file dependency analysis
- `chunk-stage.ts`: imports `Chunker`, `ChunkedDoc`, `_internal/collect-chunks`. Exports `chunkStage` + types.
- `_internal/collect-chunks.ts`: factored from `ingest.ts`'s inline `collectChunks` helper. Stays internal (not exported in barrel).
- `chunk-stage.test.ts`: stub chunker yields N ChunkedFragment; assert collection length matches.

#### Deep Dives
- `ChunkedDoc` envelope shape: `{ fragments: ChunkedFragment[], sourceUri: string }`.
- Empty input handling: if chunker yields zero fragments, chunkStage returns `{fragments: [], ...}` (does NOT throw). The zero-chunks PipelineError is raised by the orchestrator at the BOUNDARY (Phase 2). This keeps stage functions agnostic to higher-level rules.

#### Tasks
1. RED test file with 3 tests
2. Extract `collectChunks` to `_internal/collect-chunks.ts`
3. Create `chunk-stage.ts` + `ChunkedDoc` envelope
4. Run tests → GREEN
5. REFACTOR

#### TDD
```
RED:     chunkStage materializes ChunkedFragment[] via collectChunks
RED:     chunkStage with zero-fragment chunker returns empty fragments array (no throw)
RED:     chunkStage preserves sourceUri from ParsedDoc
GREEN:   minimal implementation
REFACTOR: dedupe with R1.2 chunker tests where relevant
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/src/pipeline/stages/chunk-stage.test.ts
```

#### Acceptance Criteria
- [ ] 3 unit tests pass
- [ ] `_internal/collect-chunks.ts` ≤ 30 LoC
- [ ] `chunk-stage.ts` ≤ 80 LoC

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` GREEN (294)
- [ ] typecheck + lint exit 0

---

### T1.3 — `embedStage` extracted (consumes tokenBucket + AbortSignal)

#### Objective
Pure function: `embedStage(deps: EmbedStageDeps, chunked: ChunkedDoc, opts?: {signal?: AbortSignal}): Promise<EmbeddedDoc>`. Calls `deps.tokenBucket.consume(deps.embedKey, 1)` BEFORE `deps.embedder.embedBatch(texts, {signal})`. Returns embedded vectors paired with fragments.

#### Evidence
`packages/rag/src/pipeline/ingest.ts:137-139` does `deps.embedder.embedBatch(fragments.map(f=>f.text))` with NO signal threading and NO bucket consume. The bucket consume currently lives in `packages/api/src/worker.ts:165-168` (per F-wire-1 BLOCKER + F-arch-5 fix) at stage-iteration boundary. Q3 moves it INTO this stage.

#### Files to edit
```
packages/rag/src/pipeline/stages/embed-stage.ts                    (NEW)
packages/rag/src/pipeline/stages/types.ts                          (extend — add EmbeddedDoc envelope)
packages/rag/src/pipeline/stages/embed-stage.test.ts               (NEW — TDD)
packages/rag/src/pipeline/types.ts                                 (extend — TokenBucket type alias re-exported for stage deps; OR import directly from @usetheo/rag-api — NOT acceptable per DIP)
```

#### Deep file dependency analysis
- **DIP question**: `tokenBucket` lives in `packages/api/src/server/lib/token-bucket.ts`. Lib MUST NOT import from api. RESOLUTION: declare a `TokenBucket` minimal interface in `packages/rag/src/pipeline/stages/types.ts` (just `consume(key, n)` method shape); api's concrete impl structurally satisfies it. Inquebrável Rule 9 honored (no new dep) + DIP boundary intact.
- `embed-stage.ts`: imports `Embedder`, `ChunkedDoc`, `EmbeddedDoc`, `TokenBucket` (interface). Exports `embedStage` + types.
- `embed-stage.test.ts`: stub embedder, stub bucket (records `consume` calls), assert order: consume BEFORE embedBatch; signal propagated.

#### Deep Dives
- `EmbeddedDoc` envelope: `{ fragments: ChunkedFragment[], vectors: number[][], provider: string, model: string }`. Provider/model captured for downstream storeStage (matches embeddings table columns per R1.5.x F-arch-1).
- AbortSignal propagation: `embedBatch(texts, {signal})` — `EmbedOptions.signal` already exists in `embedders/types.ts:21`. Just forward.
- Token-bucket call: `consume(embedKey, 1)` — 1 RPM tick per OpenAI HTTP call.
- Dim-mismatch defensive guard: kept in orchestrator (Phase 2), NOT in embedStage (it's a pipeline-level invariant, not a stage invariant).

#### Tasks
1. Write `embed-stage.test.ts` with 5 RED tests
2. Add `TokenBucket` minimal interface to `stages/types.ts`
3. Create `embed-stage.ts`
4. GREEN → REFACTOR

#### TDD
```
RED:     embedStage calls tokenBucket.consume(embedKey, 1) BEFORE embedder.embedBatch
RED:     embedStage propagates {signal} to embedder.embedBatch
RED:     embedStage skips tokenBucket call when deps.tokenBucket is undefined (back-compat)
RED:     embedStage returns provider+model from deps.embedder readonly fields
RED:     embedStage returns one vector per fragment (positive parity invariant — happy path)
RED (EC-6 — negative parity): embedStage THROWS when embedder returns vectors.length < fragments.length (partial / truncated response)
RED (EC-6 — negative parity): embedStage THROWS when embedder returns vectors.length > fragments.length (corrupted response)
GREEN:   minimal impl
REFACTOR: JSDoc TokenBucket interface citation
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/src/pipeline/stages/embed-stage.test.ts
```

#### Acceptance Criteria
- [ ] 5 unit tests pass
- [ ] `embed-stage.ts` ≤ 100 LoC

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` GREEN (299)
- [ ] typecheck + lint exit 0

---

### T1.4 — `storeStage` extracted (ON CONFLICT idempotency)

#### Objective
Function: `storeStage(deps: StoreStageDeps, embedded: EmbeddedDoc, target: {doc_id: string, collection_id: string}): Promise<StoreResult>`. INSERT chunks `ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text RETURNING id`; INSERT embeddings `ON CONFLICT (chunk_id, provider, model) DO NOTHING`. Wrapped in BEGIN/COMMIT.

#### Evidence
`packages/rag/src/pipeline/ingest.ts:38` declares `insertChunksAndEmbeddings(client, docId, collectionId, fragments, vectors, provider, model)` and L154-175 wraps it in BEGIN/COMMIT. Extraction = move helper + add `ON CONFLICT` clauses per ADR D5.

#### Files to edit
```
packages/rag/src/pipeline/stages/store-stage.ts                    (NEW)
packages/rag/src/pipeline/stages/types.ts                          (extend — StoreResult)
packages/rag/src/pipeline/stages/store-stage.test.ts               (NEW — unit; uses pg fake)
packages/rag/tests/integration/pipeline/store-stage.integration.test.ts  (NEW — real pgvector)
packages/rag/src/pipeline/_internal/insert-chunks-embeddings.ts    (EXTRACT — add ON CONFLICT)
```

#### Deep file dependency analysis
- `store-stage.ts`: imports `Pool`, `EmbeddedDoc`, `StoreResult`, `_internal/insert-chunks-embeddings`. Wraps in BEGIN/COMMIT.
- `_internal/insert-chunks-embeddings.ts`: extracted from `ingest.ts:38-83`. NEW behavior: add `ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text RETURNING id` on chunks and `ON CONFLICT (chunk_id, provider, model) DO NOTHING` on embeddings.
- `store-stage.test.ts`: unit-tests with pg fake — assert SQL emitted matches `ON CONFLICT` pattern.
- Integration test against real pgvector: insert once, insert again identical, assert no duplicates + same chunk IDs.

#### Deep Dives
- `StoreResult` envelope: `{ chunk_count: number, embedding_dim: number, aborted?: boolean }`.
- Idempotency semantics: re-running storeStage with identical (doc_id, fragments[], vectors[]) produces no duplicate rows and returns same chunk IDs. UPDATE SET on chunks is a no-op SET (text=EXCLUDED.text where text didn't change) but forces RETURNING id.
- Failure-during-COMMIT: if COMMIT fails, ROLLBACK; orchestrator's catch path marks doc.status='failed'.
- **EC-3 absorbed (race-graceful 23503)**: storeStage wraps INSERT chunks in a localized try/catch around the BEGIN/COMMIT block. If pg raises 23503 with constraint matching `documents`-related FK (covered by the existing `isForeignKeyViolation` helper at `packages/api/src/server/lib/pg-errors.ts`), storeStage ROLLBACKs and returns `{chunk_count: 0, embedding_dim: 0, aborted: true}` sentinel instead of re-throwing. Rationale: the documents row was DELETE'd mid-job (DELETE handler atomic transition + cascade) — this is a legitimate cancel race, not a defect. Orchestrator (T2.1) reads `result.aborted === true` and skips the final `documents.status='ready'` transition (the row is gone anyway). DLQ noise eliminated.
- **EC-8 strengthening**: integration test asserts `JSON.stringify(firstRun.chunk_ids.sort()) === JSON.stringify(secondRun.chunk_ids.sort())` — explicit byte-equality, not just length parity.

#### Tasks
1. Write unit test (pg fake) with 5 RED tests (4 original + 1 NEW for EC-3 23503 handling)
2. Write integration test (real pgvector) with 4 RED tests (3 original + 1 NEW for EC-8 id-equality)
3. Extract `_internal/insert-chunks-embeddings.ts` with ON CONFLICT clauses
4. Create `store-stage.ts` with BEGIN/COMMIT wrapper + 23503 catch path
5. Import `isForeignKeyViolation` from `@usetheo/rag-api/server/lib/pg-errors` OR duplicate the helper at lib boundary (DIP — lib MUST NOT import from api; resolution: duplicate the ~10-LoC `isForeignKeyViolation` helper at `packages/rag/src/pipeline/_internal/pg-errors.ts`; rule of 3 already satisfied to extract a shared package, but per YAGNI keep duplicated until a 3rd consumer emerges)
6. GREEN → REFACTOR

#### TDD
```
RED (unit):       store-stage SQL includes ON CONFLICT (document_id, index) DO UPDATE SET text = EXCLUDED.text RETURNING id
RED (unit):       store-stage SQL includes ON CONFLICT (chunk_id, provider, model) DO NOTHING
RED (unit):       store-stage wraps inserts in BEGIN/COMMIT
RED (unit):       store-stage ROLLBACKs on inner throw (generic error path)
RED (unit, EC-3): store-stage catches 23503 FK violation on documents and returns {aborted: true} (does NOT re-throw)
RED (integration): re-running storeStage with same input produces NO duplicate chunks (count stays same)
RED (integration): re-running storeStage with same input produces NO duplicate embeddings (count stays same)
RED (integration, EC-8): first run + second run RETURNING id arrays are byte-equal after sort (idempotent IDs)
RED (integration, EC-3): DELETE document row mid-storeStage → storeStage returns {aborted: true} (does NOT throw); no chunks left in DB
GREEN:   minimal impl
REFACTOR: dedupe SQL templates with existing insertChunksAndEmbeddings
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/src/pipeline/stages/store-stage.test.ts
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/tests/integration/pipeline/store-stage.integration.test.ts
```

#### Acceptance Criteria
- [ ] 4 unit + 3 integration tests pass
- [ ] `store-stage.ts` ≤ 100 LoC; `_internal/insert-chunks-embeddings.ts` ≤ 150 LoC

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` GREEN (303)
- [ ] `pnpm --filter @usetheo/rag test:integration` GREEN (new file +3)
- [ ] typecheck + lint exit 0

---

## Phase 2: Lib — refactor `ingest.ts` as thin orchestrator + IngestInput breaking change

**Objective:** Rewrite `ingestImpl` over the 4 new stage functions. Drop `INSERT documents` + `UPDATE status`. Add required `doc_id` to `IngestInput`. Update the 2 in-tree consumers atomically.

### T2.1 — `ingestImpl` rewritten as thin orchestrator (≤ 60 LoC)

#### Objective
Replace the monolithic `ingestImpl` with `parseStage → chunkStage → embedStage → storeStage` + the existing dim-mismatch guard at the boundary. PipelineError catch path retained.

#### Evidence
`ingest.ts:85-208` is ~123 LoC of inlined orchestration. Stages now exist; rewriting is collapse-of-inlined.

#### Files to edit
```
packages/rag/src/pipeline/ingest.ts                                (REWRITE — ~60 LoC final)
packages/rag/src/pipeline/__tests__/ingest.test.ts                 (UPDATE — add doc_id; assert no INSERT documents)
```

#### Deep file dependency analysis
- `ingest.ts`: imports the 4 stage functions. Removes `makeId('doc')`, `INSERT documents`, `UPDATE documents SET status`. Retains: zero-fragment PipelineError, dim-mismatch defensive guard, error-unwrap (LoaderError/ChunkerError/EmbedderError per R1.5.x F-dom-1).
- The catch path no longer marks status='failed' (that's now api-owner's responsibility). Just re-throws.

#### Deep Dives
- Before/after metric: 123 LoC → ~60 LoC.
- The single dim-mismatch guard moves to AFTER embedStage returns, BEFORE storeStage runs (boundary invariant).

#### Tasks
1. Update existing `ingest.test.ts` to pass `doc_id` (RED tests for new contract)
2. Rewrite `ingest.ts` over stages
3. Verify error-unwrap path still works (R1.5.x F-dom-1)
4. GREEN

#### TDD
```
RED:     ingestImpl now requires input.doc_id (throws PipelineError if missing)
RED:     ingestImpl does NOT INSERT into documents table (verified via SQL spy)
RED:     ingestImpl does NOT UPDATE documents.status (verified via SQL spy)
RED:     ingestImpl orchestrates parseStage → chunkStage → embedStage → storeStage in order (verified via spy)
RED:     ingestImpl still raises PipelineError on zero fragments
RED:     ingestImpl still applies dim-mismatch defensive guard between embed and store
RED:     ingestImpl error-unwrap (LoaderError/ChunkerError/EmbedderError) preserved
RED (EC-10): ingestImpl raises PipelineError (NOT TypeError) when embedder returns empty vectors[] — tighten dim-mismatch guard to check vectors.length === 0 BEFORE vectors[0].length access
RED (EC-3 propagation): ingestImpl skips final status='ready' transition when storeStage returns {aborted: true} (delegates to api worker; lib stays stateless)
GREEN:   rewrite
REFACTOR: JSDoc cross-ref ADR D1 + D4
VERIFY:  pnpm --filter @usetheo/rag exec vitest run packages/rag/src/pipeline/__tests__/ingest.test.ts
```

#### Acceptance Criteria
- [ ] 7+ unit tests pass
- [ ] `ingest.ts` ≤ 60 LoC

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` GREEN
- [ ] typecheck + lint exit 0

---

### T2.2 — `IngestInput.doc_id` required + runtime guard (CONTROLLED BREAKING)

#### Objective
Make `doc_id: string` required at the type system. Runtime-guard against `as any` bypass. Reuse `R1.5.x F-arch-2` pattern (defensive guard at orchestrator entry).

#### Evidence
Existing `IngestInput` shape: `{source, sourceUri?, collection_id, metadata?}`. Q7 transfers row ownership. Schema change is one line + one runtime check.

#### Files to edit
```
packages/rag/src/pipeline/types.ts                                 (UPDATE — IngestInput.doc_id added required)
packages/rag/src/pipeline/__tests__/ingest.test.ts                 (added in T2.1 — runtime guard test)
```

#### Deep file dependency analysis
- `types.ts`: `IngestInput.doc_id: string` field added. `IngestInput` is the public input contract; this is a breaking change to lib's public API → CHANGELOG `[Unreleased] § Changed` entry MUST mark BREAKING.
- Downstream consumers (Phase 2.3) get this from the type system itself (typecheck failure if not updated).

#### Deep Dives
- **EC-4 absorbed (whitespace-rejection)**: Runtime guard reads `if (typeof input.doc_id !== 'string' || input.doc_id.trim().length === 0) throw new PipelineError('ingest requires non-empty (non-whitespace) input.doc_id', null, {doc_id: input.doc_id});`. Without `trim()`, `!input.doc_id` is `false` for `'   '` (truthy string) → garbage propagates to storeStage as 23503 FK violation → DLQ noise + cheap DoS vector. `trim().length === 0` closes the gap.
- Cuid2 shape validation: defer to schema FK constraint (lib must not pre-validate id shape; api handler already does via IdSchema('doc'))

#### Tasks
1. Edit `types.ts` — add `doc_id: string` (no `?`)
2. Add runtime guard in `ingest.ts` (top of `ingestImpl`) using `trim().length === 0` per EC-4
3. Test that empty string + whitespace-only + missing all throw PipelineError

#### TDD
Already in T2.1 (the doc_id-required tests). Add 3 specific cases here:
```
RED:     ingestImpl rejects undefined doc_id with PipelineError
RED:     ingestImpl rejects empty string doc_id with PipelineError
RED (EC-4): ingestImpl rejects whitespace-only doc_id ('   ', '\t\n', etc.) with PipelineError
```

#### Acceptance Criteria
- [ ] Compile error if consumer omits doc_id
- [ ] Runtime PipelineError on empty / missing
- [ ] CHANGELOG `[Unreleased] § Changed` marks BREAKING

#### DoD
- [ ] Tests GREEN
- [ ] CHANGELOG updated (T6.1 confirms)

---

### T2.3 — In-tree consumers updated atomically

#### Objective
Update the 2 callers of `pipeline.ingest()` to pass `doc_id`:
- `packages/rag/tests/integration/pipeline/e2e.test.ts` (existing R1.5 e2e tests)
- `packages/rag/scripts/dogfood-pipeline-e2e.sh` (existing dogfood gate)

#### Evidence
`grep -rn 'pipeline\.ingest\|ingestImpl\|createAnswerPipeline' packages/rag/` reveals only the 2 consumers above (verified Phase 0).

#### Files to edit
```
packages/rag/tests/integration/pipeline/e2e.test.ts                (UPDATE — pre-INSERT documents row; pass doc_id)
packages/rag/scripts/dogfood-pipeline-e2e.sh                       (UPDATE — pre-INSERT documents row via psql before ingest call)
```

#### Deep file dependency analysis
- e2e test: previously the lib auto-created the row. Now the test fixture must INSERT it first. Reuses existing setupCleanDb helper.
- dogfood script: same; `psql -c "INSERT INTO documents (id, collection_id, status, ...) VALUES (...)" ` before invoking the runner.

#### Deep Dives
- The e2e test currently asserts `documents.status='completed'` after ingest. With Q7 transfer, lib no longer sets status. The test fixture sets status='processing' manually (mirroring what api handler does). After ingest, the test asserts chunks+embeddings inserted; status stays at whatever the fixture set it to.
- ALTERNATIVELY: extend the e2e test fixture to also do the status UPDATE post-ingest to preserve test semantics. Preferred — keeps the contract proof intact.

#### Tasks
1. Update e2e test fixture helper to INSERT doc + return doc_id; pass to ingest
2. Update dogfood script to wrap ingest with INSERT+UPDATE around it
3. Run both to verify GREEN

#### TDD
```
RED (pre-existing tests now fail because they don't pass doc_id):
   tests/integration/pipeline/e2e.test.ts — all 6 scenarios fail typecheck
GREEN:   tests updated to pre-INSERT + pass doc_id
REFACTOR: extract `seedDocumentRow(pool, collection_id)` helper if pattern repeats 3+ times
VERIFY:  pnpm --filter @usetheo/rag test:integration GREEN
VERIFY:  bash packages/rag/scripts/dogfood-pipeline-e2e.sh exits 0
```

#### Acceptance Criteria
- [ ] All 6 pre-existing e2e scenarios remain GREEN with doc_id wiring
- [ ] Dogfood script exits 0 against real OpenAI

#### DoD
- [ ] `pnpm --filter @usetheo/rag test:integration` GREEN
- [ ] `bash scripts/dogfood-pipeline-e2e.sh` exits 0

---

## Phase 3: Api — worker pipeline composition + abort wiring

**Objective:** swap placeholder `executeStage` for real lib-stage routing; add AbortController + status poll; relocate tokenBucket consume; remove cosmetic listCompletedStages skip.

### T3.1 — `worker.ts` `executeStage` switch routes to lib stages

#### Objective
`executeStage(stage, doc)` becomes a `switch(stage)` dispatching to `parseStage` / `chunkStage` / `embedStage` / `storeStage`. Intermediate envelopes (`ParsedDoc`, `ChunkedDoc`, `EmbeddedDoc`) flow in worker-handler-local memory between iterations of the STAGES loop.

#### Evidence
Current `worker.ts:316-318` placeholder. STAGES loop already exists (`worker.ts:155-171`). Just need to inject real stage routing.

#### Files to edit
```
packages/api/src/worker.ts                                         (REWRITE executeStage; thread state through STAGES loop)
packages/api/src/worker.test.ts                                    (UPDATE — assertion shape changes)
packages/api/src/worker-boot.test.ts                               (UPDATE — bootWorker no longer needs placeholder env)
```

#### Deep file dependency analysis
- `worker.ts`: imports 4 stage functions from `@usetheo/rag/pipeline`. The STAGES loop now needs SHARED STATE across iterations (parsed → chunked → embedded). Restructure: instead of `for (stage of STAGES)`, use a folded function pattern that threads state explicitly OR use a single `runPipeline(deps, doc)` private helper.
- IMPORTANT design point: the worker-level STAGES iteration with `executeStage(stage, doc)` doesn't accommodate cross-stage state. We rewrite the worker handler to a sequenced pipeline:
  ```
  await transitionToProcessing();
  const parsed = await parseStage(libDeps, {source});
  if (deleting) abort;
  const chunked = await chunkStage(libDeps, parsed);
  if (deleting) abort;
  const embedded = await embedStage(libDeps, chunked, {signal});
  if (deleting) abort;
  await storeStage(libDeps, embedded, {doc_id, collection_id});
  await transitionToReady();
  ```
- The existing `IngestStage` ('parsing'|'embedding'|'storing') from `ingest-state-machine.ts` becomes a per-stage label used only for status-update + checkpoint-marker writes — it's still a contract used by `documents.current_step` schema column.

#### Deep Dives
- Decision: KEEP `executeStage(stage, doc)` dispatch shape for testability OR rewrite as sequenced pipeline?
  - KEEP: easier to unit-test each stage in isolation; preserves `IngestJobDeps.executeStage` injection seam from R4.1.3 batch 1
  - REWRITE: cleaner data flow; doesn't fight the type system
  - RESOLUTION: KEEP `executeStage` seam, change its signature from `(stage, doc) => Promise<string|null>` to `(stage, doc, ctx) => Promise<{outputRef: string|null, ctx: PipelineCtx}>` where `PipelineCtx` carries the inter-stage envelopes. Worker handler maintains `let ctx: PipelineCtx = {}` and threads it through. Injection seam preserved; test surface compatible.
- **EC-5 absorbed (default throw)**: switch statement has a mandatory `default: throw new Error(\`executeStage: unknown stage \${stage}\`);` arm. Without it, an unknown stage name (future bug, refactor mistake, or buggy `nextStage()`) falls through silently — `executeStage` returns `undefined`, worker thinks the stage succeeded, writeCheckpoint persists a null outputRef row, doc reaches `status='ready'` with zero chunks. Hidden corruption. Fail-fast loud.
- The intermediate envelopes (parsed, chunked, embedded) hold AsyncIterables / ChunkedFragment[] / vectors[]. For typical doc sizes (≤ 100 chunks, 1536-dim vectors), in-memory is acceptable. For multi-thousand-chunk docs, memory pressure must become an issue → backlog `r4-api-documents-streaming-pipeline`.

#### Tasks
1. Update `worker.test.ts` — change `executeStage` mock shape to include ctx
2. Rewrite worker handler's STAGES loop to thread ctx
3. Drop the hardcoded `consume(key, 1)` from worker (moves into embedStage call site per T3.3)
4. Verify worker unit tests GREEN with new mock shape

#### TDD
```
RED:     worker handler threads PipelineCtx through stages (each stage receives + returns ctx)
RED:     worker handler stops on status='deleting' between stages (existing EC-3 — verify still works)
RED:     worker handler writes checkpoints after each stage with marker outputRef
RED:     worker.test.ts assertions updated for new mock shape
RED (EC-5): executeStage('unknown_stage', doc, ctx) throws Error with message containing 'unknown stage'
GREEN:   handler rewrite
REFACTOR: extract a `runIngestPipeline(deps, doc)` private function if handler exceeds 80 LoC
VERIFY:  pnpm --filter @usetheo/rag-api test (worker.test.ts must still pass)
```

#### Acceptance Criteria
- [ ] Worker unit tests GREEN
- [ ] handler reads ≤ 100 LoC (refactor if more)
- [ ] EC-3 mid-stage status check still fires

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN
- [ ] typecheck + lint exit 0

---

### T3.2 — AbortController + setInterval(500) status poll

#### Objective
Per-job AbortController created in handler. Background `setInterval(500)` polls `docsRepo.get(docId).status`; flips `controller.abort()` on `status='deleting'`. Signal threaded through `executeStage('embedding', doc, ctx)` → `embedStage(..., {signal})`. `clearInterval` in `finally`.

#### Evidence
F-dom-8 mandates mid-stage cancellation. `EmbedOptions.signal` already exists. Background polling is the canonical pattern.

#### Files to edit
```
packages/api/src/worker.ts                                         (UPDATE — AbortController + setInterval lifecycle)
packages/api/src/worker.test.ts                                    (UPDATE — abort fixture tests)
packages/api/tests/integration/worker-pipeline-abort.integration.test.ts  (NEW — real-pg abort scenario)
```

#### Deep file dependency analysis
- `worker.ts`: handler now manages `controller: AbortController` + `pollTimer: NodeJS.Timeout`. The handler shape becomes (EC-1 + EC-2 absorbed):
  ```ts
  const controller = new AbortController();
  const pollTimer = setInterval(async () => {
    try {
      // EC-2 absorbed: undefined (row DELETE'd) treated as 'deleting' semantically
      const fresh = await deps.docsRepo.get(docId);
      if (fresh === undefined || fresh.status === 'deleting') {
        controller.abort();
      }
    } catch (err) {
      // EC-1 absorbed: transient pg error MUST NOT silently disable polling.
      // Log + continue; next tick retries. clearInterval still runs in finally.
      deps.logger.error({err, docId}, 'status poll error; continuing');
    }
  }, 500);
  try {
    // ... existing pipeline ...
  } finally {
    clearInterval(pollTimer);
  }
  ```
- Stage routing reads `controller.signal` and threads it to `embedStage` (other stages don't currently honor signal but are fast; future improvement).

#### Deep Dives
- **EC-1 (poll callback try/catch)**: without it, ANY transient pg error during the lifetime of a slow job (slow OpenAI batch, connection drop, statement timeout under load) silently disables abort. The interval keeps firing but unhandled rejections accumulate. With the catch, abort stays armed for next tick.
- **EC-2 (undefined-as-deleting)**: DELETE handler does `deleteAtomic(id, true)` which transitions to `'deleting'` then DELETEs the row. The window between transition and DELETE is microseconds, but in production it WILL happen — the poll's next tick observes `get(docId) === undefined`. Without the extra condition, abort never fires; embedder pays full OpenAI cost for a row that's gone. The condition is one-line; semantics are clear (row absence is treated as the strongest cancel signal).
- Test fixture: vi.useFakeTimers + advance to trigger poll; assert controller.abort() called when status transitions to 'deleting'.
- Integration test: POST /raw → wait for worker to start embed stage (use a long-running stub embedder that delays via setTimeout) → POST DELETE → assert no chunks/embeddings written for the cancelled doc.

#### Tasks
1. Write fake-timer unit tests for poll behavior (RED)
2. Write integration test for end-to-end abort (RED)
3. Implement AbortController + setInterval lifecycle in handler
4. GREEN both test sets
5. REFACTOR: extract `createStatusPollAbort(docsRepo, docId, intervalMs)` if pattern repeats

#### TDD
```
RED (unit):       handler creates AbortController per job
RED (unit):       handler starts setInterval(500) polling status
RED (unit):       handler aborts controller when poll observes status='deleting'
RED (unit):       handler clearInterval in finally even on throw
RED (unit):       embedStage call site receives controller.signal as opts.signal
RED (unit, EC-1): poll callback catches transient pg error (mocked rejection) and continues polling — interval NOT cleared on transient error
RED (unit, EC-1): poll callback transient error is logged via deps.logger.error
RED (unit, EC-2): handler aborts controller when poll observes get(docId) === undefined (row DELETE'd)
RED (unit, EC-7): clearInterval runs when handler returns normally
RED (unit, EC-7): clearInterval runs when handler throws mid-stage
RED (unit, EC-7): clearInterval runs when controller is aborted
RED (unit, EC-9): poll skips abort when status='ready' (terminal — not deleting)
RED (unit, EC-9): poll skips abort when status='failed' (terminal — not deleting)
RED (integration): POST raw + delayed embedder + POST DELETE produces zero chunks for cancelled doc
GREEN:   implementation
REFACTOR: helper extraction if pattern repeats
VERIFY:  pnpm --filter @usetheo/rag-api test + test:integration GREEN
```

#### Acceptance Criteria
- [ ] 5 unit tests + 1 integration test pass
- [ ] `clearInterval` runs on success AND throw paths (`finally` verified)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN
- [ ] typecheck + lint exit 0

---

### T3.3 — `tokenBucket.consume` moved INTO `embedStage`

#### Objective
Current `worker.ts:165-168` (F-wire-1 BLOCKER fix) calls `consume(embedKey, 1)` at stage-iteration boundary. Move INTO `embedStage` per Q3. Worker still injects `tokenBucket` + `embedKey` into `embedStage` deps.

#### Evidence
Codebase shows the consume call at worker level. Decision Q3 (grill) relocates it.

#### Files to edit
```
packages/api/src/worker.ts                                         (UPDATE — remove consume call; pass tokenBucket via embedStage deps)
packages/api/src/worker.test.ts                                    (UPDATE — assertion moves to embedStage call site)
```

#### Deep file dependency analysis
- The consume call already happens (F-wire-1 fix); we're relocating, not adding.
- `embedStage` (T1.3) already declares optional `tokenBucket` + `embedKey` deps; worker just passes them via `executeStage('embedding', doc, ctx)`'s deps closure.

#### Deep Dives
- Backward compat: if `deps.tokenBucket` is undefined (test scenario), embedStage skips the consume call (T1.3 already enforced). No behavior change for tests that don't inject a bucket.

#### Tasks
1. Remove the hardcoded `consume` from worker.ts
2. Update worker.test.ts to assert consume is called inside embedStage (not at worker level)
3. Verify GREEN

#### TDD
```
RED:     worker no longer calls tokenBucket.consume directly
RED:     embedStage receives tokenBucket + embedKey from worker's deps closure
GREEN:   implementation
VERIFY:  pnpm --filter @usetheo/rag-api test GREEN
```

#### Acceptance Criteria
- [ ] worker.ts no longer references `tokenBucket.consume` directly
- [ ] embedStage call site receives bucket via deps

#### DoD
- [ ] Tests GREEN
- [ ] typecheck + lint exit 0

---

### T3.4 — `listCompletedStages` skip-on-retry usage REMOVED

#### Objective
Remove the `for-of` skip from worker's STAGES iteration (`worker.ts:155-159`). Per Q6 + ADR D2, with honest in-memory retry, this code was cosmetic. `readCheckpoints` retained for audit (other callers must exist).

#### Evidence
F-arch-4 fix in R4.1.3 batch 1 added the skip. With Q2 (honest in-memory) + storeStage idempotency, retry IS safe to re-run; the skip would falsely promise cost-saving.

#### Files to edit
```
packages/api/src/worker.ts                                         (REMOVE — listCompletedStages call + skip)
packages/api/src/worker.test.ts                                    (REMOVE — F-arch-4 skip-on-retry test or mark superseded)
```

#### Deep file dependency analysis
- The Set + filter logic from worker.ts:156-159 is removed
- Test that asserted skip on completed stages is REMOVED (or rewritten to assert NO skip happens — current contract)

#### Deep Dives
- `readCheckpoints` on `CheckpointsRepository` interface is RETAINED (audit-only). Verify no other production caller — if none, mark interface method with `@audit-only` JSDoc.
- Backlog `r4-api-documents-retry-economy` re-introduces consultation; AC for that slice cites this removal as starting point.

#### Tasks
1. Remove the skip block
2. Remove or rewrite the F-arch-4 skip test
3. Verify GREEN

#### TDD
```
RED:     worker no longer calls listCompletedStages in the iteration loop
RED:     worker DOES call writeCheckpoint after each stage (preserved for audit)
GREEN:   removal
REFACTOR: add @audit-only JSDoc on CheckpointsRepository.readCheckpoints
VERIFY:  pnpm --filter @usetheo/rag-api test GREEN
```

#### Acceptance Criteria
- [ ] worker.ts no longer references `listCompletedStages`
- [ ] writeCheckpoint still fires after each stage

#### DoD
- [ ] Tests GREEN
- [ ] CHANGELOG documents F-arch-4 supersession (T6.1)

---

## Phase 4: Api — remove placeholder boot gate

**Objective:** drop the `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` fail-closed boot check from `bootWorker`. With real `executeStage` in place, the gate's safety function is fulfilled by the implementation.

### T4.1 — `bootWorker` drops the env check

#### Objective
Remove the `if (deps.env['THEORAG_ALLOW_PLACEHOLDER_WORKER'] !== '1') { log.error(...); exit(1); return; }` block from `bootWorker` (`packages/api/src/worker.ts` around line 326-340 per rc.11 layout).

#### Evidence
The gate was shipped in R4.1.3 batch 5 (commit `5d4ae71`) as F-arch-1 fix. With real pipeline wiring in Phase 3, the gate's purpose disappears.

#### Files to edit
```
packages/api/src/worker.ts                                         (REMOVE — env check + error message block)
packages/api/src/worker-boot.test.ts                               (REMOVE — F-arch-1 placeholder-gate test or repurpose)
```

#### Deep file dependency analysis
- worker.ts boot block: ~10 LoC of env check + console.error removed
- worker-boot.test.ts: the "exits 1 when THEORAG_ALLOW_PLACEHOLDER_WORKER is not set" test must be DELETED (or repurposed to assert the gate is GONE — defensive).

#### Deep Dives
- THEORAG_ACK_NO_AUTH=1 gate (F-dom-5) STAYS until `r4-api-documents-tenancy-and-authz` ships — clear separation.
- CHANGELOG `[Unreleased] § Removed` entry mentions the env removal for operator awareness.

#### Tasks
1. Remove the env check block
2. Delete the corresponding test
3. Verify bootWorker still validates other preconditions (pool + queue available)

#### TDD
```
RED:     test_bootworker_no_longer_requires_THEORAG_ALLOW_PLACEHOLDER_WORKER (defensive — assert that ENV unset does NOT trigger exit)
GREEN:   remove the check
REFACTOR: clean up the comment block referencing the deleted gate
VERIFY:  pnpm --filter @usetheo/rag-api test GREEN
```

#### Acceptance Criteria
- [ ] grep `THEORAG_ALLOW_PLACEHOLDER_WORKER` in `packages/api/` returns ZERO matches in `src/` (test files must keep historical mention)
- [ ] Worker boots without the env set
- [ ] Other fail-closed gate (THEORAG_ACK_NO_AUTH on server.ts) UNTOUCHED

#### DoD
- [ ] Tests GREEN
- [ ] CHANGELOG `[Unreleased] § Removed` entry added

---

## Phase 5: Tests + dogfood

**Objective:** integration test the full worker pipeline against real pgvector + stub embedder; integration test mid-stage abort; extend `s002` dogfood with the Goal-metric sub-case using real OpenAI.

### T5.1 — Worker pipeline integration test (real pgvector + stub embedder)

#### Objective
NEW integration test asserts: POST raw → worker picks up job → executes parse+chunk+embed+store → documents.status='ready' → SELECT chunks WHERE document_id > 0 → SELECT embeddings WHERE chunk_id IN (...) > 0.

#### Evidence
Existing `documents-pg.integration.test.ts` exercises HTTP surface but doesn't actually run the worker. This test runs worker via `setupWorker()` + injects a real queue + stub embedder (no OpenAI cost in integration).

#### Files to edit
```
packages/api/tests/integration/worker-pipeline.integration.test.ts  (NEW)
```

#### Deep file dependency analysis
- Test setup: real pg.Pool + real pg-boss (THEORAG_PG_URI required) + stub embedder + stub loader + stub chunker.
- Test flow: enqueue ingest_document job → setupWorker handles it → assert chunks + embeddings inserted under doc_id.

#### Deep Dives
- Stub embedder uses `createStubEmbedder()` — deterministic vectors, no network.
- Test gates by THEORAG_PG_URI (skipped when env absent — mirrors existing `describeIntegration` pattern).

#### Tasks
1. Author 1 RED integration scenario
2. Verify GREEN against real pgvector

#### TDD
```
RED (integration): full worker pipeline produces N chunks + N embeddings for a TXT doc of N paragraphs
GREEN:   stage routing + lib stages compose correctly
VERIFY:  pnpm --filter @usetheo/rag-api test:integration GREEN
```

#### Acceptance Criteria
- [ ] 1 integration scenario passes
- [ ] Test skipped (not failed) when THEORAG_PG_URI absent

#### DoD
- [ ] test:integration GREEN

---

### T5.2 — Worker pipeline abort integration test

#### Objective
NEW integration test asserts: POST raw → worker enters embed stage with a delayed embedder → POST DELETE → controller.abort() fires within 500ms (next poll tick) → worker exits embed stage → zero chunks for cancelled doc.

#### Evidence
F-dom-8 absorbed by D3 in this plan. Integration coverage is required for cycle-review.

#### Files to edit
```
packages/api/tests/integration/worker-pipeline-abort.integration.test.ts  (NEW — also covered by T3.2 in part; consolidate here)
```

#### Deep file dependency analysis
- Uses a custom slow embedder fixture (`createSlowStubEmbedder({delayMs: 5000})`) so the DELETE can land mid-batch.
- Asserts via SELECT: zero chunks for the cancelled doc_id after worker exits.

#### Tasks
1. Author 1 RED scenario
2. Verify GREEN

#### TDD
```
RED (integration): DELETE during slow embedder yields zero chunks for cancelled doc
GREEN:   AbortController + setInterval poll wired
VERIFY:  pnpm --filter @usetheo/rag-api test:integration GREEN
```

#### Acceptance Criteria
- [ ] 1 integration scenario passes
- [ ] Test isolated from main pipeline test (own fixture)

#### DoD
- [ ] test:integration GREEN

---

### T5.3 — Dogfood `s002` sub-case 5 `worker_pipeline_full_loop_observed` (Goal metric)

#### Objective
Extend `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` with a NEW sub-case 5: POST raw TXT → poll documents.status → wait ≤30s for status='ready' → SELECT count(chunks) WHERE document_id > 0 → SELECT count(embeddings) > 0 → record `openai_cost_usd > 0` in evidence file. **This is the Goal metric.**

#### Evidence
R4.1.3 plan Risk 10 (Goal renegotiation) declared that until this slice ships, the original Goal (`chunks+embeddings counts > 0`) is unobservable. This sub-case resolves Risk 10.

#### Files to edit
```
packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts   (EXTEND — add sub-case 5)
packages/api/dogfood/scenarios/s002-document-ingest-async/expected.md   (UPDATE — document sub-case 5)
packages/api/dogfood/runner.ts                                          (no change expected — runner is generic)
```

#### Deep file dependency analysis
- Sub-case 5 needs real OPENAI_API_KEY (env-gated; skipped-as-passed when absent, like existing sub-case 4).
- Adds polling loop with 1s interval, max 30s timeout.
- Records `openai_cost_usd` field in evidence file (computed from `result.usage.total_tokens` × text-embedding-3-small price per 1M tokens).

#### Deep Dives
- Cost estimate: 100 chunks × 100 tokens avg × $0.02/1M = ~$0.0002 per dogfood run. DOGFOOD_USD_CAP defaults to absent (no cap); operator can set $0.10 ceiling.
- Polling implementation: simple `for (i of 30) { sleep 1000; check status }`.

#### Tasks
1. Add sub-case 5 implementation
2. Update `packages/api/dogfood/scenarios/s002-document-ingest-async/expected.md`
3. Run locally with real key → DOGFOOD_PASS
4. Verify regression: sub-case 5 is skipped-as-passed when OPENAI_API_KEY absent (no false fail)

#### TDD
```
RED (scenario): sub-case 5 asserts SELECT count(chunks) WHERE document_id = $1 returns ≥ 1
RED (scenario): sub-case 5 asserts SELECT count(embeddings) WHERE chunk_id IN (...) returns ≥ 1
RED (scenario): sub-case 5 asserts openai_cost_usd > 0 (when OPENAI_API_KEY set)
RED (scenario): sub-case 5 skipped-as-passed when OPENAI_API_KEY absent
RED (scenario, EC-11): sub-case 5 on 30s polling timeout emits error field including 'polling exhausted; last observed status=<status>' so operator can debug without re-running
GREEN:   real lib pipeline wires through worker
VERIFY:  SLICE_SLUG=r4-api-worker-pipeline-wiring THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run → DOGFOOD_PASS
```

#### Acceptance Criteria
- [ ] Sub-case 5 added + passes locally
- [ ] Evidence file at `.claude/knowledge-base/dogfood/evidence/{date}-r4-api-worker-pipeline-wiring/run.json` includes `openai_cost_usd > 0`
- [ ] Backward compat: dogfood-run without SLICE_SLUG still passes (sub-case 5 skipped-as-passed for legacy)

#### DoD
- [ ] Goal metric achieved (DOGFOOD_PASS with sub-case 5)

---

## Phase 6: Docs + R4.1.3 plan amendment

**Objective:** materialize honesty notes in CHANGELOG, release notes, R4.1.3 plan amendment, and backlog updates.

### T6.1 — CHANGELOG entries

#### Objective
Update `CHANGELOG.md` `[Unreleased]` with:
- `§ Added` — real lib pipeline composition; AbortController mid-stage cancel
- `§ Changed` — **BREAKING** `IngestInput.doc_id` required (callout MAJOR-ish for lib semver, but project still in 0.0.0-rc.x so absorbed via rc bump)
- `§ Removed` — `THEORAG_ALLOW_PLACEHOLDER_WORKER` env gate; worker's `listCompletedStages` skip-on-retry (F-arch-4 superseded)
- `§ Fixed` — R4.1.3 plan Risk 7 (placeholder fake-ready) + Risk 10 (Goal renegotiation) resolved

#### Files to edit
```
CHANGELOG.md                                                       (UPDATE)
```

#### Tasks
1. Append entries to `[Unreleased]` sections

#### Acceptance Criteria
- [ ] All 4 sections updated
- [ ] Lines link to backlog slugs for context

#### DoD
- [ ] CHANGELOG committed

---

### T6.2 — R4.1.3 plan amendment

#### Objective
Edit `.claude/knowledge-base/plans/r4-api-documents-plan.md` (in place) to mark Risk 7 + Risk 10 as **RESOLVED by r4-api-worker-pipeline-wiring (commit SHA TBD)**. Do NOT rewrite the plan; just amend the Accepted Risks section.

#### Files to edit
```
.claude/knowledge-base/plans/r4-api-documents-plan.md              (AMEND — Risk 7 + Risk 10 → RESOLVED notes)
```

#### Tasks
1. Locate Risk 7 + Risk 10 in plan
2. Prepend `**RESOLVED by r4-api-worker-pipeline-wiring rc.12 commit ${SHA}**:` line to each

#### Acceptance Criteria
- [ ] Both risks marked
- [ ] No other plan content changed (preserve commit history)

#### DoD
- [ ] Plan amendment committed

---

### T6.3 — Backlog update (`.claude/knowledge-base/backlog.md`)

#### Objective
Mark `r4-api-worker-pipeline-wiring` slice as DONE in `.claude/knowledge-base/backlog.md`; preserve the historical entry with a date stamp.

#### Files to edit
```
.claude/knowledge-base/backlog.md                                  (UPDATE — mark slice DONE)
```

#### Tasks
1. Add `**Status:** DONE 2026-06-06 (commit SHA TBD)` line under the slice's section
2. Move slice section to a "## Recently completed" sub-section at the bottom of the file IF the section exists; otherwise create

#### Acceptance Criteria
- [ ] Slice marked DONE with date + SHA

#### DoD
- [ ] Backlog committed

---

## Coverage Matrix

Every original requirement/gap maps to at least one task. 100% coverage is required (per `plan-confidence-golden-rule.md`).

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Replace placeholder `executeStage` with real lib composition (slice headline) | T3.1, T1.1, T1.2, T1.3, T1.4 | 4 stage closures + worker switch |
| 2 | F-arch-1 boot gate removed (`THEORAG_ALLOW_PLACEHOLDER_WORKER=1`) | T4.1 | Env check dropped from bootWorker |
| 3 | F-arch-1 backlog AC (a): raw SELECT chunks+embeddings > 0 | T5.3 | s002 sub-case 5 |
| 4 | F-arch-1 backlog AC (b): Embedder AbortSignal mid-stage cancellation | T3.2, T5.2 | AbortController + status poll + integration test |
| 5 | F-arch-1 backlog AC (c): token-bucket consume BEFORE embedding stage | T3.3, T1.3 | Moved INTO embedStage |
| 6 | Q2 — honest in-memory retry; storeStage idempotency via ON CONFLICT | T1.4 | ADR D2 + D5 materialized |
| 7 | Q6 — listCompletedStages skip removed (F-arch-4 superseded) | T3.4 | Removed; readCheckpoints kept for audit |
| 8 | Q7 — `IngestInput.doc_id` required (controlled breaking change) | T2.2, T2.3 | Type system + runtime guard + in-tree updates |
| 9 | R4.1.3 plan Risk 7 (placeholder fake-ready) RESOLVED | T4.1, T6.2 | Boot gate gone + plan amended |
| 10 | R4.1.3 plan Risk 10 (Goal renegotiation) RESOLVED | T5.3, T6.2 | Goal metric observable + plan amended |
| 11 | F-dom-8 mid-stage cancellation (in R4.1.3 review) | T3.2, T5.2 | AbortController + integration |
| 12 | F-xval-4 (token-bucket orphan flag during R4.1.3 review) | T3.3, T1.3 | Real consumer wired |
| 13 | R1.5 backward compat (Q5) | T2.1, T2.3 | Orchestrator surface preserved; consumers updated atomically |
| 14 | Unbreakable Rule 11 (YAGNI) — no BlobStore, no chunk-content SHA | n/a | Out-of-scope; backlog `r4-api-documents-retry-economy` |
| 15 | Wiring triad per new public export (parseStage / chunkStage / embedStage / storeStage) | T1.1, T1.2, T1.3, T1.4, T2.1, T5.1, T5.3 | T1.1-T1.4 add caller (`ingestImpl` orchestrator at T2.1) + integration test (T5.1) + runtime metric (s002 sub-case 5 at T5.3) per `code-quality-golden-rule.md` |
| 16 | EC-1 — poll callback transient pg error must not silently disable abort | T3.2 | try/catch wrapper in poll callback; log + continue |
| 17 | EC-2 — poll observes `get()===undefined` (row DELETE'd) must trigger abort | T3.2 | `fresh === undefined \|\| fresh.status === 'deleting'` condition |
| 18 | EC-3 — storeStage 23503 FK violation handled gracefully (no DLQ noise) | T1.4, T2.1 | Lib `_internal/pg-errors.ts` + sentinel `{aborted: true}` return + orchestrator skip-status |
| 19 | EC-4 — doc_id runtime guard rejects whitespace-only string | T2.2 | `trim().length === 0` check |
| 20 | EC-5 — worker switch needs default throw on unknown stage | T3.1 | `default: throw new Error(...)` arm |
| 21 | EC-6/7/8/9/10/11 — SHOULD TEST coverage | T1.3, T1.4, T2.1, T3.2, T5.3 | Tests added to existing tasks' TDD sections |
| 22 | EC-12/13/14/15/16/17 — DOCUMENT items absorbed as Accepted Risks | T6.1, T6.2 | T6.1 CHANGELOG + T6.2 amendment cross-reference; Risks 6-11 added to `## Accepted Risks` (no separate task — risk documentation is plan-level) |

**Coverage: 22/22 gaps (100%)**

## Global Definition of Done

- [ ] All 7 phases (P0-P6) completed
- [ ] All workspace tests GREEN — `pnpm -r test` (rag 288 + new stage tests + api 133 + 1 todo + new tests)
- [ ] `pnpm --filter @usetheo/rag typecheck` exit 0
- [ ] `pnpm --filter @usetheo/rag lint` exit 0
- [ ] `pnpm --filter @usetheo/rag-api typecheck` exit 0
- [ ] `pnpm --filter @usetheo/rag-api lint` exit 0
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN (new worker-pipeline + worker-pipeline-abort tests)
- [ ] `pnpm --filter @usetheo/rag test:integration` GREEN (existing e2e tests UPDATED for doc_id)
- [ ] File-size budget respected (every new/changed file ≤ 500 LoC per `.claude/rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6); BREAKING marked in `§ Changed`
- [ ] Backward compat: dogfood-run without SLICE_SLUG still passes (s002 sub-case 5 skipped-as-passed)
- [ ] **Plan-specific criteria:**
  - [ ] `SLICE_SLUG=r4-api-worker-pipeline-wiring THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` → **DOGFOOD_PASS** with sub-case 5 (Goal metric)
  - [ ] Evidence file at `.claude/knowledge-base/dogfood/evidence/{date}-r4-api-worker-pipeline-wiring/run.json` with `outcome: pass` AND `openai_cost_usd > 0`
  - [ ] R4.1.3 plan Risk 7 + Risk 10 marked RESOLVED (T6.2)
  - [ ] `.claude/knowledge-base/backlog.md` marks this slice DONE (T6.3)
- [ ] **Runtime-metric proof**: `openai_cost_usd > 0` observed in evidence (first slice to validate full OpenAI cycle); also `chunks_count > 0 AND embeddings_count > 0` in s002 evidence
- [ ] **Plan archived**: after `/review` returns `READY_TO_MERGE` AND the PR has been merged, move this plan to `.claude/knowledge-base/plans/completed/r4-api-worker-pipeline-wiring-plan.md`

## Accepted Risks

**Risk 1 — POST `/retry` re-pays OpenAI cost** (Q2 + ADR D2). Documented behavior; user-initiated retry only. Backlog `r4-api-documents-retry-economy` for future BlobStore-backed economy.

**Risk 2 — In-memory inter-stage envelopes** (T3.1 Deep Dives). Typical docs (≤ 100 chunks, 1536-dim) fit comfortably. Multi-thousand-chunk docs must pressure memory → backlog `r4-api-documents-streaming-pipeline`.

**Risk 3 — Background `setInterval(500)` poll adds ~2 SELECT/sec per active job** (T3.2 + EC-16 absorbed). Bounded by EC-4 single-worker cap; trivial load. Replaced by Postgres NOTIFY/LISTEN in a future scale-out if measured RPS becomes a concern.

**Risk 4 — Lib `IngestInput.doc_id` is a BREAKING change** (T2.2 + ADR D4). Only in-tree consumers exist (2 files); updated atomically in T2.3. External consumers don't exist yet (R1.5 was internal-only release). CHANGELOG marks BREAKING for `@usetheo/rag` semver discipline; project in pre-release (0.0.0-rc.x) absorbs.

**Risk 5 — Other fail-closed gate `THEORAG_ACK_NO_AUTH=1` remains** (out-of-scope). Production not fully unblocked until `r4-api-documents-tenancy-and-authz` ships. Slice removes ONE of TWO gates.

**Risk 6 (EC-12 absorbed) — Lib stages trust `doc_id` to refer to an existing row**: per ADR D4, api handler is the sole owner of documents row creation. Lib stages have no way (and must not have) to cheaply validate row existence — that would be a SELECT-before-INSERT pattern doubling round-trips. If a buggy caller passes a non-existent `doc_id`, storeStage hits FK 23503 loudly. EC-3 absorption (T1.4 graceful 23503 catch returning `{aborted: true}` sentinel) handles the race-case cleanly. No additional code needed in lib.

**Risk 7 (EC-13 absorbed) — Dogfood sub-case 5 cost cap honored via existing `DOGFOOD_USD_CAP` env**: `dogfood-run-golden-rule.md § 2` already defines `DOGFOOD_USD_CAP` semantics (emits `DOGFOOD_PASS_WITH_CAVEATS` when run cost > cap). The runner's existing instrumentation applies; this slice doesn't need new cap logic. Operator sets `DOGFOOD_USD_CAP=0.10` to bound a single dogfood-run cost.

**Risk 8 (EC-14 absorbed) — AbortController.abort() called multiple times during fast status transitions is safe**: Web spec — `AbortController.abort()` is idempotent. The `setInterval` poll must observe `deleting` on two consecutive ticks before the embedder unwinds; both calls are benign.

**Risk 9 (EC-15 absorbed) — Concurrent `storeStage` on same `doc_id` serializes via Postgres unique idx**: worker contract is one-active-job-per-doc (pg-boss `singletonKey: docId` is NOT set today but this is moot under R4.1.3 EC-4 single-worker MVP cap). If somehow two storeStage calls hit the same doc simultaneously, they serialize on `(document_id, index)` UNIQUE idx — one writes, the other observes ON CONFLICT path. Acceptable per ADR D5.

**Risk 10 (EC-17 absorbed) — Embedder vector dimension mismatch caught at orchestrator boundary**: `ingestImpl` retains the existing dim-mismatch defensive guard between embedStage and storeStage (per T2.1 Deep Dives). pgvector column rejects wrong-dim inserts at the DB level too as a belt-and-suspenders. No additional check in storeStage itself.

**Risk 11 (EC-3 propagation) — Lib `_internal/pg-errors.ts` duplicates api's `isForeignKeyViolation` helper**: T1.4 duplicates the ~10-LoC helper at lib boundary because lib MUST NOT import from api (DIP). Rule of 3 IS NOT YET triggered (only 2 consumers — api + lib). Per Inquebrável Rule 11, duplicate now; extract to shared package when a 3rd consumer emerges (e.g., `@usetheo/rag-schema` per ADR 0005 promotion).

**OVERRIDE 1 (logged per cycle-auto-plan soft gate #2)**: `/discover-plan` skipped (`--depth=none` override against recommended `full`). Justification: `/grill-me` already performed the discovery work against the in-tree codebase (R1.5 pipeline + R4.1.3 worker scaffold are known prior art); external discover would produce a blueprint about generic queue+worker patterns we already implemented. Confidence start: 30/MED-LOW; expected `/plan-confidence` cap: SHIPPABLE_WITH_CAVEATS due to no blueprint citation.

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER all implementation phases are complete. The plan is NOT done until this passes.

### Execution

```bash
# 1. Workspace tests
pnpm -r test

# 2. Per-package typecheck + lint
pnpm --filter @usetheo/rag typecheck
pnpm --filter @usetheo/rag lint
pnpm --filter @usetheo/rag-api typecheck
pnpm --filter @usetheo/rag-api lint

# 3. Integration tests against real pgvector
THEORAG_PG_URI=... pnpm --filter @usetheo/rag test:integration
THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration

# 4. R1.5 e2e dogfood (verifies backward compat of pipeline.ingest surface with doc_id update)
THEORAG_PG_URI=... OPENAI_API_KEY=... bash packages/rag/scripts/dogfood-pipeline-e2e.sh

# 5. R4.1.3 slice dogfood with this slice's metric
SLICE_SLUG=r4-api-worker-pipeline-wiring THEORAG_PG_URI=... OPENAI_API_KEY=... \
  pnpm --filter @usetheo/rag-api dogfood-run
```

### Acceptance Criteria

- [ ] `pnpm -r test` GREEN (all suites)
- [ ] All typecheck + lint exit 0
- [ ] All integration tests GREEN
- [ ] R1.5 e2e dogfood exits 0 (backward compat of `pipeline.ingest` surface preserved with doc_id update)
- [ ] R4.1.3 slice dogfood → DOGFOOD_PASS with sub-case 5 (Goal metric)
- [ ] **Runtime-metric proof**: `openai_cost_usd > 0` in evidence file
- [ ] `/code-quality r4-api-worker-pipeline-wiring` returns PASS or PASS_WITH_CAVEATS
- [ ] `/review r4-api-worker-pipeline-wiring` returns READY_TO_MERGE

### If Validation Fails

1. Identify which failures are caused by this slice vs pre-existing
2. Fix all slice-caused failures before declaring complete
3. Re-run the validation chain to confirm fixes
4. Pre-existing issues logged in PR description; do NOT block plan completion
