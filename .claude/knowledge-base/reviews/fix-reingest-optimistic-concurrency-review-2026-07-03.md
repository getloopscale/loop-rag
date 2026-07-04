# Review: fix-reingest-optimistic-concurrency (issue #71)

**Date:** 2026-07-03
**Reviewers (parallel agents):** 3 — concurrency/correctness, architecture/tests, cross-validation
**Slice:** `90dc78d` (T1.1 store CAS) → `96aeb91` (T2.1 handler wiring) → `aa1ff3a` (review hardening) on `develop`
**Verdict:** READY_TO_MERGE

## Findings summary

| Severity | Initial | After response |
|---|---|---|
| BLOCKER | 0 | 0 |
| HIGH | 1 (AT-1/CONC-1 — pre-existing, out of scope) | 0 open (filed as #74 + verified adjacent) |
| MEDIUM | 1 (AT-2 — same root cause as AT-1) | 0 open (folded into #74) |
| LOW | 3 (AT-3 DRY, AT-4/XV-1 coverage, CONC-2/3) | 2 fixed, 1 accepted |
| INFO | several (positive confirmations) | — |

All three reviewers independently confirmed the #71 concurrency mechanism is **correct and empirically proven against real Postgres**: the PG `updateIfUnchanged` wraps `SELECT … FOR UPDATE` + the `(status, job_id)` CAS predicate + the conditional `UPDATE` in a single `db.transaction`, so two racing `ready→pending` re-ingests strictly serialize — exactly one `updated`, the other `conflict`, the loser 409s before any enqueue. No lost-update or double-enqueue path survives.

## The one substantive finding — AT-1 / CONC-1 (HIGH) → filed as #74, NOT a #71 regression

Two reviewers independently flagged that re-ingesting a **non-`ready`** document (`processing`/`pending`/`failed`) throws `invalid transition <state> -> pending` at the store → unhandled 500 on real Postgres, and that the in-memory test double masks it (it does not validate transitions), so the pre-existing #70 test `seedInFlight('processing') → 202` is falsely green.

**Reproduced against real PG** (integration harness): `updateIfUnchanged('default', doc, {status:'pending'}, {status:'processing', jobId})` → `THREW: … invalid transition processing -> pending`.

**Disposition:** this is a **pre-existing** defect (the blind `update` threw identically before #71's CAS refactor) and is **out of #71's concurrency charter**. #71 actually makes the failure *cleaner* — the CAS now runs before cancel/delete, so a rejected re-ingest no longer cancels the job + deletes chunks before throwing. Fixing it requires a state-machine transition-policy decision (which source states may re-ingest) that warrants its own cycle. **Filed as [#74](https://github.com/getloopscale/loop-rag/issues/74)** with full reproduction + suggested fix. Per `cycle-review § Verdicts`, a HIGH with documented mitigation (a filed, reproduced issue) does not block READY_TO_MERGE. My new #71 tests use `ready` docs (faithful — `ready→pending` is valid on PG), so they do not contribute false confidence.

## LOW findings

- **AT-4 / XV-1 (coverage) → FIXED (`aa1ff3a`):** added a contract test for the CAS `not_found→404` handler branch (the last untested outcome) + hardened the two-connection race to assert the persisted `job_id` is exactly the winner's (proves zero partial-clobber, not just the outcome tokens).
- **AT-3 (DRY — CAS+outcome-mapping duplicated across the two handlers) → ACCEPTED:** only 2 occurrences; Rule-of-3 (DRY §12) + KISS say extract on the 3rd re-ingest path. Reviewer agreed ("acceptable, on the edge").
- **CONC-2/CONC-3 (INFO/LOW):** the exactly-one-winner guarantee is stated for the observed-state-changes case (the `ready→pending` re-ingest); the `pending/processing` idempotency relies on `skipEnqueue`, not the CAS. ABA on the `(status, job_id)` tuple is hypothetically possible but the state machine rarely returns to an identical tuple; a `version`-column guard is a future hardening, not required here. Noted, no change.

## Cross-validation — every #71 acceptance criterion MET

| Task | Commit | ACs | Evidence |
|---|---|---|---|
| T1.1 store CAS + race | `90dc78d` | met | `documents-reingest-pg` §issue-#71 — 5 tests incl. the real two-connection race |
| T2.1 handler wiring → 409 | `96aeb91` | met | `documents.contract` §issue-#71 — 409-on-conflict (both routes) + success-202 + not_found-404, no-enqueue-on-loser asserted |
| T3.1 integration evidence | `71860c7` | met | 113 integration green vs real pgvector; #68/#70 tests untouched + green |

Declared deviation (CAS arg shape `{status, jobId}` vs plan prose `{expectedStatus, expectedJobId}`) verified real, semantically identical, matches the RED-test ground truth, honestly documented. Governance clean: consumer-facing `#71` CHANGELOG entry, no `main` commits, no `Co-Authored-By` trailer.

## Quality gates

- unit+contract 862 passed | 3 todo; integration 113 passed (real pgvector); typecheck 0; lint 0 errors (5 pre-existing warnings elsewhere).
- `/code-quality` PASS (no dead code, no symbol fabrication — new symbols have 2 production callers each).

## Handoff decision

**READY_TO_MERGE** — #71 delivers a correct, real-PG-proven optimistic-concurrency guard on the re-ingest path (no double-enqueue, no lost update, 409 for the loser). The single HIGH finding is a pre-existing, out-of-scope state-machine defect, reproduced and tracked as #74. Two LOW coverage gaps fixed; the rest accepted with rationale.
