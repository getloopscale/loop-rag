---
slug: fix-reingest-nonready-state
created_at: 2026-07-03
goal: Make re-ingest (PUT /:id/raw + /:id/url) of a non-ready document (pending/processing/failed) end in `pending` with exactly one fresh ingest job — never a 500 and never a stuck doc — proven against real Postgres.
issue: 74
---

# Plan: fix re-ingest of a non-`ready` document (issue #74)

## Goal

Make re-ingest of a non-`ready` document (`pending`/`processing`/`failed`) via PUT `/v1/documents/:id/raw` and `/:id/url` end in `status: pending` with **exactly one fresh ingest job enqueued** — never a 500, never a stuck-in-pending doc — proven by real-Postgres integration tests (one per source state) asserting `status='pending'` + a new `job_id` + `queue.send` called once.

## Context

Filed as #74 during the #71 pre-merge review (3 parallel agents independently flagged the in-memory/PG divergence). Re-ingesting a document that is **not** `ready` is broken on real Postgres in two compounding ways:

1. **The 500** — the store validates status transitions; `processing→pending` and `failed→pending` are not in the transition table, so `updateIfUnchanged`/`update` throw `invalid transition …` → unhandled 500. (`pending→pending` is a self-loop the guard skips, so it does not 500 — but see #2.)
2. **The stuck-in-pending** — the re-ingest handlers compute `skipEnqueue = status ∈ {pending, processing}` (a pre-#70 idempotency guard) AND call `tryCancelActiveJob` (which cancels the in-flight job for pending/processing). The combination cancels the running job and then **skips** the enqueue → the doc is reset to `pending` with **no job** → stuck forever. `#70` (cancel-in-flight-on-re-ingest) invalidated the `skipEnqueue` assumption ("a job already exists") without removing it.

The in-memory `DocumentsRepository` does not validate transitions, so both defects are invisible to the contract suite — the `#70` test `seedInFlight('processing') → 202` is green in-memory but 500s on Postgres, and no test asserts the doc is left with a live job.

The correct behavior (KISS): re-ingest is a **reset** — cancel any in-flight job, replace content, set `pending`, enqueue exactly one fresh job — valid from every non-`deleting` state.

## Baseline Context

### Files that will be touched

| File | LoC | git sha (last touch) | Why it exists |
|---|---|---|---|
| `packages/api/src/server/ingest/ingest-state-machine.ts` | 116 | `90dc78d`~ (pre-#71) | Pure STATUS/STAGE state machine; `TRANSITIONS` table + `canTransition`. The re-ingest reset edges are missing. |
| `packages/api/src/server/store/documents-store.ts` | ~270 | `90dc78d` (#71) | In-memory `DocumentsRepository` — `update`/`updateIfUnchanged`/`applyUpdate` do NOT validate transitions (the masking root cause). |
| `packages/api/src/server/store/documents-store-pg.ts` | ~285 | `96aeb91` (#71) | PG store — `_validateStateTransition` throws on invalid transitions (`update`:177-185, `updateIfUnchanged`:231-239). |
| `packages/api/src/server/handlers/documents.ts` | ~745 | `96aeb91` (#71) | PUT `/:id/raw` (634-685) + `/:id/url` (689-758). `skipEnqueue` gate at 653/701 must go. |
| `packages/api/tests/contract/documents.contract.test.ts` | ~860 | `aa1ff3a` (#71) | Contract tests; `#70` `seedInFlight('processing')` at 739-789 (in-memory, masks the bug). |
| `packages/api/tests/integration/documents-reingest-pg.integration.test.ts` | ~190 | `aa1ff3a` (#71) | Real-PG re-ingest tests; NO coverage of PUT re-ingest of a non-ready doc. |

### Current callers / dependents

(blast-radius of a TRANSITIONS change — the callers of the transition guard)

`_validateStateTransition` is called at exactly 2 sites — both in `documents-store-pg.ts` (`update`, `updateIfUnchanged`). The transitions exercised elsewhere are unaffected by adding `processing→pending` / `failed→pending`:
- worker: `pending→processing` (worker.ts:208), `processing→ready` (271), `processing→failed`/`pending→failed` (298).
- retry endpoint: `failed→processing` (documents.ts:594).
- delete: `*→deleting` (deleteAtomic).
- re-ingest (the fix target): `*→pending` (documents.ts:663, 736).
Only the re-ingest CAS ever writes `status:'pending'` on an existing row, so the new edges affect only re-ingest.

### Worker content-read path (why re-enqueue is required, not optional)

The worker reads `raw_content` from `document.metadata` at each stage (`worker-stage-executor.ts:122`) and only transitions `pending→processing` on pickup **when it finds the doc in `pending`** (worker.ts:208). A cancelled in-flight job never runs; the reset doc therefore needs a **fresh** job to be processed. Enqueueing is mandatory whenever the prior job was cancelled — i.e. always, on a winning re-ingest (the handler always cancels the cancellable prior job).

### Domain glossary

- **re-ingest** — replacing a document's content in place via PUT `/:id/raw`|`/:id/url` (distinct from POST create + `external_id` version-bump, and from POST `/:id/retry` which re-runs the SAME content).
- **skipEnqueue** — the obsolete pre-#70 idempotency flag being removed.
- **reset edge** — a `{processing,failed}→pending` transition that models re-ingest.

### Architecture boundaries affected

The state machine is pure (no I/O). The store is the DIP adapter that enforces it. Handlers stay thin (route + map outcome → HTTP). The fix keeps all three boundaries: the reset edges live in the state machine; enforcement stays in the store; the enqueue policy stays in the handler.

## Prior Art & Related Work

- **#70** (`documents.contract.test.ts:739`) — added cancel-in-flight-on-re-ingest (fetch-first, cancel-after-fetch). This plan completes #70's intent (the cancel must be paired with a re-enqueue).
- **#71** (`documents-reingest-pg.integration.test.ts` §issue-#71) — the optimistic CAS this builds on; the CAS still guards concurrency, unchanged.
- **EC-1** (`ingest-state-machine.ts:71`) — `ready→pending` was added for the same content-replacement reason; this plan extends the identical rationale to the other cancellable/terminal-retryable states.
- No external library is involved (Rule 9 — the state machine + pg-boss + the store are all in-repo).

## ADRs

### ADR-1 — Model re-ingest as explicit `{processing,failed}→pending` reset edges in the state machine (not a validation bypass)

**Decision:** add `processing→pending` and `failed→pending` to the `TRANSITIONS` table with a comment naming them the re-ingest reset edges. (`pending→pending` is a self-loop the guard already skips — not added, YAGNI.)

**Rationale:** the state machine is the single source of truth for legal lifecycle moves (`architecture.md §1` — the domain owns the contract). Re-ingest legitimately moves a doc back to `pending`. Encoding it as a first-class edge keeps the machine honest and auditable.

**Alternatives rejected:**
- *Bypass transition validation for `updateIfUnchanged`* — makes the CAS a lawless write (could set any state incl. out of `deleting`); loses the state machine's guarantees. Rejected.
- *Give the re-ingest CAS a "reset" flag that validates against a `{deleting}`-only deny-list* — a second, parallel validation path (DRY violation); the transition table already expresses this. Rejected.
- *Allow `deleting→pending` too (uniform "any state re-ingests")* — a doc being deleted must not be resurrected by a concurrent re-ingest. Rejected — `deleting→pending` stays forbidden.

### ADR-2 — Always enqueue a fresh job on a winning re-ingest; delete the `skipEnqueue` optimization

**Decision:** remove the `skipEnqueue = status ∈ {pending,processing}` gate. After the CAS wins and the prior job is cancelled, always call `enqueueIngestJob`.

**Rationale:** `skipEnqueue` predates #70. It assumed "a job already exists, don't double-enqueue". #70 then made the handler **cancel** that job — so the assumption is now false and the guard strands the doc. Since the handler cancels any cancellable prior job on every re-ingest, exactly one fresh job is always required. #71's CAS already prevents concurrent double-enqueue (the loser 409s). Net: always-enqueue yields exactly one live job in every case.

**Alternatives rejected:**
- *Keep `skipEnqueue` but only when we did NOT cancel* — re-introduces the fragile "is there a live job?" reasoning the CAS + cancel already settle; more branches, same result. Rejected (KISS).
- *Re-enqueue only for `processing`, keep skip for `pending`* — a queued `pending` job is also cancelled by `tryCancelActiveJob` (pending is cancellable), so skipping its re-enqueue strands it identically. Rejected.

### ADR-3 — Make the in-memory store enforce the same transition validation as PG

**Decision:** the in-memory `update`/`updateIfUnchanged` validate transitions via the same `canTransition` check the PG store uses (shared through the pure state machine), throwing the same-shaped error.

**Rationale:** the in-memory double being more permissive than PG is precisely why #74 shipped undetected (contract tests green, prod 500). A test double that is more lenient than production defeats the contract test (`testing.md §6`). After ADR-1 the legal re-ingest edges exist, so faithful validation keeps the happy-path tests green while catching illegal transitions at the contract layer.

**Alternatives rejected:**
- *Leave in-memory permissive, rely only on integration tests* — perpetuates the masking; the next transition bug slips again. Rejected.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Making in-memory validate transitions breaks an existing test that silently relied on an illegal in-memory transition. | MEDIUM | Run the full unit+contract suite in Phase 1; fix each surfaced test to seed a legal state or assert the (now-correct) typed rejection. The #70 `seedInFlight('processing')` test is expected to stay green because ADR-1 legalizes `processing→pending`. | impl |
| Always-enqueue double-processes if a cancelled `processing` job keeps running (pg-boss cannot always stop an in-flight job). | LOW | Pre-existing to #70's cancel-then-reingest design; `deleteByDocumentId` clears old chunks before enqueue; the fresh job reads the new `raw_content`. Not made worse by this plan; noted, not fixed here. | impl |
| Adding `processing→pending` to the global table lets some future code move a processing doc back to pending unintentionally. | LOW | Only the re-ingest CAS writes `status:'pending'` on an existing row (verified: 2 guard call-sites); the worker never does. Comment on the edge documents intent. | impl |

## Unresolved Questions

(none — every decision is resolved at plan time. The source-state policy is: re-ingest is valid from `{ready, pending, processing, failed}` → `pending`; `deleting` is rejected. The enqueue policy is: always one fresh job on a winning re-ingest.)

## Failure scenarios

External I/O touched: Postgres (store) + pg-boss (queue). Scenarios that MUST be proven:

- **Postgres — re-ingest a `processing` doc:** the in-flight job is cancelled, the row is reset to `pending`, one fresh job is enqueued. Reproduced by seeding `processing`+`job_id` against real PG then PUT /raw. Expected: `202`, `status='pending'`, new `job_id`, `queue.send` once, `queue.cancel` once. (Was: 500 or stuck.)
- **Postgres — re-ingest a `failed` doc:** the row is reset to `pending` and one fresh job is enqueued. Reproduced by seeding `failed` then PUT /raw against real PG. Expected: `202`, `status='pending'`, `queue.send` once. (Was: 500.)
- **Postgres — re-ingest a `pending` doc:** the queued job is cancelled, the row stays `pending`, one fresh job is enqueued. Reproduced by seeding `pending`+`job_id` then PUT /url. Expected: `202`, a live non-empty `job_id`, `queue.send` once. (Was: stuck — cancel with no enqueue.)
- **pg-boss — the fresh enqueue dedups to a null job id:** the always-enqueue path could strand the doc if `queue.send` returns null within a singleton window. Reproduced by asserting the persisted `metadata.job_id` is a non-empty string after re-ingest. Expected: a non-empty `job_id`; a null send is caught as a stranded doc. (EC-2.)
- **State machine — re-ingest a `deleting` doc:** rejected fail-fast before the CAS. Reproduced by seeding `deleting` then PUT /raw. Expected: `409 document_deleting`, `queue.send`+`queue.cancel` NOT called, never an unhandled 500. (EC-1.)
- **pg-boss — the /url fetch fails on a non-ready doc:** the handler still returns `502` BEFORE any mutation or cancel. Reproduced by a rejecting fetcher against a seeded `processing` doc. Expected: `502`, no cancel, no mutation (#68/#70 preserved).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `pg-boss` | (installed) | npm | job queue — cancel + send; no change |
| `drizzle-orm` | (installed) | npm | store transactions; no change |

### New — to be introduced

(none — no new dependency. Parsimony ladder: the fix is a table edit + a guard reuse + a handler simplification, all in existing modules.)

### Removed

(none)

## Phase 1: state machine reset edges + in-memory fidelity

### T1.1 — add `{processing,failed}→pending` reset edges + make in-memory validate transitions

#### Objective
Legalize the re-ingest reset transitions and stop the in-memory double from masking illegal ones.

#### Why this step (action + reasoning)
1. **What:** add `processing→pending` and `failed→pending` to `TRANSITIONS` (ingest-state-machine.ts) with a comment. Make the in-memory `update`/`updateIfUnchanged` (documents-store.ts) call `canTransition` before `applyUpdate` — throwing the same-shaped error as PG when `input.status` changes to an illegal target.
2. **Why now:** ADR-1 + ADR-3 are the foundation; the enqueue fix (Phase 2) and integration proof (Phase 3) depend on the reset edges existing and on the contract layer telling the truth. Doing them together keeps the suite green (legalize + validate in one step) instead of a red window.

#### Files to edit
```
packages/api/src/server/ingest/ingest-state-machine.ts — add 2 reset edges (+comment)
packages/api/src/server/store/documents-store.ts — in-memory transition validation in update + updateIfUnchanged
packages/api/src/server/ingest/ingest-state-machine.test.ts — unit tests for the new edges (co-located)
packages/api/src/server/store/documents-store.test.ts — (NEW if absent) in-memory transition-rejection tests
```

#### Deep file dependency analysis
`canTransition` is pure and already imported where needed. The in-memory store currently imports `DocumentStatus` type only; it will import `canTransition` from the same state-machine module (no new dep, no cycle — the store already depends on the ingest module for the status type). The 2 PG guard sites are unchanged (they already validate).

#### TDD
RED: `test_processing_to_pending_is_a_legal_transition()` — `canTransition('processing','pending')` → true; `canTransition('failed','pending')` → true; `canTransition('deleting','pending')` → false (unchanged).
RED: `test_inmemory_update_rejects_illegal_transition()` — in-memory `update(ws,id,{status:'ready'})` on a `pending` doc (pending→ready illegal) → throws the invalid-transition error (parity with PG).
RED: `test_inmemory_updateIfUnchanged_allows_processing_to_pending()` — after the edge is added, a real in-memory `updateIfUnchanged` processing→pending → `{outcome:'updated'}` (no throw).
GREEN: add the 2 edges + the in-memory validation.
REFACTOR: extract a shared `assertTransition(from,to)` helper if PG + in-memory duplicate the throw shape (DRY — Rule-of-3 check: 2 PG sites + 2 in-memory sites = 4 → extract).
VERIFY: `pnpm --filter @usetheo/rag-api test ingest-state-machine documents-store`

#### Concurrency tests
(none — single-threaded). The state machine is a pure function and the in-memory map has no shared mutable concurrency; the race proof lives at the PG store layer (the #71 two-connection CAS), unchanged by this task.

#### Acceptance Criteria
- [ ] `canTransition` returns true for `processing→pending` and `failed→pending`, false for `deleting→pending` — asserted.
- [ ] The in-memory store throws the same-shaped invalid-transition error as PG on an illegal status change — asserted (parity test).
- [ ] `pnpm --filter @usetheo/rag-api test` reports 0 failing tests after the change — any test that relied on an illegal in-memory transition is fixed to seed a legal state — asserted.
- [ ] `pnpm -r typecheck` exits 0 with 0 type errors AND `pnpm -r lint` exits 0 with 0 errors — asserted by the command exit codes.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` reports 0 failing tests (unit+contract), and the #70 `seedInFlight('processing')` contract test still passes (now a legal transition).

## Phase 2: enqueue policy — always one fresh job on re-ingest

### T2.1 — remove `skipEnqueue`; always enqueue after a winning re-ingest

#### Objective
A winning re-ingest of any source state ends with exactly one fresh ingest job — never stuck.

#### Why this step (action + reasoning)
1. **What:** in both PUT handlers, (a) **fail-fast reject `deleting` BEFORE the CAS** — `if (doc.status === 'deleting') return documentDeleting(c, id)` (a typed 409, mirroring `documentConflict`); this validates the boundary so the CAS/`updateIfUnchanged` transition-throw remains a genuine never-reached invariant signal rather than a 500 path (EC-1, `error-handling.md §2`). (b) delete the `skipEnqueue` computation and the `if (!skipEnqueue)` gate; always call `enqueueIngestJob` after the CAS wins + cancel + chunk-delete.
2. **Why now:** Phase 1 legalized the reset edges, so the CAS no longer 500s on processing/failed; the remaining defects are the stranded job (removed by always-enqueue) and the `deleting` 500 (removed by the fail-fast boundary check).

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — both PUT handlers: reject `deleting` fail-fast (typed 409 via a documentDeleting helper); drop skipEnqueue; always enqueue
packages/api/tests/contract/documents.contract.test.ts — re-ingest-enqueues-one-fresh-job tests for pending + processing; deleting → typed 409 (no 500)
```

#### Deep file dependency analysis
`enqueueIngestJob` (resolve-ingest.ts) writes a fresh `job_id` into metadata via a status-preserving `update` (pending→pending, no transition fired). The `#71` CAS + `documentConflict` mapping are untouched. The `deleting` guard is one `if` per handler at the top (after `get`), before any mutation — no CAS/throw reliance (EC-1). Removing `skipEnqueue` deletes 2 local `const` + 2 `if` guards; no signature changes.

#### TDD
RED: `test_put_raw_reingest_of_processing_enqueues_one_fresh_job()` — seed processing+job J1 (in-memory, now faithful); PUT /raw → 202, `queue.cancel(J1)` once, `queue.send` once (fresh job).
RED: `test_put_url_reingest_of_pending_enqueues_one_fresh_job()` — seed pending+job J1; PUT /url (resolving fetch) → 202, `queue.send` once.
RED: `test_put_raw_reingest_of_deleting_returns_409_document_deleting_not_500()` (EC-1) — seed deleting; PUT /raw → 409 `document_deleting`, `queue.send` + `queue.cancel` NOT called, NO unhandled 500.
GREEN: add the `deleting` fail-fast guard + `documentDeleting` helper; remove skipEnqueue + always enqueue.
REFACTOR: DRY the `deleting` guard if both handlers repeat it.
VERIFY: `pnpm --filter @usetheo/rag-api test documents.contract`

#### Concurrency tests
The #71 two-connection CAS **parallel test** covers this race and is unchanged here: always-enqueue does not change the winner/loser outcome — the loser still 409s before enqueue. EC-4 (T3.1) extends that **parallel test** to the `processing→pending` edge.

#### Acceptance Criteria
- [ ] Re-ingest of a `processing` doc: `queue.cancel` once + `queue.send` once + 202 — asserted (no stuck doc).
- [ ] Re-ingest of a `pending` doc: `queue.send` once + 202 — asserted (no stuck doc).
- [ ] Re-ingest of a `deleting` doc: 409 `document_deleting`, `queue.send` + `queue.cancel` not called, no 500 — asserted (EC-1, fail-fast before the CAS).
- [ ] The `#68` (typed `502`), `#70` (cancel-after-fetch), and `#71` (`409`-on-conflict, one enqueue on `ready`) test suites each report 0 failing tests — asserted by re-running them.
- [ ] `pnpm -r typecheck` exits 0 with 0 type errors; `pnpm -r lint` exits 0 with 0 errors; `CHANGELOG.md [Unreleased] § Fixed` contains a `(#74)` entry — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` reports 0 failing tests (unit+contract).

## Phase 3: integration validation + evidence (real Postgres)

### T3.1 — real-PG re-ingest from every non-ready source state

#### Objective
Prove on real Postgres that re-ingest from pending/processing/failed ends in `pending` with a fresh job — never 500, never stuck.

#### Why this step
1. **What:** add real-PG integration tests (via the real repo + a fake queue) that seed a doc in `processing` / `failed` / `pending`, PUT /raw (and one /url), and assert the row ends `status='pending'` with a new `job_id` and `queue.send` called once. Include the `deleting` typed-rejection case.
2. **Why now:** the mandate requires 100%-functional evidence against real PG — the in-memory suite is exactly what masked #74.

#### Files to edit
```
packages/api/tests/integration/documents-reingest-pg.integration.test.ts — PUT re-ingest from processing/failed/pending (+deleting) against real PG
```

#### TDD
RED (pre-fix): the same tests 500 (processing/failed) or leave the row `pending` with no fresh job (processing/pending) against real PG.
GREEN: after Phases 1-2, each asserts `202` + `status='pending'` + fresh **non-empty** `job_id` (≠ the cancelled one, EC-2) + one `queue.send`; deleting → 409 `document_deleting` (no 500).
RED (EC-3): `test_reingest_failed_doc_with_stale_job_id` — seed `failed` + `metadata.job_id='old'`; PUT /raw → 202, no `queue.cancel` (failed not cancellable), one `queue.send`, final `status='pending'` with a new non-empty `job_id` overwriting `'old'`.
RED (EC-4): `test_concurrent_reingest_of_processing_one_wins` — extend the #71 two-connection race seeding `processing` (not `ready`): exactly one `updated` (cancel + one enqueue) / one `conflict` (409, no enqueue) across the newly-legal `processing→pending` edge.
VERIFY: `pnpm --filter @usetheo/rag-api test:integration documents-reingest`

#### Concurrency tests
The #71 two-connection **parallel test** stays in the suite (regression guard) AND is extended by EC-4 to the `processing→pending` edge — a **concurrent test** of two simultaneous re-ingests proving the fix composes with the CAS on a non-ready state. `FOR UPDATE` still serializes; exactly one winner, the loser's write is cancelled (observed as the `conflict` outcome).

#### Acceptance Criteria
- [ ] Real-PG: re-ingest from `processing`, `failed`, `pending` each → 202 + `status='pending'` + a fresh **non-empty** `job_id` (≠ the cancelled one) + `queue.send` once — asserted (EC-2).
- [ ] Real-PG: re-ingest from `failed` with a stale `metadata.job_id` → succeeds, no cancel, new job_id overwrites the stale one — asserted (EC-3).
- [ ] Real-PG: two concurrent re-ingests of a `processing` doc → exactly one wins + enqueues, one 409 — asserted (EC-4).
- [ ] Real-PG: re-ingest from `deleting` → 409 `document_deleting`, no 500 — asserted.
- [ ] Full integration suite green (incl. the #71 race) — asserted.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration` reports 0 failing tests against the therag_pgvector container (real Postgres).

## Coverage Matrix

| Goal / requirement | Task(s) |
|---|---|
| No 500 on re-ingest of processing/failed (transition legalized) | T1.1 |
| In-memory double stops masking transition bugs | T1.1 |
| No stuck doc — one fresh job on every winning re-ingest | T2.1 |
| `deleting` re-ingest rejected as typed 4xx (not 500) | T2.1 |
| Real-PG proof per source state (processing/failed/pending/deleting) | T3.1 |
| #68/#70/#71 behaviors preserved | T2.1, T3.1 |

## Global DoD

- [ ] `pnpm --filter @usetheo/rag-api test` (unit+contract) green.
- [ ] `pnpm --filter @usetheo/rag-api test:integration` green against real pgvector, incl. the new per-source-state re-ingest tests + the #71 race.
- [ ] `pnpm -r typecheck` 0 errors; `pnpm -r lint` 0 errors.
- [ ] `/code-quality` verdict ∉ {FAIL_HARD, INVALID}.
- [ ] `CHANGELOG.md [Unreleased] § Fixed` contains a `(#74)` entry — asserted by grep.
- [ ] `git diff` of `package.json` shows 0 new runtime dependencies added (parsimony ladder) — asserted.
- [ ] File-size budget: no touched file exceeds its budget (handlers.ts stays ~745 → shrinks with skipEnqueue removal).

## Final Phase: Integration Validation

The plan is complete only when the full chain passes: unit+contract green, real-PG integration green (all four source states + the #71 race), typecheck/lint clean, `/code-quality` not FAIL_HARD/INVALID, and a 3-agent `/review` returns READY_TO_MERGE with the real-PG evidence attached.
