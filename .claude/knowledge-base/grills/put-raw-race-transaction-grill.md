---
slug: put-raw-race-transaction
date: 2026-06-12
questions_asked: 2
decisions_resolved: 2
verdict: READY_FOR_PLAN
---

# Grill: PUT /raw race condition — transaction design

## Decision tree resolved

1. **Accept last-write-wins for PUT /raw** — the PG store `update()` already uses `SELECT ... FOR UPDATE` internally. Two concurrent PUTs produce correct final state (last writer's content wins). No handler-wide transaction needed — the cost (pool access in handler, DIP boundary violation) exceeds the benefit for a race whose outcome is semantically correct per REST PUT semantics.

2. **Add idempotency guard before enqueue** — check `doc.status !== 'pending'` before calling `enqueueIngestJob` to prevent duplicate jobs when two concurrent PUTs both pass the `get()` check. The worker handles duplicates gracefully (per-stage status check), but avoiding the redundant job is cheap and reduces noise.

## Q&A log

### Q1: Transaction scope for PUT /raw
**Recommended**: Accept last-write-wins as correct for PUT. The PG store `update()` at `documents-store-pg.ts:139` already wraps the write in `db.transaction` + `SELECT ... FOR UPDATE`. The handler-level `get()` is outside this transaction, but the `update()` re-reads fresh state inside the lock. Transacting the entire handler (get → delete chunks → update → enqueue) would require passing the pool into the handler layer, violating DIP boundaries per `architecture.md § 2`.
**User decision**: Accepted — last-write-wins is correct for PUT.

### Q2: Double-enqueue protection
**Recommended**: Accept duplicate work as inofensivo — the worker self-checks status per stage.
**User decision**: Override — add a guard `doc.status !== 'pending'` before enqueue to prevent redundant jobs. The guard is cheap (one if-check) and reduces worker noise.

## Implementation notes

The fix for T1.6 (P2-P4 plan) becomes:
- Add `if (doc.status === 'pending') return c.json(updated, 200)` guard before `enqueueIngestJob` in PUT /raw and PUT /url handlers
- Document the last-write-wins ADR in the plan
- No repository interface changes needed
- No transaction changes needed
