---
slug: r6-api-webhook-outbox
created_at: 2026-06-19
goal: Close the webhook enqueue crash-window by adding an idempotent reconciler that re-enqueues orphaned pending deliveries.
---

# Plan: Webhook Transactional-Outbox Reconciler (H1)

> **Version 1.0** — Eliminate the silent-event-loss crash window in `webhook-enqueuer.ts` (H1 from the architecture audit): `recordDelivery` (PG insert) and `queue.send` (enqueue) are two non-atomic operations, so a crash/queue-failure between them strands the `webhook_deliveries` row forever with no job. Per the r6 discovery blueprint (recommended design: reconciler-only, not full co-transaction outbox), add a nullable `enqueued_at` column + partial index, stamp it on successful send, use pg-boss `singletonKey = delivery_id` for idempotent enqueue, and run a periodic reconciler that claims orphaned pending rows via `FOR UPDATE SKIP LOCKED` and re-enqueues them. `webhook_deliveries` is already the durable outbox row and the delivery worker is already idempotent on `delivery_id`, so this is the minimal correct fix. At-least-once delivery is the webhook contract (consumers dedup on `event_id`).

## Goal

> Enable webhook events to survive a crash between delivery-record insert and job enqueue so that no `webhook_deliveries` row is left permanently pending, measured by a crash-window integration test (`recordDelivery` succeeds, `queue.send` throws) where the reconciler subsequently re-enqueues the orphaned row and the delivery worker marks it delivered.

## Context

The 2026-06-19 architecture audit flagged H1 (HIGH): `packages/api/src/server/webhooks/webhook-enqueuer.ts:54,70` writes the `webhook_deliveries` row then enqueues a pg-boss job as two separate log-and-continue operations. A process death or a `queue.send` failure between them leaves the row with `delivered_at IS NULL AND failed_at IS NULL` and no job — the event is silently stranded; nothing recovers it. The audit fenced this behavioral fix into its own cycle (it is NOT part of the r5 structural reorg).

The r6 discovery blueprint (`knowledge-base/discoveries/blueprints/r6-api-webhook-outbox-blueprint.md`, all 4 coverage corners + 2 ADRs, citations resolve) recommends a **reconciler-only** design over a full co-transaction outbox: the `webhook_deliveries` table already IS the durable outbox row, and the delivery worker is already idempotent on `delivery_id`. The reconciler additionally recovers post-enqueue job loss and historical orphans, at lower blast radius than coupling the best-effort fan-out loop into a transaction.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | 454 | (r4/r5) | drizzle schema; `webhook_deliveries` table at l.330 (id, endpoint_id, event_type, payload, attempt_count, delivered_at, failed_at, next_retry_at, created_at) | Existing columns + types unchanged; new column is additive nullable |
| `packages/core/src/infrastructure/db/migrations/` (NEW 0005) | 0 | — | drizzle-kit generated migrations | New migration is additive (ADD COLUMN + CREATE INDEX), non-destructive |
| `packages/api/src/server/store/webhook-endpoints-store.ts` | 140 | (r4) | `WebhookEndpointsRepository` port + in-memory impl; methods getInternalById/listActive/recordDelivery/markDelivered/markFailed | Existing method signatures unchanged; new methods added to port + both impls |
| `packages/api/src/server/store/webhook-endpoints-store-pg.ts` | 281 | (r4) | PG adapter; `recordDelivery` inserts at l.207-209 | Existing methods unchanged; new methods use the same `db`/pool |
| `packages/api/src/server/webhooks/webhook-enqueuer.ts` | 82 | (r4/r5) | best-effort fan-out: recordDelivery (l.54) + queue.send (l.70) | Same `enqueueWebhookDelivery` signature + best-effort semantics; adds enqueued_at stamp + singletonKey |
| `packages/api/src/server/webhooks/webhook-reconciler.ts` (NEW) | 0 | — | (NEW) periodic orphan-recovery loop | — |
| `packages/api/src/server/webhooks/webhook-reconciler.test.ts` (NEW) | 0 | — | (NEW) unit tests for claim+re-enqueue + idempotency | — |
| `packages/api/src/server/queue/queue.ts` | 132 | (r4/r5) | JOB_NAMES + WEBHOOK_DELIVERY_SEND_OPTIONS (l.26,90) | Existing exports unchanged; send options extended with singletonKey at call sites |
| `packages/api/src/server.ts` | 179 | (r4/r5) | server boot; wires queue + delivery worker | Same boot order (server.close → queue.stop → pool.end); reconciler interval cleared in drain |
| `packages/api/tests/integration/webhooks-outbox.integration.test.ts` (NEW) | 0 | — | (NEW) crash-window + reconciler integration test | — |

### Current callers / dependents

- **`enqueueWebhookDelivery`** (`webhooks/webhook-enqueuer.ts:37`): production callers `handlers/collections.ts`; worker status-transition path. Tests: `webhook-enqueuer.test.ts`. External: no.
- **`WebhookEndpointsRepository`** (`store/webhook-endpoints-store.ts:121`): consumed by `app.ts` (composition), `server.ts` (boot), the enqueuer, the delivery worker. Both impls (in-memory + PG) must implement new methods. External: no.
- **`webhook_deliveries` table**: written by `recordDelivery`; read/updated by delivery worker (markDelivered/markFailed) + (NEW) reconciler. External: no.

### Domain glossary

- **outbox row** — a `webhook_deliveries` row; durable record of intent-to-deliver written before the queue job.
- **orphaned/pending delivery** — `delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL` and `created_at` older than the reconcile threshold (the original `queue.send` never landed).
- **reconciler** — a periodic loop that claims orphaned rows (`FOR UPDATE SKIP LOCKED`) and re-enqueues them idempotently.
- **singletonKey** — pg-boss `SendOptions` field; a partial unique index dedups same-key jobs while active, making re-enqueue safe.
- **at-least-once** — the webhook delivery contract; duplicate deliveries are acceptable and consumers dedup on `event_id`.

### Architecture boundaries affected

Per `rules/architecture.md`: the reconciler is an `application`-layer concern (like the worker) living under `server/webhooks/`. It depends on the `WebhookEndpointsRepository` port + the pg-boss queue (both injected — DIP, `§2`). No handler change; no inner-layer-imports-outer violation (`§1`). The schema change is in `core/infrastructure` (the only layer that owns persistence).

## Prior Art & Related Work

- **Internal blueprint**: `knowledge-base/discoveries/blueprints/r6-api-webhook-outbox-blueprint.md` — ADR D1 (reconciler-only vs co-tx outbox), ADR D2 (singletonKey + enqueued_at), Recommended design, crash-window TDD shape.
- **Reference — pg-boss** (`knowledge-base/references/pg-boss/src/plans.ts`): partial unique index `job_i1` + `ON CONFLICT DO NOTHING` (l.507, l.1137) backs `singletonKey` dedup; verified present in installed `pg-boss@10.4.2` (`types.d.ts:102 singletonKey`, `:111 db?: Db`, `:116 SendOptions`).
- **Reference — inngest-js** (`knowledge-base/references/inngest-js/packages/inngest/src/types.ts`): idempotency-key + at-least-once memoization model — consumers dedup on event id.
- **Reference — bullmq** (`knowledge-base/references/bullmq/src/classes/job.ts`): jobId-based dedup, at-least-once semantics.
- **Project precedent**: `store/documents-store-pg.ts` uses pg + drizzle with the same DI-injected `Pool`; `rate_buckets`/checkpoints precedent for `FOR UPDATE SKIP LOCKED`-style claims.

## Dependencies

No new runtime or dev dependencies. The fix uses pg-boss `^10.4.2` features already installed and verified: `singletonKey` (`node_modules/.pnpm/pg-boss@10.4.2/.../types.d.ts:102`), `db?: Db` connection option (`:111`), `SendOptions` (`:116`), `deadLetter` (`:107`). Reuses `drizzle-orm`, `pg`, `@paralleldrive/cuid2`.

| Dependency | Version (pinned) | New? | Rationale |
|---|---|---|---|
| `pg-boss` | `^10.4.2` | no | `singletonKey` + `db` tx option already present; verified in installed typings |
| (none added) | — | no | Reconciler is in-tree; no new lib |

## Objective

- [ ] `webhook_deliveries` has a nullable `enqueued_at timestamptz` column + a partial index on the orphan predicate (additive migration 0005).
- [ ] `enqueueWebhookDelivery` stamps `enqueued_at` after a successful `queue.send` and sends with `singletonKey = delivery_id`.
- [ ] `WebhookEndpointsRepository` gains `claimOrphanedDeliveries(limit, olderThan)` (SKIP LOCKED) + `stampEnqueued(deliveryId, at)`, implemented in BOTH the in-memory and PG adapters.
- [ ] A `webhook-reconciler.ts` periodic loop claims orphaned rows and re-enqueues them idempotently (singletonKey), then stamps `enqueued_at`.
- [ ] The reconciler is wired into `server.ts` boot and its interval is cleared during graceful drain.
- [ ] A crash-window integration test proves recovery; a concurrency test proves no double-enqueue under concurrent reconcilers.

## ADRs

### D1 — Reconciler-only, NOT a full co-transaction outbox

- Decision: recover orphaned deliveries with a periodic reconciler rather than wrapping the business mutation + `webhook_deliveries` insert + job enqueue in one transaction.
- Rationale: `webhook_deliveries` is already the durable outbox row and the delivery worker is already idempotent on `delivery_id` (blueprint ADR D1). A reconciler is lower blast radius (no handler/tx-plumbing change), and additionally recovers post-enqueue job loss and historical orphans. The co-tx outbox is possible (pg-boss `send({db})` enlists in a caller tx) but couples the best-effort fan-out loop for a window the reconciler already closes (KISS/YAGNI, `architecture.md`).
- Alternatives considered: (a) full co-tx outbox — rejected, higher blast radius, touches every emit caller; (b) do nothing / accept loss — rejected, H1 is HIGH severity (silent event loss).
- Consequences: a bounded recovery latency (the reconcile interval) for the rare crash-window case; no change to the happy-path emit semantics.

### D2 — Dedup via pg-boss `singletonKey = delivery_id`; `enqueued_at` is a scan filter, not the correctness guarantee

- Decision: every `queue.send` for a delivery uses `singletonKey = delivery_id`; add `enqueued_at` only to narrow the reconciler's orphan scan.
- Rationale: pg-boss's partial unique index + `ON CONFLICT DO NOTHING` (blueprint: `pg-boss/src/plans.ts:507,1137`) makes the original-send-vs-reconciler-send race safe at the SQL layer — the loser's `send` returns null, no second job. Correctness never depends on `enqueued_at`; it only avoids re-scanning already-enqueued rows.
- Alternatives considered: (a) `enqueued_at` as the sole guard — rejected, a check-then-send race would still double-enqueue without singletonKey; (b) a DB advisory lock per delivery — rejected, singletonKey + SKIP LOCKED is simpler and pg-boss-native.
- Consequences: re-enqueue is idempotent even under concurrent reconcilers; at-least-once delivery is preserved (consumers dedup on `event_id`).

### D3 — Reconciler claims rows with `FOR UPDATE SKIP LOCKED`

- Decision: the reconciler `SELECT ... FOR UPDATE SKIP LOCKED LIMIT n` over the orphan predicate, re-enqueues each, stamps `enqueued_at`, commits per batch.
- Rationale: SKIP LOCKED lets multiple reconciler instances (or a reconciler racing a future scaled deployment) claim disjoint batches without blocking or double-processing (`architecture.md` data-flow; pg-native concurrency primitive).
- Alternatives considered: (a) plain `SELECT` then update — rejected, two reconcilers would claim the same rows (lost-update / double-enqueue); (b) a global advisory lock serializing the whole reconcile — rejected, kills throughput and adds a single point of contention.
- Consequences: the reconciler is safe to run in >1 process; correctness holds under concurrency.

### D4 — Reconciler runs in the server process via a cleared-on-drain interval

- Decision: boot the reconciler as a `setInterval` loop in `server.ts` (which already holds `pool` + `queue`), and clear it in the graceful-drain sequence before `queue.stop`.
- Rationale: the server process already owns the queue producer + pool; co-locating the reconciler avoids a new process/deployment unit (KISS). Clearing the interval on drain prevents enqueue-after-stop races (`graceful-drain` ordering invariant).
- Alternatives considered: (a) a pg-boss `schedule()` cron job — rejected, adds queue-internal scheduling complexity for a simple periodic scan; (b) a separate reconciler process — rejected, YAGNI at current scale.
- Consequences: one more lifecycle hook in `server.ts` drain; reconciler stops cleanly on SIGTERM.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| pg-boss v10 `singletonKey` semantics (active-window dedup) differ from the v12 reference the blueprint cited | Medium | Verified `singletonKey`/`db`/`SendOptions` present in installed `pg-boss@10.4.2` typings (Baseline); P0 re-verifies behavior with a real send-twice test before relying on it | implementer |
| Reconciler re-enqueues a row whose original job is still in-flight (near-simultaneous) → duplicate delivery | Low | singletonKey dedups; worst case at-least-once duplicate, which the webhook contract permits (consumers dedup on `event_id`) | implementer |
| Reconcile interval too aggressive → scan load on `webhook_deliveries` | Low | partial index on the orphan predicate keeps the scan cheap; interval + `olderThan` threshold are env-tunable | implementer |
| Migration 0005 applied via `db:push` in dev skips the INSERT-less ADD COLUMN seed | Low | ADD COLUMN is nullable (no backfill needed); `drizzle-kit generate` produces the canonical migration for prod | implementer |
| Two reconcilers double-claim the same batch | Medium | `FOR UPDATE SKIP LOCKED` (D3) makes batches disjoint; concurrency test asserts no double-enqueue | implementer |

## Unresolved Questions

- Q1 — RESOLVED at plan time (blueprint Unresolved Q1): pg-boss v10 vs v12 `singletonKey` — verified present in installed v10.4.2 typings; P0 adds a behavioral send-twice test to confirm dedup before the reconciler depends on it.
- Q2 — What reconcile interval + `olderThan` threshold default? Resolved: default interval 30s, `olderThan` 60s (a real job is expected to be picked up within 60s); both env-tunable (`THEORAG_WEBHOOK_RECONCILE_MS`, `THEORAG_WEBHOOK_ORPHAN_AGE_MS`). `/edge-case-plan` reviews the defaults.
- Q3 — Does the reconciler cap re-enqueue attempts to avoid infinite re-enqueue of a permanently-unsendable row? Resolved: the delivery worker marks `failed_at` on non-retriable status, which exits the orphan predicate; a row that never reaches the worker (queue down) is retried each tick until the queue recovers (the desired recovery behavior).

## Dependency Graph

```
P0 (verify pg-boss v10 singletonKey) ──▶ P1 (schema + migration) ──▶ P2 (store methods)
                                                                          │
                                                                          ▼
                                          P3 (enqueuer: stamp + singletonKey) ──▶ P4 (reconciler)
                                                                                      │
                                                                                      ▼
                                                                          P5 (wire in server.ts boot)
                                                                                      │
                                                                                      ▼
                                                                   P6 / Final (integration + crash-window + gate)
```

All phases sequential except P3 can start once P2 lands.

---

## Phase 0: Verify pg-boss v10 singletonKey

**Objective:** Prove the installed pg-boss dedups same-`singletonKey` sends before the reconciler relies on it.

### T0.1 — Behavioral send-twice dedup test

#### Objective
Add a focused integration test asserting two `queue.send(name, data, {singletonKey: K})` for the same K while the first job is active produce exactly one queued job.

#### Why this step (action + reasoning)
1. **What this step does** — sends the same singletonKey twice against the real pg-boss v10 queue and asserts a single active job.
2. **Why it is necessary now** — the blueprint cited v12 sources but the codebase pins v10.4.2 (Drawback #1); the reconciler's idempotency rests on this behavior, so it is verified FIRST (D2).

#### Evidence
`pg-boss@10.4.2/types.d.ts:102 singletonKey`; blueprint ADR D2 (`pg-boss/src/plans.ts:507,1137`).

#### Files to edit
```
packages/api/tests/integration/webhooks-outbox.integration.test.ts — NEW: dedup probe (first test)
```

#### Deep file dependency analysis
New integration test; uses the real queue via `resolveQueue` + `THEORAG_PG_URI` (skips when absent, per `describeIntegration`).

#### Tasks
1. Boot a real pg-boss queue; create the webhook_delivery queue.
2. `send(..., {singletonKey: 'k1'})` twice; assert one active job (query pg-boss state or worker receives once).

#### TDD
```
RED:     webhook_singletonkey_dedups_active_sends() — two sends, assert 1 job (fails if v10 differs)
GREEN:   if v10 confirms dedup, test passes as-is; if not, fall back to SQL SKIP-LOCKED-only design (D2 escape) and update D2
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t singletonkey
```

#### Concurrency tests
This task probes a **concurrent** dedup guarantee: two near-simultaneous sends with the same singletonKey must collapse to one active job (a happens-before observation on the queue state after both sends resolve). Acceptable race-aware signal: the two-send dedup assertion is the race test.

#### Acceptance Criteria
- [ ] `webhook_singletonkey_dedups_active_sends` asserts exactly 1 active job for 2 same-key sends — `pnpm --filter @usetheo/rag-api test:integration -t singletonkey` exits 0.
- [ ] If v10 dedup differs, D2 is updated to the SKIP-LOCKED-only guarantee before P4 — the implementation log records the decision (`grep -c SKIP-LOCKED-only <impl-log>` ≥ 1).

#### DoD
- [ ] pg-boss v10 dedup behavior confirmed (or D2 amended); test green or SKIP (no PG).

---

## Phase 1: Schema + migration

**Objective:** Add the `enqueued_at` column + orphan partial index.

### T1.1 — Add `enqueued_at` column + partial index

#### Objective
Add `enqueued_at timestamptz` (nullable) to `webhook_deliveries` and a partial index on `(created_at)` where the orphan predicate holds; generate migration 0005.

#### Why this step (action + reasoning)
1. **What this step does** — edits `schema.ts` to add the column + index, runs `drizzle-kit generate` to emit `0005_*.sql`.
2. **Why it is necessary now** — the reconciler scan filters on `enqueued_at IS NULL`; the partial index keeps the scan cheap (D2, Drawback #3). Additive + nullable = non-destructive (no backfill).

#### Evidence
`schema.ts:330` `webhook_deliveries`; blueprint Recommended design (enqueued_at + partial index).

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add enqueued_at column + partial index on webhook_deliveries
packages/core/src/infrastructure/db/migrations/0005_*.sql — NEW (drizzle-kit generate output)
```

#### Deep file dependency analysis
`webhook_deliveries` (Baseline row): add one nullable column + one partial index. Downstream: `WebhookDeliveryRow` type gains `enqueued_at: Date | null`; store methods read/write it.

#### Deep Dives
- Index predicate: `CREATE INDEX ... ON webhook_deliveries (created_at) WHERE delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL`.
- Invariant: existing columns/types unchanged (Baseline invariant); migration is ADD COLUMN + CREATE INDEX only.

#### Tasks
1. Add `enqueued_at: timestamp('enqueued_at', { withTimezone: true })` to the table.
2. Add the partial index via drizzle's index builder.
3. `pnpm --filter @usetheo/rag exec drizzle-kit generate` → 0005 migration.

#### TDD
```
RED:     pnpm --filter @usetheo/rag-api typecheck — fails where store methods reference enqueued_at before the column exists
GREEN:   column added; WebhookDeliveryRow includes enqueued_at; typecheck clean
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag exec drizzle-kit generate && pnpm -r typecheck
```

#### Concurrency tests
(none — single-threaded) schema definition + migration generation involve no concurrent code path.

#### Acceptance Criteria
- [ ] `webhook_deliveries.enqueued_at` exists (nullable) — `grep -n enqueued_at packages/core/src/infrastructure/db/schema.ts` returns the column.
- [ ] Migration `0005_*.sql` exists and contains `ADD COLUMN "enqueued_at"` + a partial `CREATE INDEX` — `ls packages/core/src/infrastructure/db/migrations/0005_*.sql`.
- [ ] `pnpm -r typecheck` clean.

#### DoD
- [ ] Column + index + migration present; typecheck clean.

---

## Phase 2: Store methods

**Objective:** Add `claimOrphanedDeliveries` + `stampEnqueued` to the port + both adapters.

### T2.1 — Extend `WebhookEndpointsRepository` with claim + stamp

#### Objective
Add `claimOrphanedDeliveries(args)` (SKIP LOCKED scan) and `stampEnqueued(deliveryId, at)` to the port; implement in the PG adapter and the in-memory adapter.

#### Why this step (action + reasoning)
1. **What this step does** — extends the repository contract with the two operations the reconciler + enqueuer need, in both implementations.
2. **Why it is necessary now** — the reconciler depends on a SKIP-LOCKED claim (D3) and the enqueuer needs to stamp `enqueued_at` (D2); both belong behind the existing port (DIP, `architecture.md §2`).

#### Evidence
`store/webhook-endpoints-store.ts:121` port; `:207` recordDelivery in PG adapter; D3 (SKIP LOCKED).

#### Files to edit
```
packages/api/src/server/store/webhook-endpoints-store.ts — add 2 methods to interface + in-memory impl
packages/api/src/server/store/webhook-endpoints-store-pg.ts — add 2 methods to PG adapter
packages/api/src/server/store/webhook-endpoints-store.test.ts — RED tests for claim+stamp (in-memory)
packages/api/src/server/store/webhook-endpoints-store-pg.test.ts — RED tests for SKIP LOCKED claim (PG)
```

#### Deep file dependency analysis
Port gains 2 methods → both impls must implement (typecheck enforces). `claimOrphanedDeliveries` returns rows where `delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL AND created_at < olderThan`, `FOR UPDATE SKIP LOCKED LIMIT n`. `stampEnqueued` sets `enqueued_at`. Downstream: enqueuer (stamp), reconciler (both).

#### Deep Dives
- `claimOrphanedDeliveries({ limit, olderThan })`: PG impl runs the SKIP LOCKED select inside a transaction; returns `{id, endpoint_id, payload}[]`. In-memory impl filters the Map + returns up to `limit` (no real locking; deterministic for unit tests).
- Invariant: existing store methods unchanged.
- Edge case: empty result → returns `[]` (no error).

#### Pseudo-code / Signatures
```pseudocode
claimOrphanedDeliveries(args: { limit: number; olderThan: Date }): Promise<OrphanedDelivery[]>
  -- PG: BEGIN; SELECT id, endpoint_id, payload FROM webhook_deliveries
  --     WHERE delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL
  --       AND created_at < $olderThan
  --     ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT $limit; ... COMMIT
stampEnqueued(deliveryId: string, at: Date): Promise<void>
  -- UPDATE webhook_deliveries SET enqueued_at = $at WHERE id = $deliveryId
```

#### Tasks
1. Add the 2 method signatures to the port.
2. Implement in PG adapter (SKIP LOCKED + UPDATE).
3. Implement in in-memory adapter (filter + set).

#### TDD
```
RED:     claim_returns_only_orphaned_rows() — seeds delivered/failed/enqueued/pending rows; asserts only the pending-old one returned
RED:     stamp_enqueued_sets_timestamp() — asserts enqueued_at set
RED:     claim_skips_locked_rows() (PG) — two concurrent claims return disjoint sets
GREEN:   implement both methods in both adapters
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t webhook-endpoints && THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t skip-locked
```

#### Concurrency tests
`claim_skips_locked_rows` is the race-aware test: two concurrent `claimOrphanedDeliveries` transactions against the real PG must return DISJOINT row sets (FOR UPDATE SKIP LOCKED invariant, D3). Asserts no row appears in both claims — a happens-before observation on the two committed claims, proving the lost-update/double-claim race cannot occur.

#### Acceptance Criteria
- [ ] Port + both adapters implement `claimOrphanedDeliveries` + `stampEnqueued` — `pnpm -r typecheck` clean (port forces both impls).
- [ ] `claim_returns_only_orphaned_rows` + `stamp_enqueued_sets_timestamp` green — `pnpm --filter @usetheo/rag-api test -t webhook-endpoints` exits 0.
- [ ] `claim_skips_locked_rows` (PG) asserts disjoint sets — `pnpm --filter @usetheo/rag-api test:integration -t skip-locked` exits 0 (or SKIP without PG).

#### DoD
- [ ] Both methods in both adapters; unit + (PG) concurrency tests green; typecheck clean.

---

## Phase 3: Enqueuer stamps + singletonKey

**Objective:** Make the happy-path send idempotent + self-narrowing.

### T3.1 — Stamp `enqueued_at` after send + use `singletonKey`

#### Objective
After a successful `queue.send`, call `stampEnqueued(deliveryId, now)`; pass `singletonKey: deliveryId` in the send options.

#### Why this step (action + reasoning)
1. **What this step does** — extends `enqueueWebhookDelivery` so a successful send marks the row enqueued (narrowing the reconciler scan) and is deduplicated by delivery_id.
2. **Why it is necessary now** — without the stamp, the reconciler would re-enqueue already-sent rows; without singletonKey, the original-vs-reconciler race would double-enqueue (D2).

#### Evidence
`webhooks/webhook-enqueuer.ts:54,70`; `queue/queue.ts:90` WEBHOOK_DELIVERY_SEND_OPTIONS; D2.

#### Files to edit
```
packages/api/src/server/webhooks/webhook-enqueuer.ts — add stampEnqueued after send; add singletonKey to send options
packages/api/src/server/webhooks/webhook-enqueuer.test.ts — RED test: stamp called on success, NOT on send-failure
```

#### Deep file dependency analysis
`enqueueWebhookDelivery` (Baseline): after the `queue.send` try-block succeeds, call `deps.repo.stampEnqueued(deliveryId, new Date())`. On send failure, do NOT stamp (so the reconciler picks it up). Add `singletonKey: deliveryId` to the send options object. `deps.repo` type extends with `stampEnqueued`.

#### Deep Dives
- Invariant: best-effort semantics preserved (a stamp failure is logged, not thrown).
- Edge case: send succeeds but stamp fails → row stays unstamped → reconciler re-enqueues → singletonKey dedups → at-least-once safe.

#### Tasks
1. Add `singletonKey: deliveryId` to the `queue.send` options.
2. After successful send, `await stampEnqueued(deliveryId, now)` (logged best-effort on failure).
3. Inject a clock (`now: () => Date`) for deterministic tests.

#### TDD
```
RED:     enqueuer_stamps_enqueued_on_success() — asserts stampEnqueued called with deliveryId after send
RED:     enqueuer_does_not_stamp_on_send_failure() — send throws → stampEnqueued NOT called (row stays orphan)
RED:     enqueuer_sends_with_singletonkey() — asserts send options include singletonKey=deliveryId
GREEN:   implement
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t webhook-enqueuer
```

#### Concurrency tests
(none — single-threaded) the enqueuer change is sequential per delivery; the cross-actor race (enqueuer vs reconciler) is covered by singletonKey dedup, tested in T0.1 and the P6 integration test, not here.

#### Acceptance Criteria
- [ ] `enqueuer_stamps_enqueued_on_success` + `enqueuer_does_not_stamp_on_send_failure` + `enqueuer_sends_with_singletonkey` green — `pnpm --filter @usetheo/rag-api test -t webhook-enqueuer` exits 0.
- [ ] Best-effort semantics preserved (no new throw) — `pnpm --filter @usetheo/rag-api test -t webhook-enqueuer` exits 0 (existing tests still pass).

#### DoD
- [ ] Stamp + singletonKey implemented; enqueuer tests green; typecheck clean.

---

## Phase 4: Reconciler

**Objective:** The orphan-recovery loop.

### T4.1 — `webhook-reconciler.ts` claim + re-enqueue loop

#### Objective
Implement `runReconcileOnce(deps)` that claims a batch of orphaned deliveries, re-enqueues each with `singletonKey`, and stamps `enqueued_at`; plus `startReconciler(deps, intervalMs)` returning a stop handle.

#### Why this step (action + reasoning)
1. **What this step does** — the core recovery primitive: claim → re-enqueue → stamp, idempotent and concurrency-safe.
2. **Why it is necessary now** — this is the H1 fix; it depends on P2 (claim/stamp) + P3 (singletonKey) + P0 (dedup verified).

#### Evidence
Blueprint Recommended design; D2/D3; `queue/queue.ts:28` JOB_NAMES.WEBHOOK_DELIVERY.

#### Files to edit
```
packages/api/src/server/webhooks/webhook-reconciler.ts — NEW: runReconcileOnce + startReconciler
packages/api/src/server/webhooks/webhook-reconciler.test.ts — NEW: claim+re-enqueue + idempotency unit tests
```

#### Deep file dependency analysis
`runReconcileOnce({ repo, queue, now, batchLimit, orphanAgeMs, logger })`: calls `repo.claimOrphanedDeliveries({ limit, olderThan })`, for each row `queue.send(WEBHOOK_DELIVERY, {delivery_id, endpoint_id, payload}, {singletonKey: delivery_id, ...})` then `repo.stampEnqueued(id, now())`. Best-effort per row (one failure logged, loop continues). `startReconciler` wraps it in `setInterval`. Consumers: server.ts (P5).

#### Deep Dives
- Invariant: re-enqueue is idempotent (singletonKey) — running the loop twice on the same orphan produces ≤1 active job.
- Edge case: empty claim → no-op. queue.send returns null (deduped) → still stamp enqueued_at (job already exists). stamp failure → logged; next cycle re-claims (singletonKey still dedups).
- Reentrancy: guard against overlapping ticks (a `running` flag) so a slow reconcile doesn't stack.

#### Pseudo-code / Signatures
```pseudocode
async runReconcileOnce(deps): Promise<{ claimed: number; reEnqueued: number }>
  rows = await repo.claimOrphanedDeliveries({ limit: batchLimit, olderThan: now()-orphanAgeMs })
  for row in rows:
    try:
      await queue.send(WEBHOOK_DELIVERY, {delivery_id: row.id, endpoint_id, payload}, { singletonKey: row.id, ...opts })
      await repo.stampEnqueued(row.id, now())
    except e: log.warn(e); continue
  return { claimed: rows.length, reEnqueued }
```

#### Tasks
1. Implement `runReconcileOnce` (claim → send singletonKey → stamp; best-effort per row).
2. Implement `startReconciler` (setInterval + `running` reentrancy guard; returns `stop()`).
3. Inject clock + queue + repo (DIP).

#### TDD
```
RED:     reconcile_reenqueues_orphan() — one orphan claimed → queue.send called with singletonKey → stampEnqueued called
RED:     reconcile_is_idempotent_two_runs() — run twice on same orphan (fake queue dedups by singletonKey) → ≤1 effective job
RED:     reconcile_noop_when_no_orphans() — empty claim → 0 sends
RED:     reconcile_continues_after_send_failure() — send throws on row k → rows before+after still attempted, row k NOT stamped (stays orphan), reEnqueued counts successes only (EC-1)
RED:     reconcile_skips_reentrant_tick() — a tick starting while one runs is skipped
GREEN:   implement
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t webhook-reconciler
```

#### Concurrency tests
`reconcile_is_idempotent_two_runs` + `reconcile_skips_reentrant_tick` are race-aware: the first asserts that two reconcile passes over the same orphan (with a singletonKey-deduping fake queue) yield at most one effective job (the at-least-once/idempotency invariant, D2); the second is a concurrent test that asserts the reentrancy guard prevents overlapping ticks from double-claiming. The real cross-process double-claim is covered by the PG SKIP-LOCKED concurrency test in T2.1.

#### Acceptance Criteria
- [ ] `reconcile_reenqueues_orphan` + `reconcile_is_idempotent_two_runs` + `reconcile_noop_when_no_orphans` + `reconcile_skips_reentrant_tick` green — `pnpm --filter @usetheo/rag-api test -t webhook-reconciler` exits 0.
- [ ] `runReconcileOnce` returns `{claimed, reEnqueued}` counts (observability) — asserted in tests.
- [ ] Pass: size — `webhook-reconciler.ts` ≤ 500 lines.

#### DoD
- [ ] Reconciler implemented + unit tests green; typecheck + lint clean.

---

## Phase 5: Wiring

**Objective:** Boot the reconciler + clear it on drain.

### T5.1 — Wire reconciler into `server.ts` boot + graceful drain

#### Objective
Start the reconciler after the queue is up; clear its interval in the drain sequence before `queue.stop`.

#### Why this step (action + reasoning)
1. **What this step does** — wires `startReconciler` into the composition root and registers `stop()` in graceful drain.
2. **Why it is necessary now** — the reconciler is inert until booted; the wiring triad's caller pillar (D4). Clearing on drain prevents enqueue-after-stop (graceful-drain ordering).

#### Evidence
`server.ts:90` queue resolve; `:33` setupGracefulDrain; D4.

#### Files to edit
```
packages/api/src/server.ts — start reconciler post queue.start(); add stop() to drain order
packages/api/src/server.test.ts — assert reconciler started when queue present, not started when absent
```

#### Deep file dependency analysis
`server.ts` boot (Baseline): after `queue.start()`, call `startReconciler({repo, queue, ...})` guarded by `queue !== undefined`; push the returned `stop` into the drain handlers BEFORE `queue.stop`. Downstream: graceful drain runs `reconciler.stop()` → `server.close` → `queue.stop` → `pool.end`.

#### Deep Dives
- Invariant: drain ORDER preserved; reconciler stop added BEFORE queue.stop.
- Edge case: no queue (queue undefined) → reconciler not started (no orphan recovery without a queue, consistent with emit being 503 without a queue).

#### Tasks
1. After `await queue.start()`, `const reconciler = startReconciler({...})` when queue present.
2. Register `reconciler.stop` first in the drain sequence.

#### TDD
```
RED:     server_starts_reconciler_when_queue_present() — boot with queue → reconciler interval active
RED:     server_skips_reconciler_without_queue() — boot without queue → no reconciler
GREEN:   wire it
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t server
```

#### Concurrency tests
(none — single-threaded) boot wiring is sequential; the reconciler's own concurrency is tested in T4.1; the drain-ordering race (enqueue-after-stop) is prevented by clearing the interval before queue.stop, asserted by the drain-order test.

#### Acceptance Criteria
- [ ] `server_starts_reconciler_when_queue_present` + `server_skips_reconciler_without_queue` green — `pnpm --filter @usetheo/rag-api test -t server` exits 0.
- [ ] Drain order includes `reconciler.stop` before `queue.stop` — asserted in the drain test.

#### DoD
- [ ] Reconciler wired + drain updated; server tests green.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | H1 — crash window strands pending deliveries | T4.1, T5.1, T6.1 | reconciler claims + re-enqueues orphaned rows; crash-window integration test proves recovery |
| 2 | pg-boss v10 singletonKey dedup verified | T0.1 | behavioral send-twice test |
| 3 | enqueued_at column + orphan partial index | T1.1 | additive migration 0005 |
| 4 | claimOrphanedDeliveries (SKIP LOCKED) + stampEnqueued | T2.1 | port + both adapters; PG SKIP-LOCKED concurrency test |
| 5 | enqueuer stamps + singletonKey (idempotent happy path) | T3.1 | stamp on success, singletonKey on send |
| 6 | reconciler loop (claim → re-enqueue → stamp), idempotent | T4.1 | runReconcileOnce + startReconciler + reentrancy guard |
| 7 | reconciler wired into boot + drain | T5.1 | server.ts boot + drain ordering |
| 8 | idempotency under concurrency (no double-enqueue) | T2.1, T4.1, T6.1 | SKIP LOCKED + singletonKey + idempotency tests |
| 9 | at-least-once contract preserved | T6.1 | crash-window test asserts eventual single delivery (consumer dedups on event_id) |

**Coverage: 9/9 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag-api test` green; new integration tests green with `THEORAG_PG_URI`.
- [ ] Zero type errors — `pnpm -r typecheck`.
- [ ] Zero lint errors — `pnpm --filter @usetheo/rag-api lint`.
- [ ] File-size budget respected (per `rules/architecture.md`) — `webhook-reconciler.ts` ≤ 500 lines.
- [ ] CHANGELOG.md updated under `[Unreleased] § Added` (the reconciler is a new capability) + `§ Fixed` (H1 crash-window).
- [ ] Backward compatibility preserved — additive column + new methods; existing webhook delivery behavior unchanged on the happy path.
- [ ] Plan-specific criteria:
  - [ ] Crash-window integration test (`recordDelivery` ok, `queue.send` throws → reconciler recovers → delivered) green.
  - [ ] `claimOrphanedDeliveries` uses `FOR UPDATE SKIP LOCKED`; concurrency test asserts disjoint claims.
  - [ ] Re-enqueue uses `singletonKey = delivery_id`; idempotency test asserts ≤1 effective job.
- [ ] **Runtime-metric proof** — `runReconcileOnce` returns `{claimed, reEnqueued}` counts; the crash-window integration test observes `reEnqueued >= 1` (non-zero) for the orphan.
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND merge, move plan to `knowledge-base/plans/completed/`.

## Failure scenarios

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| pg-boss queue (`queue.send`) | send throws / process dies AFTER recordDelivery, BEFORE send | integration test: spy queue whose `send` throws on first call for the delivery; row left pending+enqueued_at NULL | reconciler claims the orphan next tick, re-enqueues, stamps enqueued_at; delivery worker marks delivered → `reEnqueued >= 1` |
| Postgres (`claimOrphanedDeliveries`) | connection error mid-claim | unit: repo claim rejects | reconcile tick logs + returns; next tick retries; no crash, no row lost |
| pg-boss queue (double-send race) | original send + reconciler send near-simultaneous, same delivery_id | T0.1 + idempotency test with singletonKey | exactly one active job (singletonKey dedups); at-least-once preserved |
| Webhook endpoint (HTTP, downstream) | 5xx / timeout on delivery | existing delivery-worker tests (unchanged) | worker marks failed_at on non-retriable; row exits orphan predicate (not re-enqueued forever) |
| Two reconciler instances | both scan the same batch | T2.1 PG SKIP-LOCKED concurrency test | disjoint batches; no row claimed twice |

## Final Phase: Integration Validation (MANDATORY)

> Runs after P0–P5. The plan is not done until the chain passes.

**Objective:** Prove the crash window is closed end-to-end against real Postgres + real pg-boss.

### T6.1 — Crash-window + reconciler integration test

#### Objective
Integration test: `recordDelivery` succeeds, `queue.send` throws (simulated crash), assert the row is pending+unstamped; run `runReconcileOnce`; assert the job is enqueued (`reEnqueued >= 1`) and the delivery worker marks it delivered.

#### Files to edit
```
packages/api/tests/integration/webhooks-outbox.integration.test.ts — crash-window + reconcile recovery test
```

#### Tasks
1. Seed an active endpoint + emit; force `queue.send` to throw → orphan row.
2. Run `runReconcileOnce` against the real queue; assert `reEnqueued >= 1` + `enqueued_at` stamped.
3. Run the delivery worker once; assert `delivered_at` set.

#### TDD
```
RED:     crash_window_orphan_is_recovered_by_reconciler() — orphan → reconcile → enqueued → delivered
GREEN:   passes once P1-P5 land
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t outbox
```

#### Concurrency tests
The crash-window test exercises the cross-actor recovery path (failed original send + reconciler re-enqueue) and asserts at-least-once single delivery — a happens-before observation across the orphan → reconcile → deliver sequence against the real queue.

#### Acceptance Criteria
- [ ] `crash_window_orphan_is_recovered_by_reconciler` green — `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t outbox` exits 0.
- [ ] `reEnqueued >= 1` observed (runtime-metric proof).

### Execution

```
pnpm -r typecheck
pnpm --filter @usetheo/rag-api lint
pnpm --filter @usetheo/rag-api test
THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration -t "outbox|skip-locked|singletonkey"
```

### Acceptance Criteria

- [ ] All test suites green — `pnpm --filter @usetheo/rag-api test` exits 0 and the new outbox/skip-locked/singletonkey integration tests exit 0.
- [ ] Coverage ≥ 90% on the reconciler + store changes (critical paths: 100%).
- [ ] Zero type errors and zero lint errors — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint` exit 0.
- [ ] Runtime-metric proof — `reEnqueued` counter observed non-zero in the crash-window integration test.
- [ ] Failure scenarios green — every row of `## Failure scenarios` exercised.

### If Validation Fails

1. Identify plan-caused vs pre-existing failures (the pre-existing PG-backed integration suite is broken on develop independent of r6 — compare against base).
2. Fix all r6-caused failures.
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blockers.
