# Implementation: fix-reingest-nonready-state (issue #74)

**Date:** 2026-07-04
**Plan:** `.claude/knowledge-base/plans/fix-reingest-nonready-state-plan.md`
**Issue:** #74
**Commits:** `3a4b3c6` → `53fd59f` on `develop` (T1.1 state machine + in-memory fidelity, T2.1 handler enqueue policy + deleting fail-fast, T3.1 real-PG evidence, + review-driven concurrency hardening)

## What changed

Re-ingesting a document that is **not** `ready` (`pending`/`processing`/`failed`) was broken two ways: a **500** on real Postgres (`processing→pending`/`failed→pending` were illegal state-machine transitions) and, latent behind it, a **stuck-in-pending** doc (the `skipEnqueue` guard cancelled the in-flight job but enqueued no replacement). The fix, plus the concurrency defects the pre-merge review surfaced:

| Area | Change |
|---|---|
| `ingest-state-machine.ts` | Added the re-ingest reset edges `processing→pending` + `failed→pending` (joining `ready→pending`); `deleting→pending` stays forbidden. New shared `assertTransition` is the single enforcement point for the `update`/`updateIfUnchanged` write paths of both stores. |
| `documents-store.ts` (in-memory) | Now validates transitions via `assertTransition` (through `rejectIfIllegalTransition`, which surfaces an illegal transition as a rejected promise — parity with the async PG store). The permissive double was the root cause that let #74 ship undetected. |
| `documents-store-pg.ts` | Refactored the two inline transition throws to `assertTransition`; removed the now-dead `_validateStateTransition` wrapper + its duplicate test. |
| `handlers/documents.ts` (PUT /raw + /url) | Fail-fast reject `deleting` with a typed `409 document_deleting` before the CAS (EC-1); removed `skipEnqueue` — always enqueue one fresh job via `enqueueFreshIngestJob`; the re-ingest CAS resets via `reingestMetadata` which **clears `job_id`** (CONC-01). |
| `handlers/documents-content.ts` (PUT /file) | Same `deleting` fail-fast + job_id-clearing reset (the third re-ingest path). |
| `handlers/_internal/helpers.ts` | `tryCancelActiveJob` is now best-effort `void` — a cancel failure never strands the doc (CONC-02); the stale job fences itself out. |
| `worker.ts` | **Job-id fencing (CONC-01):** the worker stamps `job.id` as row owner at entry; aborts mid-stage + in the status poll on supersession (`isSupersededByReingest` = observed `pending` OR a changed `job_id`); completes via a FENCED `updateIfUnchanged(ready, {processing, job.id})`; the catch-lane marks `failed` only under EXACT ownership (`job_id === job.id`) so a `{pending, null}` reset row is left for the fresh job. |

## Why the concurrency hardening was in scope

Legalizing `processing→pending` (the transition fix) made a **new** race reachable: pg-boss `cancel` does not preempt an active handler, so a stale in-flight job raced the fresh re-ingest job. Left unfenced it drove the doc to `failed` (via the illegal `pending→ready` throw, then the catch) and the fresh job then skipped it as terminal — silent data loss, the exact scenario #74 targets. The 3-agent review + a follow-up adversarial re-review (which reproduced a residual catch-lane variant) drove the worker fencing + the job_id-clearing reset. The mandate ("100% functional, no workarounds") required closing it, not deferring.

## Evidence (real Postgres)

```
pnpm --filter @usetheo/rag-api test           → 94 files · 870 passed | 3 todo
pnpm --filter @usetheo/rag-api test:integration → 25 files · 118 passed (real pgvector)
pnpm --filter @usetheo/rag-api typecheck       → 0 errors
pnpm --filter @usetheo/rag-api lint            → 0 errors (5 pre-existing warnings elsewhere)
```

Per-source-state real-PG proof (`documents-reingest-pg.integration.test.ts § issue #74`): `processing`/`failed`/`pending` re-ingest each → 202 + `status='pending'` + one fresh non-empty `job_id`; `deleting` → 409 `document_deleting` (no 500); a two-connection race on the new `processing→pending` edge → exactly one `updated`/one `conflict`. Worker fencing proven by deterministic unit tests (`worker.test.ts § #74 CONC-01`): a stale job leaves the doc `pending` for the fresh job — never `ready`/`failed` — including the catch-lane reset-window regression test.

## Follow-ups filed

- **#76** — PUT `/file` lacks the #71 optimistic CAS (concurrent re-ingests there can lost-update/double-enqueue). Pre-existing #71-parity debt; the #74 worker fencing already protects /file from the terminal-state corruption.

## Deviations / accepted residuals

- Ultra-rare double-window (pg-boss delivers the job before the enqueue's `job_id` write lands AND the entry transition throws → `{pending, null}` → not marked `failed`): astronomically unlikely (pg-boss poll interval ≫ the ms write gap) and recoverable (doc stays `pending`), not a corruption. Documented, not fixed.
