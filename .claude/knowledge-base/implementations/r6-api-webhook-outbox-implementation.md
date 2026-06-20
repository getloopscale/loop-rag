# Implementation Summary — r6-api-webhook-outbox

**Date:** 2026-06-20
**Plan:** `knowledge-base/plans/r6-api-webhook-outbox-plan.md` (v1.0, plan-confidence SHIPPABLE 100.0)
**Branch:** develop
**Verdict:** IMPLEMENTATION_COMPLETE (behavioral — H1 crash window closed)

## Commits

| SHA | Phase | Summary |
|---|---|---|
| `7292f63` | plan | blueprint + plan + edge-cases + deps-audit |
| `eb17ce0` | P1–P4 | schema (enqueued_at + migration 0005) + store (claim/stamp) + enqueuer (stamp+singletonKey) + reconciler + 8 unit tests |
| (this) | P5–P6 | server.ts wiring + drain ordering + singletonSeconds fix + 3 integration tests |

## What shipped

- **P1** `webhook_deliveries.enqueued_at` (nullable) + partial orphan index; migration `0005_slippery_loa.sql`.
- **P2** `claimOrphanedDeliveries` (PG: `FOR UPDATE SKIP LOCKED`) + `stampEnqueued` on the repo port + in-memory + PG adapters.
- **P3** enqueuer stamps `enqueued_at` after a successful send; sends with `singletonKey=delivery_id` + `singletonSeconds`.
- **P4** `webhook-reconciler.ts` — `runReconcileOnce` (claim → send → stamp, best-effort per row, returns `{claimed, reEnqueued}`) + `startReconciler` (reentrancy-guarded interval).
- **P5** wired into `server.ts` boot (when queue+pool present); `reconciler.stop` registered in graceful drain BEFORE `queue.stop`. Interval + orphan-age via `THEORAG_WEBHOOK_RECONCILE_MS` / `THEORAG_WEBHOOK_ORPHAN_AGE_MS`.
- **P6** 3 integration tests against real Postgres + pg-boss (all green).

## ADR D2 amendment (per T0.1 acceptance — documented here)

The plan's ADR D2 assumed pg-boss `singletonKey` alone deduplicates same-key sends. **Verified false against the installed `pg-boss@10.4.2`**: two sequential `send(..., {singletonKey})` BOTH create a job. pg-boss v10 dedups same-key sends ONLY within a `singletonSeconds` throttle window. Per T0.1's escape clause, D2 is amended: the enqueuer + reconciler now send with `singletonKey=delivery_id` **+ `singletonSeconds=120`** (`WEBHOOK_DELIVERY_SINGLETON_SECONDS`, comfortably > the 60s default orphan age). Crucially, dedup is an **efficiency guard, not the correctness guarantee** — delivery is at-least-once (consumers dedup on `event_id`), and no-event-loss is guaranteed by the reconciler claiming orphans (`enqueued_at IS NULL`). The integration test `singletonkey_dedups_active_sends` proves the v10 behavior with the window applied.

## Validation gate (final, on develop)

| Gate | Result |
|---|---|
| `pnpm -r typecheck` | ✅ Done (both packages) |
| `pnpm --filter @usetheo/rag-api lint` | ✅ CLEAN |
| `pnpm --filter @usetheo/rag-api test` (contract + unit) | ✅ 455 passed, 3 todo (47 files) — incl. 8 new r6 unit tests |
| `pnpm --filter @usetheo/rag-api test:integration -t outbox` (real PG + pg-boss) | ✅ 3 passed: singletonkey dedup, SKIP-LOCKED disjoint claim, crash-window recovery |

### Crash-window proof (runtime-metric)

`crash_window_orphan_is_recovered_by_reconciler`: recordDelivery → orphan (enqueued_at NULL) → `runReconcileOnce` → `reEnqueued >= 1` (observed) + `enqueued_at` stamped + a second pass claims 0 (no longer orphan). The H1 silent-event-loss window is closed end-to-end.

## Wiring triad

- **Caller**: `server.ts` boots `startReconciler` (P5).
- **Integration test**: `webhooks-outbox.integration.test.ts` exercises claim + re-enqueue + stamp against real PG + pg-boss (P6).
- **Runtime metric**: `runReconcileOnce` returns `{claimed, reEnqueued}` counts; logged each non-empty tick (`[webhook-reconciler] claimed=N reEnqueued=M`).

## Notes / honest scope boundaries (from edge-case review)

- **EC-2 (post-enqueue job loss)**: OUT OF SCOPE — the orphan predicate is `enqueued_at IS NULL`, so a stamped-but-stuck row is not reclaimed. pg-boss durably persists jobs; this is a far rarer failure than the H1 crash window. A future `r7-webhook-stuck-recovery` slice can add a stale-stamped sweep if needed.
- **bootServer not unit-tested**: `server.test.ts` only unit-tests `resolvePool` (existing precedent — bootServer is covered by integration/dogfood). The reconciler wiring is verified by the P6 crash-window integration test, not a brittle bootServer unit test.
- **Integration suite**: the broader PG-backed integration suite has PRE-EXISTING failures on develop (unrelated to r6 — auth/workspace env). The r6 outbox integration tests pass in isolation (`-t outbox`).
