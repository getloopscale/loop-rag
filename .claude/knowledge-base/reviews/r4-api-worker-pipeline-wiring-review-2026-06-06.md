# Review: r4-api-worker-pipeline-wiring

**Date:** 2026-06-06
**Branch:** develop (diff base `origin/main`)
**Plan:** `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.1 (attestation `a044abb2...`)
**Reviewers (spawned agents):** 6 — architecture · tests · wiring · cross-validation · domain-data-pipeline · domain-infrastructure
**Findings:** **73 total** — **BLOCKER: 7** · HIGH: 14 · MEDIUM: 16 · LOW: 8 · INFO: 28
**Verdict:** **NEEDS_FIXES**

> The `consolidate_findings.py` script emitted a false `READY_TO_MERGE` stub (YAML parser drift — sibling-cycle aggregator bug previously surfaced as `aggregator_bug_suspected` in the judge-codex review-of-review pattern). This report is the corrected consolidation produced manually from the agent outputs.

---

## Why NEEDS_FIXES — the BLOCKER cluster

Multiple BLOCKERs converge on **three** structural defects that must be resolved before merge:

1. **Goal SMART metric unmeasurable** (F-wire-1 / F-xval-1 / F-dom-pipe-1 / F-inf-1) — sub-case 5 `worker_pipeline_full_loop_observed` fails because the dogfood runner injects a NO-OP fake queue; `openai_cost_usd > 0` is hardcoded to 0. The slice's contract is unmet.
2. **T3.2 RED tests entirely missing** (F-tests-1 / F-xval-3 / F-dom-pipe-2) — the 12 unit tests declared for AbortController + setInterval(500) + EC-1/EC-2/EC-7/EC-9 lifecycle are absent. The most behaviorally subtle code in the slice ships untested.
3. **Worker handler has NO catch for stage errors** (F-inf-2) — `try { ... } finally { clearInterval }` with no `catch` means any thrown stage error propagates to pg-boss DLQ but `documents.status` stays `'processing'` forever. The `processing → failed` state-machine transition is dead code; POST /retry depends on `failed` lane, also dead in practice.

Plus 4 additional BLOCKER cluster items (integration tests promised but not written; abort-mid-stage scenario wrong shape).

---

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 7 |
| HIGH | 14 |
| MEDIUM | 16 |
| LOW | 8 |
| INFO | 28 |
| **TOTAL** | **73** |

Per agent:

| Agent | BLOCKER | HIGH | MEDIUM | LOW | INFO | Total |
|---|---|---|---|---|---|---|
| architecture | 0 | 0 | 1 | 0 | 20 | 21 |
| tests | 1 | 4 | 2 | 2 | 3 | 12 |
| wiring | 1 | 2 | 3 | 1 | 1 | 8 |
| cross-validation | 1 | 3 | 3 | 1 | 1 | 9 |
| domain-data-pipeline | 2 | 3 | 4 | 3 | 1 | 13 |
| domain-infrastructure | 2 | 2 | 3 | 1 | 2 | 10 |
| **TOTAL** | **7** | **14** | **16** | **8** | **28** | **73** |

---

## BLOCKER findings (must fix before merge)

### F-wire-1 / F-xval-1 / F-dom-pipe-1 / F-inf-1: Goal SMART metric not achieved (4-agent convergence)

- **Severity:** BLOCKER
- **Files:** `packages/api/dogfood/runner.ts:240-242`, `packages/api/dogfood/_helpers/pg-bound-slugs.ts:31`, sub-case 5 of `s002-document-ingest-async/scenario.ts`
- **Plan reference:** Goal SMART line + Global DoD § Runtime-metric proof
- **Evidence:**
  - `pg-bound-slugs.ts:31` → `requiresFakeQueue('r4-api-worker-pipeline-wiring') === true` → runner injects no-op queue
  - Evidence file `2026-06-06-152154-r4-api-worker-pipeline-wiring/run.json`:
    ```
    worker_pipeline_full_loop_observed: polling exhausted; last observed status=pending
    openai_cost_usd: 0
    ```
  - Plan Goal: "...DOGFOOD_PASS with a new sub-case `worker_pipeline_full_loop_observed` returning **true**" + Global DoD "`openai_cost_usd > 0` in evidence"
  - Slice's own CHANGELOG honestly discloses this gap; backlog declares `r4-api-dogfood-worker-subprocess` for the closure.
- **Recommended action:** Pick one:
  - **(A) Spawn worker subprocess from runner.ts** (~120 LoC; resolves Goal at slice level — child process boots worker.ts; runner waits on PORT readiness; assertion exercises real pg-boss + real OpenAI)
  - **(B) Amend plan v1.2 + CHANGELOG** to explicitly renegotiate Goal to "integration-test level proof" + accept `r4-api-dogfood-worker-subprocess` as dogfood-level closure. PR description MUST surface this renegotiation.

### F-tests-1 / F-xval-3 / F-dom-pipe-2: 12 RED unit tests for AbortController + poll lifecycle missing (3-agent convergence)

- **Severity:** BLOCKER
- **File:** `packages/api/src/worker.test.ts` (absence of 12 declared tests)
- **Plan reference:** T3.2 TDD section (plan v1.1 line 743-757)
- **Evidence:** Plan T3.2 declares 12 specific RED tests; ZERO exist:
  - `handler creates AbortController per job`
  - `handler starts setInterval(500) polling status`
  - `handler aborts controller when poll observes status='deleting'`
  - `handler clearInterval in finally even on throw`
  - `embedStage call site receives controller.signal as opts.signal`
  - `EC-1 — poll callback catches transient pg error + continues`
  - `EC-1 — poll callback transient error logged via deps.logger.error`
  - `EC-2 — aborts when get(docId) === undefined`
  - `EC-7 — clearInterval runs when handler returns normally`
  - `EC-7 — clearInterval runs when handler throws mid-stage`
  - `EC-7 — clearInterval runs when controller is aborted`
  - `EC-9 — poll skips abort when status='ready' (terminal)`
  - `EC-9 — poll skips abort when status='failed' (terminal)`
- **Recommended action:** Implement the 13 tests verbatim per plan T3.2 TDD section. Use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync(500)` to drive the poll. Mock `docsRepo.get` per scenario.

### F-inf-2: Worker handler has NO catch for stage errors → processing→failed transition unreachable

- **Severity:** BLOCKER
- **File:** `packages/api/src/worker.ts:178-261`
- **Plan reference:** Ingest state-machine `processing → failed` lane + POST /retry endpoint dependency
- **Evidence:** The new handler wraps STAGES loop in `try { ... } finally { clearInterval(pollTimer); }` — NO `catch`. Stage throws propagate to pg-boss DLQ; documents row stays `'processing'` forever. Production state-machine `failed` lane is dead code; POST /retry depending on `failed` lane is also dead in practice.
- **Recommended action:** Add `catch (err) { try { await deps.docsRepo.update(docId, {status: 'failed'}); ... webhook... } catch {} throw err; }` between try and finally. Add unit test verifying the failed transition path.

### F-tests-2 / F-wire-4 / F-xval-4: T1.4 store-stage integration test missing (3-agent convergence)

- **Severity:** BLOCKER (cluster — ADR D5 central correctness)
- **File:** `packages/rag/tests/integration/pipeline/store-stage.integration.test.ts` (does not exist)
- **Plan reference:** T1.4 TDD section + ADR D5 (idempotency via ON CONFLICT)
- **Evidence:** Plan T1.4 declared 4 RED integration tests at this path:
  - re-running storeStage same input → NO duplicate chunks
  - re-running storeStage same input → NO duplicate embeddings
  - EC-8 — RETURNING id arrays byte-equal after sort
  - EC-3 — DELETE document row mid-storeStage → returns `{aborted: true}` (no throw)
  
  Unit tests with pg-fake cover SQL emission; the actual real-pgvector idempotency under concurrent execution is unproven.
- **Recommended action:** Create the file + execute against real pgvector. Use `setupCleanDb` + `getPool` helpers already in place.

### F-wire-2 / F-xval-2 / F-dom-pipe-3 / F-inf-3: T5.2 abort integration test wrong shape (4-agent convergence)

- **Severity:** BLOCKER (cluster — F-dom-8 mid-stage cancellation is the central safety claim of T3.2)
- **File:** `packages/api/tests/integration/worker-pipeline.integration.test.ts:121-155` (mislabeled "T5.2 + EC-7" test only exercises pre-stage early-return)
- **Plan reference:** T5.2 (plan v1.1 line 1014-1042)
- **Evidence:** Current test seeds doc as `'deleting'` BEFORE invoking handler — exercises `worker.ts:181` early-return, NOT the AbortController + setInterval + signal-propagation chain. The required scenario (slow embedder + DELETE mid-flight + controller.abort() observed) was never written.
- **Recommended action:** Either rename current test to "EC-3 pre-handler skip" + create NEW file `worker-pipeline-abort.integration.test.ts` with slow-embedder + mid-flight DELETE scenario. The signal-propagation contract (`embedder.embedBatch({signal})` → `undici.fetch` cancellation) needs proof.

---

## HIGH findings (14 — selected)

### F-tests-5: Sub-case 5 never asserts `openai_cost_usd > 0`
- **File:** `dogfood/scenarios/s002-document-ingest-async/scenario.ts` sub-case 5
- **Plan reference:** Global DoD § Runtime-metric proof + ADR D5 absorbed
- **Evidence:** Sub-case 5 asserts `chunks > 0` + `embeddings > 0` but NOT `openai_cost_usd > 0`. Contract not enforced even on happy path.
- **Recommended action:** Add assertion that fails when `evidence.openai_cost_usd === 0 && OPENAI_API_KEY-present`.

### F-tests-6 / F-wire-6 / F-dom-pipe-5: worker-stage-executor.ts has no unit test file
- **File:** `packages/api/src/worker-stage-executor.test.ts` (absence)
- **Evidence:** 168 LoC NEW module with 7 throw sites (incl. EC-5 default branch) ships with zero unit tests.
- **Recommended action:** Create unit tests covering: switch dispatching to each stage, EC-5 default throw, raw_content missing throw, source_type='url' not-supported throw, embedder selection by OPENAI_API_KEY presence.

### F-xval-5: ingest.ts is 144 LoC vs ≤ 60 LoC budget
- **File:** `packages/rag/src/pipeline/ingest.ts`
- **Plan reference:** T2.1 "ingest.ts ≤ 60 LoC final"
- **Recommended action:** Extract validation helpers to `_internal/`, OR amend plan with rationale for the increase.

### F-inf-4: Env knobs `LOOPKNOWLEDGE_EMBED_RPM` / `LOOPKNOWLEDGE_EMBED_BURST` lack validation
- **File:** `packages/api/src/worker-stage-executor.ts:51-54`
- **Evidence:** `Number(env['...'] ?? 3000)` — typo gives NaN; bucket math silently breaks.
- **Recommended action:** `Number.isFinite(parsed) && parsed > 0` check; throw at boot otherwise.

### F-dom-pipe-4: `Loader<Buffer>` contract violated
- **File:** `packages/api/src/worker-stage-executor.ts:107`
- **Evidence:** TXT loader signature is `Loader<Buffer>` per R1.1. Executor passes `rawContent: string`. Works via JS coincidence; type-level wrong.
- **Recommended action:** `Buffer.from(rawContent, 'utf8')` cast at call site.

### Other HIGH findings (8 more)
F-arch-12 (PipelineCtx `unknown` types + casts); F-tests-3 (T5.2 mislabeled); F-wire-5 (`dogfood-pipeline-e2e.sh` referenced but missing); F-xval-6 (worker-stage-executor unauthorized scope); F-inf-5 (setInterval re-entrancy queue risk). Full enumeration in `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/findings/*.yaml`.

---

## MEDIUM findings (16 — selected)

- **F-arch-12** — PipelineCtx envelopes typed as `unknown`; forces casts in worker-stage-executor.
- **F-xval-7** — `dogfood-pipeline-e2e.sh` cited 7× in plan but never existed in git pre-slice.
- **F-inf-6** — Denormalized `documents.current_step` column never updated post-row-creation.
- **F-tests-7** — Multiple test names contain "and" (violates testing.md § 3).

Full list in `findings/*.yaml`.

---

## LOW + INFO findings (36 total)

Advisory: dead helper exports (T2.3 `seedDocument`), mock hygiene, JSDoc cross-references, naming-convention drift. Largely cosmetic.

---

## Edge-case coverage report

11 ECs declared in plan v1.1 → **6/11 (54.5%) covered**.

| EC | Status | Notes |
|---|---|---|
| EC-1 (poll try/catch) | ❌ NO TEST | Code at `worker.ts:208-211`; F-tests-1 |
| EC-2 (undefined-as-deleting) | ❌ NO TEST | Code at `worker.ts:204`; F-tests-1 |
| EC-3 (storeStage 23503) | ✅ unit | `store-stage.test.ts:99` |
| EC-3 propagation | ✅ unit | `ingest.test.ts:218` |
| EC-4 (doc_id whitespace) | ✅ unit | `ingest.test.ts:117` |
| EC-5 (switch default throw) | ❌ NO TEST | F-tests-6 |
| EC-6 (vectors parity) | ✅ unit (2 tests) | `embed-stage.test.ts:103/108` |
| EC-7 (clearInterval all paths) | ❌ NO TEST | F-tests-1 |
| EC-8 (storeStage id-equality) | ❌ NO INTEGRATION TEST | F-tests-2 |
| EC-9 (terminal status) | ❌ NO TEST | F-tests-1 |
| EC-10 (empty vectors guard) | ✅ unit | `ingest.test.ts:207` |
| EC-11 (dogfood timeout) | ✅ scenario | sub-case 5 emits the format |

---

## Cross-validation summary

| Status | Count | Notes |
|---|---|---|
| Plan tasks declared | 19 | T0.1 + T1.1-T1.4 + T2.1-T2.3 + T3.1-T3.4 + T4.1 + T5.1-T5.3 + T6.1-T6.3 |
| Fully implemented | 13 | (Most baseline tasks landed) |
| Partial / weak | 4 | T1.4 integration tests missing; T3.2 12 unit tests missing; T5.2 wrong scenario; T2.1 LoC budget broken |
| Missing | 2 | `worker-pipeline-abort.integration.test.ts`; `store-stage.integration.test.ts` |

Plan drift: NONE. ADR compliance: 7/7 respected.

---

## Quality gates summary

- `pnpm -r typecheck`: **PASS**
- `pnpm -r lint`: **PASS** (0 warnings)
- `pnpm --filter looprag-api test`: **PASS** — 16 files / 133 tests + 1 todo
- `pnpm --filter looprag test`: **PASS** — 41 files / 303 tests
- `pnpm --filter looprag-api test:integration` (with `LOOPKNOWLEDGE_PG_URI`): **PASS** — 4 files / 27 tests against real pgvector
- `pnpm --filter looprag-api dogfood-run` (SLICE_SLUG + LOOPKNOWLEDGE_PG_URI): **DOGFOOD_PASS_WITH_CAVEATS** (89) — sub-case 5 fails with documented gap
- `/code-quality`: **PASS** (score 100)
- Coverage on critical paths: **NOT MEASURED** (no `test:coverage` script in package.json)

---

## Spawned agents (audit trail)

- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/architecture.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/tests.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/wiring.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/cross-validation.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/domain-data-pipeline.md`
- `.claude/agents/review-r4-api-worker-pipeline-wiring-2026-06-06/domain-infrastructure.md`

Each emitted a YAML finding file at `findings/*.yaml` in the same directory.

---

## Handoff decision

**Verdict: NEEDS_FIXES** — loop back to `/implement` (or absorb in a fix iteration cycle).

Per `cycle-review.md § Verdicts`: any BLOCKER → **HALT. Merge cannot proceed.** `/review` and `/release` MUST NOT advance until the human resolves BLOCKERs.

**Recommended absorption plan** (estimated 4-6 hours):

1. **Add 12 RED unit tests at `worker.test.ts`** (closes F-tests-1 + F-xval-3 + F-dom-pipe-2 BLOCKER cluster)
2. **Add `catch` for stage errors in worker handler** → transitions to `failed` + webhook emit (closes F-inf-2 BLOCKER)
3. **Add `openai_cost_usd > 0` assertion** in sub-case 5 (closes part of F-tests-5)
4. **Decide Goal SMART metric resolution** (closes BLOCKER F-wire-1 cluster) — pick (A) spawn worker subprocess from runner OR (B) amend plan + CHANGELOG to renegotiate Goal
5. **Create `worker-pipeline-abort.integration.test.ts`** (closes F-wire-2 cluster) — slow embedder + mid-flight DELETE scenario
6. **Create `store-stage.integration.test.ts`** (closes F-tests-2 cluster) — 4 declared tests against real pgvector

Once BLOCKERs cleared, the MEDIUM cluster (16 findings) can be absorbed in a second pass OR documented as `WITH_CAVEATS` in PR description.
