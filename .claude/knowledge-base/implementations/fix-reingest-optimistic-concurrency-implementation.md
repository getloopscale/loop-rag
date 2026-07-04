# Implementation: fix-reingest-optimistic-concurrency (issue #71)

**Date:** 2026-07-03
**Plan:** `.claude/knowledge-base/plans/fix-reingest-optimistic-concurrency-plan.md`
**Issue:** #71
**Commits:** `90dc78d` (T1.1 store CAS) → `96aeb91` (T2.1 handler wiring) on `develop`

## What changed

Two simultaneous re-ingests of the same document (PUT `/v1/documents/:id/raw` or
`/:id/url`) could race to double-enqueue an ingest job and clobber each other's
`job_id` (a classic lost update). The re-ingest write was a blind `update`. Added
an optimistic compare-and-set at the store layer and wired both handlers to
consume its outcome.

| File | Change |
|---|---|
| `packages/api/src/server/store/documents-store.ts` | `UpdateIfUnchangedOutcome` + `ExpectedDocumentState` types; `updateIfUnchanged` on `DocumentsRepository`; in-memory impl (single-threaded guard). |
| `packages/api/src/server/store/documents-store-pg.ts` | PG `updateIfUnchanged` — `db.transaction` → `SELECT … FOR UPDATE` → `not_found` if absent → `conflict` if observed `(status, job_id)` no longer matches → else `UPDATE … RETURNING` → `updated`. Mirrors the existing `update` transition-validation. |
| `packages/api/src/server/handlers/documents.ts` | Both PUT handlers replace the blind `update` with `updateIfUnchanged` conditioned on the observed `(status, job_id)`. `conflict` → `409 document_conflict` (no enqueue); `not_found` → 404; `updated` → cancel the confirmed-current job + delete chunks + enqueue. `documentConflict` + `observedJobId` helpers added. For `/url` the CAS stays **after** the fetch (a failed fetch still returns 502 before any mutation — #68/#70 preserved). |
| test doubles (`worker.test.ts`, `worker-boot.test.ts`, `chunks.contract.test.ts`, `worker-drain.integration.test.ts`) | extended for the new interface method. |

## Why CAS (not a lock or an app mutex)

The serialization point must be the DB row: a pessimistic lock held across the
multi-second URL fetch would block the pool; an in-process mutex would not survive
multiple API instances. `SELECT … FOR UPDATE` inside the CAS makes two racing
callers strictly serialize — the second blocks until the first commits, then
observes the mutated `(status, job_id)` and returns `conflict` instead of
clobbering. The write never spans the fetch: the handler fetches first, then CASes
on the state it observed pre-fetch.

## Evidence (real Postgres)

```
# unit + contract (94 files)
pnpm --filter @usetheo/rag-api test          → Test Files 94 passed · Tests 861 passed | 3 todo
# integration against real pgvector (THEORAG_PG_URI set)
pnpm --filter @usetheo/rag-api test:integration → Test Files 25 passed · Tests 113 passed  (was 108; +5 #71)
# the load-bearing two-connection race, isolated
pnpm --filter @usetheo/rag-api test:integration documents-reingest -t "CONCURRENCY"
   → 1 passed — two racing updateIfUnchanged on one doc → exactly one 'updated', one 'conflict'
# gates
pnpm --filter @usetheo/rag-api typecheck → 0 errors
pnpm --filter @usetheo/rag-api lint      → 0 errors (5 pre-existing warnings elsewhere)
```

The store-level integration proves the CAS on a REAL two-connection race:
`Promise.all([updateIfUnchanged(A), updateIfUnchanged(B)])` on the same row →
`[a.outcome, b.outcome].sort() === ['conflict', 'updated']`. The handler contract
tests prove the 409 wiring on a `conflict` outcome + success-still-202 with one
enqueue (no regression). The #68 (typed 502) and #70 (cancel-after-fetch) tests
stay green — the CAS-after-fetch ordering preserves both.

## Wiring triad

- **Caller:** both PUT re-ingest handlers invoke `updateIfUnchanged` on every request.
- **Integration test:** `documents-reingest-pg.integration.test.ts § issue #71` — 5 tests incl. the two-connection race against real PG.
- **Runtime signal:** the `409 document_conflict` response body is the observable
  ops signal that a concurrent re-ingest was rejected (visible in access logs +
  client-side); the loser never enqueues (no phantom job).

## Deviation from plan prose

The plan T2.1 prose sketched the CAS argument as `{ expectedStatus, expectedJobId }`;
the shipped signature is `expected: { status, jobId }` (matching the RED test
written first). Same semantics — the RED test is the ground truth.
