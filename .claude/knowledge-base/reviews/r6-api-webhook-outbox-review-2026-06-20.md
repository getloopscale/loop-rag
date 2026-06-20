# Review: r6-api-webhook-outbox

**Date:** 2026-06-20
**Reviewers (spawned agents):** 5 — cross-validation, correctness+concurrency, tests, schema+migration, architecture+regression
**Diff base:** `3fe5ff3..HEAD` (3 r6 commits + 2 review-fix follow-ups)
**Findings:** BLOCKER: 0, HIGH: 0, MEDIUM: 1 (resolved), LOW: 7 (resolved/accepted), INFO: many
**Verdict:** **READY_TO_MERGE**

## Verdict rationale

0 BLOCKER, 0 HIGH. The single MEDIUM (first-deploy backfill) is resolved via a documented operator note + a confirmed bounded, idempotent, paced drain. All LOW findings are addressed or are intentional/fail-safe/pre-existing. Per `rules/cycle-review.md § Verdicts`, this qualifies as `READY_TO_MERGE`.

| Reviewer | Verdict |
|---|---|
| cross-validation | COMPLETE (all tasks T0.1–T6.1 + 9/9 Coverage Matrix; D2 amendment honestly documented) |
| correctness + concurrency | CORRECT (no event loss; at-least-once preserved; reentrancy + drain order correct) |
| tests | TESTS_SOLID (15 unit + 3 real-PG integration; deterministic SKIP-LOCKED; no weakened tests) |
| schema + migration | SCHEMA_SOUND after fix (additive nullable column + partial index matching the claim predicate exactly) |
| architecture + regression | SOUND (DIP reconciler; non-regressive enqueuer; full wiring triad) |

## MEDIUM finding (RESOLVED)

### F-MED-1 (schema r6-backcompat-01) — first-deploy backfill of pre-existing pending deliveries
- After migration `0005`, every pre-r6 pending `webhook_deliveries` row gets `enqueued_at = NULL` → becomes claimable by the reconciler on first boot.
- **Resolution:** (1) This is **correct recovery** — those are genuine orphans the outbox is meant to recover. (2) The drain is **bounded + paced**: the reconciler passes `batchLimit: 100` (verified in `server.ts`) with a 30s default interval, so it is a paced drain, not a thundering herd. (3) Re-enqueue is **idempotent** (singletonKey + at-least-once). (4) A **deploy note** was added to the CHANGELOG documenting the behavior + an opt-in pre-stamp escape hatch (`UPDATE webhook_deliveries SET enqueued_at = now() WHERE delivered_at IS NULL AND failed_at IS NULL`). Downgraded to accepted/documented.

## LOW findings (addressed / accepted)

- **CV-R6-07** (missing in-memory store unit tests) — **FIXED**: added `claim_returns_only_orphaned_rows` + `stamp_enqueued_sets_timestamp` to `webhook-endpoints-store.test.ts` (457 unit tests now pass).
- **CV-R6-08 / r6-corr-3** (ADR D2 grep token) — **RESOLVED via design**: pg-boss v10 needs `singletonSeconds`; the enqueuer + reconciler send with `singletonKey + singletonSeconds=120`. Honestly documented in the implementation log § "ADR D2 amendment". Dedup is an efficiency guard; no-loss rests on the `enqueued_at IS NULL` reconciler claim + worker idempotency on `delivery_id`.
- **r6-corr-1** (claim lock released before send → possible double-send under concurrent reconcilers) — **ACCEPTED (by design)**: at-least-once is the contract; singletonSeconds dedups the common window; consumers dedup on `event_id`. Fails safe toward redundant delivery, never loss.
- **r6-corr-2** (`stop()` doesn't await in-flight tick) — **ACCEPTED**: a send racing a stopping queue is caught per-row, leaves the row orphan (recovered next boot). No loss.
- **r6-migration-02** (non-CONCURRENT CREATE INDEX) — **ACCEPTED**: pre-existing Drizzle behavior; partial-index subset is tiny. Documented as a deploy caveat for large tables.
- **REG-OBS-7** (lint glob excludes `tests/`) — pre-existing project config, out of r6 scope (typecheck covers the integration test).
- **TEST-006** (unit idempotency uses a fake queue) — acceptable; the real pg-boss dedup is proven in the integration `singletonkey` test.

## Cross-validation summary

- Plan tasks: 7 (T0.1, T1.1, T2.1, T3.1, T4.1, T5.1, T6.1) — all implemented.
- Coverage Matrix: 9/9 rows resolved.
- Crash-window proof (runtime-metric): `crash_window_orphan_is_recovered_by_reconciler` observes `reEnqueued >= 1` + `enqueued_at` stamped + second pass claims 0.

## Quality gates summary

- `pnpm -r typecheck`: ✅ PASS (both packages)
- `pnpm --filter @usetheo/rag-api lint`: ✅ PASS (0 errors/warnings)
- `pnpm --filter @usetheo/rag-api test`: ✅ 457 passed | 3 todo (47 files; +10 new r6 unit tests)
- `test:integration -t outbox` (real PG + pg-boss): ✅ 3 passed (singletonkey dedup, SKIP-LOCKED disjoint, crash-window recovery)
- `/code-quality`: ✅ PASS
- `/deps-audit`: ✅ PASS (no new deps; pg-boss v10 singletonKey/db/singletonSeconds verified)

## Spawned agents (audit trail)

`.claude/agents/review-r6-api-webhook-outbox-2026-06-20/findings/` — cross-validation (COMPLETE), correctness (CORRECT), tests (TESTS_SOLID), schema (SCHEMA_SOUND post-fix), architecture (SOUND).

## Handoff decision

**READY_TO_MERGE.** Slice B (H1 Transactional-Outbox reconciler) closes the webhook crash window end-to-end, proven against real Postgres + pg-boss, with at-least-once correctness, idempotent recovery, and a documented first-deploy backfill behavior.
