# Edge Case Review — fix-reingest-nonready-state (issue #74)

Date: 2026-07-03
Tasks analyzed: 3 (T1.1, T2.1, T3.1)
Cases found: 5 (EDGE: 2, NEGATIVE: 3 | MUST FIX: 1, SHOULD TEST: 3, DOCUMENT: 1)

## MUST FIX

### EC-1: `deleting` rejection mechanism is unspecified — the CAS THROWS, it does not return an outcome
- **Affected task:** T2.1
- **Kind:** NEGATIVE (invalid source state → must fail-fast typed, not 500)
- **Family:** State
- **Scenario:** T2.1 says "map an illegal-transition **outcome** to a typed 409/422". But `updateIfUnchanged` (and `update`) **throw** `invalid transition …` on an illegal status change — there is no `outcome` variant for it. For a `deleting` doc, `deleting→pending` is (correctly) forbidden, so the CAS throws and — with no explicit handling — escapes as a 500, which is the exact failure mode #74 is closing.
- **Impact:** without a concrete mechanism the implementer either (a) ships a 500 for `deleting` (bug), or (b) wraps the CAS in a broad try/catch that also swallows genuine errors (fragile).
- **Suggested fix:** fail-fast at the boundary — reject `deleting` explicitly BEFORE the CAS in both handlers: `if (doc.status === 'deleting') return c.json({ error: 'document_deleting', id }, 409);`. This keeps the CAS/`updateIfUnchanged` throw as a genuine invariant-violation signal (never reached in normal flow) and gives a typed 409. Add a one-line helper `documentDeleting(c, id)` mirroring `documentConflict`. (Do NOT rely on catching the transition throw — validate the boundary, per `error-handling.md §2`.)

## SHOULD TEST

### EC-2: always-enqueue + pg-boss singleton dedup could return a null job id → stranded again
- **Affected task:** T2.1 / T3.1
- **Kind:** NEGATIVE (queue returns no id)
- **Suggested test:** `test_reingest_enqueues_a_non_null_job_id` — the T3.1 real-PG re-ingest tests already assert "a fresh `job_id` (≠ the cancelled one)"; make that assertion explicit that `job_id` is a NON-EMPTY string (not just different), so a `queue.send` that dedups to `null`/`''` (INGEST_SEND_OPTIONS singleton window after a rapid cancel+resend) is caught as a stranded doc rather than passing. Assert the persisted `metadata.job_id` is a non-empty string.

### EC-3: re-ingest of a `failed` doc carrying a stale `job_id` in metadata
- **Affected task:** T3.1
- **Kind:** EDGE (valid but non-null observed job_id on a non-cancellable state)
- **Suggested test:** `test_reingest_failed_doc_with_stale_job_id` — seed `failed` + `metadata.job_id='old'`; PUT /raw. Assert: CAS conditions on `(failed, 'old')` and succeeds (expected matches observed), `tryCancelActiveJob` is NOT called (failed is not cancellable), one fresh `queue.send`, final `status='pending'` with the NEW job_id overwriting `'old'`.

### EC-4: two concurrent re-ingests where BOTH observe `processing` (the #71 race on a non-ready state)
- **Affected task:** T3.1
- **Kind:** NEGATIVE (concurrent losers)
- **Suggested test:** `test_concurrent_reingest_of_processing_one_wins` — extend the #71 two-connection race to seed `processing` instead of `ready`: assert exactly one `updated` (→ cancel + one enqueue) and one `conflict` (409, no enqueue, no cancel). Proves the fix composes with #71's CAS across the newly-legal `processing→pending` edge. (Cheap — reuses the existing race harness.)

## DOCUMENT

### EC-5: a cancelled `processing` job that pg-boss cannot stop mid-flight double-processes
- **Kind:** NEGATIVE (best-effort cancel)
- **Accepted risk:** already accepted by #70's cancel-then-reingest design and listed in the plan's Drawbacks. `deleteByDocumentId` clears old chunks before the fresh enqueue; both the (possibly still-running) old job and the fresh job read the SAME new `raw_content`. Duplicate-chunk risk exists only in the narrow window where cancel fails on an actively-running job; not made worse by this plan. No fix here.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 0 | 0 |
| T2.1 | 0 | 2 | 1 | 1 | 1 |
| T3.1 | 1 | 2 | 0 | 3 | 0 |

**Coverage check:** every task touching the state/queue boundary has both an EDGE and a NEGATIVE case considered. The one MUST FIX (EC-1) closes the only path that would re-introduce a 500.

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (explicit `deleting` fail-fast before the CAS) into T2.1; fold EC-2/EC-3/EC-4 into the T2.1/T3.1 TDD.
