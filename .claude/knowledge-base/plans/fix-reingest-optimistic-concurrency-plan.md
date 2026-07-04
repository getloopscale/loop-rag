---
slug: fix-reingest-optimistic-concurrency
created_at: 2026-07-03
issue: 71
goal: Serialize concurrent re-ingests on PUT /v1/documents/:id/raw and /:id/url with an optimistic conditional update (CAS on observed status + job_id) so at most one request wins (enqueues exactly one job, never clobbers metadata.job_id) and the loser gets a retryable 409 — verified by a deterministic two-connection race test against real Postgres.
---

# Plan: fix-reingest-optimistic-concurrency (issue #71)

## Goal

Make the re-ingest handlers (`PUT /v1/documents/:id/raw`, `PUT /v1/documents/:id/url`) concurrency-safe: replace the lockless read-then-blind-update with an **optimistic conditional update** (compare-and-set on the observed `status` + `metadata.job_id`). Two concurrent re-ingests on the same document then serialize — exactly one wins (updates + enqueues exactly one job, never clobbering a concurrent `metadata.job_id`), and the loser receives a retryable `409` — verified by a deterministic two-connection race test against real Postgres (`Promise.all` of two CAS updates → exactly one `updated`, one `conflict`).

## Context

Issue #71 (found in the #70 review, SEC F5). Both handlers `get` the doc, compute `skipEnqueue`, cancel `doc.metadata.job_id`, then `update(..., { metadata: { ...doc.metadata, ... } })` — all from a stale snapshot. Two concurrent requests that both observe `status='ready'` both enqueue (double-enqueue); a concurrent `job_id` swap during the window is clobbered by the stale metadata spread (lost update → orphaned job). Pre-existing; the #70 cancel-after-fetch reorder only widens the window. The store `update` uses `SELECT FOR UPDATE`, but the handler's *decision* was made on the earlier lockless `get`, so the FOR UPDATE alone does not prevent the double-enqueue / clobber.

## Baseline Context

### Files that will be touched

| File | LoC | Last sha | Role | Change |
|---|---|---|---|---|
| `packages/api/src/server/store/documents-store.ts` | (interface) | — | `DocumentsRepository` contract | add `updateIfUnchanged(ws, id, input, expected)` |
| `packages/api/src/server/store/documents-store-pg.ts` | (pg impl) | — | Postgres repo | implement CAS via `SELECT FOR UPDATE` in a tx |
| `packages/api/src/server/store/documents-store.ts` (in-memory) | — | — | in-memory repo | implement CAS (single-threaded shape) |
| `packages/api/src/server/handlers/documents.ts` | 726 | (this branch) | PUT /raw + /url handlers | use `updateIfUnchanged`; `409` on conflict |
| `packages/api/tests/integration/documents-reingest-pg.integration.test.ts` | (existing) | — | real-PG integration | NEW deterministic race test + CAS conflict cases |
| `packages/api/tests/contract/documents.contract.test.ts` | (existing) | — | contract | handler returns 409 when the repo reports conflict |
| `CHANGELOG.md` | — | — | public contract | `[Unreleased] § Fixed` |

### Current callers / mechanism (from DISCOVER)

- PUT /raw (`documents.ts:617-660`) and PUT /:id/url (`documents.ts:664-724`): `get` → validate/fetch → `skipEnqueue = status in {pending,processing}` → `tryCancelActiveJob(doc.status, doc.metadata.job_id)` → `deleteByDocumentId` → `repository.update({ status:'pending', metadata:{...doc.metadata, ...} })` → `enqueueIngestJob` if `!skipEnqueue`.
- Store `update` (`documents-store-pg.ts:157-198`) already wraps `SELECT … FOR UPDATE` + validate-transition + `UPDATE … RETURNING`. The new CAS method mirrors this but adds the `(status, job_id)` predicate and returns a discriminated `conflict` outcome.
- Atomic-CAS precedent (Rule 9 — reuse the shape): `connections-store-pg.ts:68` `claimForSync` (conditional `UPDATE … WHERE status …` returning rowCount) + `documents-store-pg.ts:323` `updateWithVersionBump`.
- `enqueueIngestJob` persists the new `job_id` into `metadata` after the row is `pending`.

### Architecture boundaries

Interface + infra (store) + handler. The CAS lives in the store (the concurrency-authoritative layer, per `rules/architecture.md` — the DB is the serialization point); the handler consumes the outcome. No domain change. Concurrency signal present (lock / atomic CAS) → this plan carries `#### Concurrency tests`.

### Glossary

- **CAS (compare-and-set)** — update only if the row still matches the observed `(status, job_id)`; else report `conflict`.
- **skipEnqueue** — do not enqueue when the doc was already in-flight (`pending`/`processing`).
- **lost update** — a concurrent write overwritten by a stale metadata spread.

## Prior Art & Related Work

- **Internal (authoritative):** `connections-store-pg.ts:68` `claimForSync` (atomic conditional UPDATE) — the exact CAS idiom to reuse; `documents-store-pg.ts:157` `update` (the FOR-UPDATE-in-tx shape). `rules/error-handling.md` (typed error → `409`). Sibling of #70/#68.
- **External:** optimistic concurrency control (compare-and-set / conditional UPDATE) is the standard lockless-safe pattern; no `/discover` blueprint warranted (Rule 3 — it is a well-known DB idiom already present in this codebase).

## ADRs

### ADR-1: optimistic conditional update (CAS on status + job_id), not a pessimistic advisory lock

**Decision:** add `updateIfUnchanged(ws, id, input, { expectedStatus, expectedJobId })` — a `SELECT … FOR UPDATE` tx that verifies the current `(status, metadata.job_id)` equals the observed values before writing; returns `{ outcome: 'updated' | 'conflict' | 'not_found' }`. The handler maps `conflict → 409 document_conflict` (retryable). Reuses the `claimForSync` CAS shape.

**Alternatives rejected:**
- *(A) Pessimistic advisory lock (`pg_advisory_xact_lock(hash(id))`) around the whole handler.* Rejected — holds a lock across the (multi-second) URL fetch, serializing unrelated work and risking lock exhaustion; the fetch must not run under a row lock. CAS is lock-free except the final short write.
- *(B) Serialize in application memory (a per-id mutex).* Rejected — does not survive multiple API instances (the real deployment is multi-instance); only the DB can be the serialization point (DIP — the store owns concurrency).
- *(C) Leave last-write-wins, only fix the double-enqueue.* Rejected — the clobbered `job_id` (orphaned job) is a real correctness bug, not just redundancy; the CAS fixes both in one predicate.

### ADR-2: `409 document_conflict` for the CAS loser (retryable), not a silent no-op

**Decision:** the loser gets `409 { error: 'document_conflict', detail: 'the document changed during re-ingest; retry' }`.

**Alternatives rejected:**
- *(A) Return 202 anyway (idempotent-ish).* Rejected — hides the conflict; the caller cannot know its re-ingest did not take. A 409 is the honest, retryable signal (`error-handling.md` — typed, explicit).
- *(B) Auto-retry inside the handler.* Rejected — retry policy belongs to the caller; an internal retry loop could mask a hot-contention pathology (YAGNI).

## Dependency Graph

```
T1 (store: updateIfUnchanged + CAS tests incl. the race)  ─▶  T2 (wire both handlers → 409 on conflict)  ─▶  T3 (integration validation + evidence)
```

## Phase 1: store CAS

### T1.1 — `updateIfUnchanged` (pg + in-memory) + deterministic race test

#### Objective
An atomic compare-and-set update that reports conflict instead of clobbering.

#### Why this step (action + reasoning)
1. **What:** add to `DocumentsRepository`: `updateIfUnchanged(ws, id, input, { expectedStatus, expectedJobId }): Promise<{ outcome:'updated'; document } | { outcome:'conflict' } | { outcome:'not_found' }>`. PG impl: `db.transaction` → `SELECT … FOR UPDATE` → if absent `not_found`; if `row.status !== expectedStatus || (row.metadata->>'job_id' ?? null) !== expectedJobId` → `conflict`; else `UPDATE … RETURNING` → `updated`. In-memory impl: same checks (single-threaded).
2. **Why now:** the handlers need a serialization primitive; the DB FOR UPDATE lock makes concurrent CAS attempts strictly ordered.

#### Files to edit
```
packages/api/src/server/store/documents-store.ts — interface + in-memory impl
packages/api/src/server/store/documents-store-pg.ts — pg impl (SELECT FOR UPDATE + CAS)
packages/api/tests/integration/documents-reingest-pg.integration.test.ts — CAS + race tests
```

#### Deep file dependency analysis
Mirrors the existing `update` FOR-UPDATE-in-tx (`documents-store-pg.ts:165-198`) — same lock, plus the `(status, job_id)` guard and a discriminated return. `_validateStateTransition` still applies to the winner's transition. The in-memory impl gives the contract tests a conflict path without a DB.

#### TDD

RED: test_cas_updates_when_status_and_jobid_match() — seed doc(status=ready, no job_id); `updateIfUnchanged(..., {expectedStatus:'ready', expectedJobId:null})` → `outcome:'updated'`, status now pending.
RED: test_cas_conflicts_when_status_changed() — row moved to 'pending' out-of-band; expected 'ready' → `conflict`.
RED: test_cas_conflicts_when_jobid_changed() — row job_id swapped to J2; expected null/J1 → `conflict`.
RED: test_cas_not_found_for_missing_id() — `not_found`.
GREEN: implement the CAS.
REFACTOR: share the row-map helper.
VERIFY: `pnpm --filter @usetheo/rag-api test:integration documents-reingest`

#### Concurrency tests
DETERMINISTIC two-connection race (real Postgres, single doc): `const [a,b] = await Promise.all([repo.updateIfUnchanged(ws,id,input,{expectedStatus:'ready',expectedJobId:null}), repo.updateIfUnchanged(ws,id,input,{expectedStatus:'ready',expectedJobId:null})])`. The `SELECT … FOR UPDATE` serializes the two pool connections; the first commits (status→pending), the second reads the changed row → `conflict`. Assert EXACTLY one `updated` and one `conflict` (`[a.outcome,b.outcome].sort()` === `['conflict','updated']`). This proves the CAS serializes concurrent re-ingests — not merely the SQL shape.

#### Acceptance Criteria
- [ ] `updateIfUnchanged` returns `updated` on match, `conflict` on a changed `status` OR `job_id`, `not_found` for a missing row — asserted (real PG).
- [ ] Two concurrent `updateIfUnchanged` with the same observed state → exactly one `updated`, one `conflict` — asserted (deterministic race).
- [ ] The in-memory impl mirrors the outcomes (for contract tests) — asserted.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test:integration documents-reingest` green (incl. the race).

## Phase 2: wire both handlers

### T2.1 — PUT /:id/raw + /:id/url use CAS, return 409 on conflict

#### Objective
A concurrent re-ingest never double-enqueues or clobbers job_id; the loser gets 409.

#### Why this step (action + reasoning)
1. **What:** in both handlers, replace `repository.update({status:'pending', metadata:{...doc.metadata,...}})` with `updateIfUnchanged(ws, id, {status:'pending', metadata}, { expectedStatus: doc.status, expectedJobId: (doc.metadata.job_id ?? null) })`. On `not_found` → 404; on `conflict` → `409 document_conflict`; on `updated` → proceed: cancel the observed job (now safe — CAS proved it was current), delete chunks, enqueue iff the observed status was not already in-flight (`skipEnqueue`). For /url this stays AFTER the fetch (preserves #70's cancel-after-fetch + a failed fetch still returns before any CAS/mutation).
2. **Why now:** the CAS (T1) is the serialization point; the handler consumes its outcome.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — both PUT handlers
packages/api/tests/contract/documents.contract.test.ts — 409-on-conflict contract test
```

#### Deep file dependency analysis
The CAS replaces the blind `update`; the `skipEnqueue` decision (from the observed status) is now race-free because the winning CAS proved no concurrent change. `tryCancelActiveJob` still receives the observed `doc.status`/`doc.metadata` (the CAS confirmed they were current). The #70 order (fetch → mutate) and #68 typed-error path are preserved for /url.

#### TDD

RED: test_put_raw_returns_409_when_repo_reports_conflict() — stub repo `updateIfUnchanged` → `{outcome:'conflict'}`; PUT /raw → 409 `document_conflict`; `queue.send` NOT called (no enqueue on the loser).
RED: test_put_url_returns_409_when_repo_reports_conflict() — same for /:id/url.
RED: test_put_raw_success_path_still_202() — `updateIfUnchanged` → `updated` → 202, one enqueue (no regression).
GREEN: wire the handlers.
REFACTOR: DRY the outcome→response mapping if both handlers share it.
VERIFY: `pnpm --filter @usetheo/rag-api test documents.contract`

#### Concurrency tests
(covered at the store layer in T1 — the deterministic two-connection race. The handler test asserts the 409 wiring on a conflict outcome; a full HTTP-level race is redundant given the store-level proof + the wiring test.)

#### Acceptance Criteria
- [ ] PUT /:id/raw and /:id/url return `409 document_conflict` when `updateIfUnchanged` reports conflict, and do NOT enqueue on the loser — asserted.
- [ ] The success path still returns 202 with exactly one enqueue — asserted (no regression; existing PUT tests + #70 cancel tests stay green).
- [ ] The #70 (cancel-after-fetch) + #68 (typed 502) behaviors are preserved for /url — asserted by their existing tests staying green.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean; CHANGELOG updated.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` (unit+contract) green.

## Phase 3: integration validation + evidence

### T3.1 — full suite + the deterministic race, green

#### Objective
Prove the whole thing against real Postgres.

#### Why this step
1. **What:** run unit+contract + full integration (real PG, incl. the two-connection race); capture the race result (exactly one updated / one conflict) + the handler 409.
2. **Why now:** the mandate requires 100%-functional evidence; the race is the load-bearing proof.

#### Files to edit
```
(none — evidence capture only)
```

#### TDD
RED: (pre-fix) two concurrent re-ingests both enqueue / clobber job_id (the #71 state).
GREEN: the race test asserts exactly one wins; the loser is 409.
VERIFY: the captured suite output.

#### Concurrency tests
(the deterministic race from T1, run in the full suite.)

#### Acceptance Criteria
- [ ] Full integration suite (real PG) green, incl. the race test — evidence captured.
- [ ] Handler 409-on-conflict green — evidence captured.

#### DoD
- [ ] Evidence pasted into the implementation summary.

## Coverage Matrix

| Goal / issue claim | Task(s) |
|---|---|
| Optimistic conditional update (CAS on status+job_id) | T1.1 |
| Concurrent re-ingest → exactly one wins (no double-enqueue) | T1.1 (race), T2.1 |
| No clobbered job_id (conflict instead of lost update) | T1.1, T2.1 |
| Loser gets a retryable 409 | T2.1 |
| Applied to BOTH /raw and /:id/url | T2.1 |
| No regression to #68/#70 behaviors | T2.1 |
| Concurrency test (deterministic, real PG) | T1.1, T3.1 |

## Failure scenarios

External I/O touched: Postgres (the CAS tx) + the queue (enqueue/cancel).

| Dependency | Failure mode | How the test reproduces it | Expected |
|---|---|---|---|
| Postgres | concurrent re-ingest on one doc | two-connection `Promise.all` CAS (real PG) | exactly one `updated`, one `conflict` — never two enqueues / lost job_id |
| Postgres | the row changed between read and write | out-of-band `status`/`job_id` mutation before CAS | `conflict` → handler 409 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A CAS 409 surfaces to callers who previously got 202 under contention | Low | 409 is the correct retryable signal; documented in CHANGELOG; contention on one doc is rare | impl |
| The FOR UPDATE tx briefly serializes writes on the same doc | Low | the lock is held only for the short CAS write (NOT across the URL fetch); unrelated docs are unaffected | impl |
| In-memory impl cannot prove the real race | Low | the deterministic race test runs against real Postgres (T1.1 concurrency test); in-memory only backs the contract-shape tests | impl |

## Unresolved Questions

- (none — the CAS predicate + outcomes are fully specified; the deterministic two-connection race removes any doubt about serialization.)

## Global DoD

- [ ] All phase DoDs green.
- [ ] `pnpm --filter @usetheo/rag-api test` (unit+contract) + `test:integration` (incl. the race) green; `pnpm -r typecheck` + `pnpm -r lint` clean.
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Deterministic race evidence captured (exactly one updated / one conflict) + handler 409.
- [ ] CHANGELOG `[Unreleased] § Fixed` references #71.
- [ ] `/review` = READY_TO_MERGE; #71 commented with fix + evidence.

## Final Phase: Integration Validation

Run the store CAS + race tests + both handler 409 tests + the full suite. Not complete until two concurrent re-ingests provably serialize (one 202, one 409; one enqueue; no lost job_id) against real Postgres, with the existing #68/#70 tests green.
