# Edge Case Review — r6-api-webhook-outbox

Date: 2026-06-19
Tasks analyzed: 8 (T0.1, T1.1, T2.1, T3.1, T4.1, T5.1, T6.1)
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

## SHOULD TEST

### EC-1: reconciler re-enqueue send fails mid-batch
- **Affected task:** T4.1
- **Scenario:** `claimOrphanedDeliveries` returns N rows; `queue.send` throws on row k.
- **Suggested test:** `reconcile_continues_after_send_failure` — assert rows before AND after k are still attempted (best-effort per-row try/catch), the failed row is NOT stamped (stays orphan for next tick), and `reEnqueued` counts only successes. (T4.1 already specifies per-row best-effort; add this explicit assertion.)

## DOCUMENT

### EC-2: post-enqueue job loss is OUT OF SCOPE for the minimal H1 fix
- **Accepted risk:** the orphan predicate requires `enqueued_at IS NULL`, so a row whose job WAS enqueued (enqueued_at stamped) but then vanished without delivered_at/failed_at is NOT reclaimed. This is acceptable: pg-boss durably persists jobs in Postgres (job loss requires DB corruption, far rarer than the recordDelivery→send crash window H1 targets). Reclaiming stamped-but-stale rows would risk double-delivery against legitimate in-flight retries (`next_retry_at`). A future `r7-webhook-stuck-recovery` slice can add a longer-threshold stale-stamped sweep if needed. The H1 fix (crash window) is fully closed by the `enqueued_at IS NULL` predicate.

### EC-3: huge orphan backlog
- **Accepted risk:** a large backlog (e.g., queue down for hours) drains at `batchLimit` rows per tick. This is bounded and eventually consistent — the desired behavior. `batchLimit` + interval are env-tunable if drain rate is insufficient.

## Summary

| Task | Edges | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------|----------|-------------|----------|
| T4.1 | 2 | 0 | 1 | 1 |
| (scope) | 1 | 0 | 0 | 1 |

**Verdict:** PLAN OK (EC-1 reinforces an existing T4.1 best-effort assertion; EC-2/EC-3 are documented scope boundaries).
