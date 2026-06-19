---
slug: r6-api-webhook-outbox
cycle: discover
created_at: 2026-06-19
question: "How do mature queue/outbox systems guarantee a durable webhook_deliveries row is never stranded between INSERT and enqueue, and what is the minimal correct fix for theo-rag?"
references:
  - pg-boss (.claude/knowledge-base/references/pg-boss) — v12.18.2 in references; codebase pins ^10.4.2
  - inngest-js (.claude/knowledge-base/references/inngest-js)
  - bullmq (.claude/knowledge-base/references/bullmq)
---

# Blueprint — r6-api-webhook-outbox (Transactional Outbox / Reconciler for stranded webhook deliveries)

## Problem grounding (from this codebase)

`enqueueWebhookDelivery` (`packages/api/src/server/webhooks/webhook-enqueuer.ts:53-80`) performs TWO non-atomic side effects per active endpoint:

1. `repo.recordDelivery(...)` INSERTs a `webhook_deliveries` row (`webhook-enqueuer.ts:54`, INSERT at `webhook-endpoints-store-pg.ts:207-216`).
2. `queue.send(JOB_NAMES.WEBHOOK_DELIVERY, { delivery_id, ... })` enqueues a pg-boss job (`webhook-enqueuer.ts:70-74`).

A crash / queue outage **between** step 1 and step 2 strands the row forever:
- `delivered_at IS NULL AND failed_at IS NULL` ("pending" per the problem statement) → the row LOOKS like work-in-flight,
- but **no pg-boss job exists**, so the delivery worker (`webhook-delivery-worker.ts`) never runs, and
- there is **no reconciler** scanning for orphans.

The `webhook_deliveries` table (`schema.ts:330-342`) is **already a durable outbox row** written in the same logical operation as the intent to deliver. The worker is **idempotent on `delivery_id`** (`webhook-delivery-worker.ts:107` reads `delivery_id` from job data; `markDelivered`/`markFailed` are keyed on it and no-op when the row is absent, `webhook-endpoints-store-pg.ts:244-279`). This is the key fact: re-enqueuing an orphaned row is safe because the worker keys all mutations on `delivery_id`.

Current `recordDelivery` does NOT set any "was a job ever enqueued?" marker — the only signals are `delivered_at`, `failed_at`, `next_retry_at`, `attempt_count(default 0)`, `created_at` (`schema.ts:337-341`). So an orphan is **indistinguishable** from a brand-new row that the enqueuer is *about* to send a job for — except by `created_at` age, which is racy.

---

## Coverage Corner 1 — Integration Tests

How the references prove delivery guarantees / crash windows, and what theo-rag must mirror:

- **pg-boss — transactional send (the crash-window test):** `test/sendTest.ts:96-129` — `'should not create job if transaction fails'`. The test opens `BEGIN`, INSERTs into an app table, calls `boss.send({ name, options:{ db: <wrapper> } })` so the job INSERT enlists in the **same** transaction, then `throwError()` → `ROLLBACK`. Afterwards `boss.fetch(...)` returns falsy (`sendTest.ts:127-129`). This is the canonical "outbox row and job are atomic" test: either both commit or neither does. theo-rag's crash-window test mirrors this — but inverted (we want BOTH the delivery row and the job, atomically).
- **pg-boss — singletonKey dedup test:** `test/sendTest.ts:130-170` (`'should create job with all properties'`) sends with `singletonKey: '123'` (`sendTest.ts:148`) and asserts the stored job carries it (`sendTest.ts:168`). The dedup behavior itself is enforced by a unique index (see Corner 4) and exercised across `test/sendTest.ts`, `test/throttleTest.ts`, `test/keyStrictFifoTest.ts`.
- **bullmq — duplicate-job event:** the `duplicated` queue event (`src/classes/queue-events.ts:130-136`) is documented as "triggered when a job is not created because a job with the same identifier already exists" — bullmq's test surface asserts this no-create-on-duplicate behavior. theo-rag's reconciler test asserts the analogous property: a re-enqueue of an already-in-flight `delivery_id` does NOT create a second job.
- **theo-rag existing tests to extend:** `webhook-enqueuer.test.ts`, `webhook-delivery-worker.test.ts`, and `webhook-endpoints-store-pg.test.ts` already exist. The new reconciler needs (a) a unit test of the orphan-selection query and (b) a crash-window integration test (described in § Recommended design).

---

## Coverage Corner 2 — Dependencies

**No new runtime dependency is required.** pg-boss (already `^10.4.2`, `packages/api/package.json:30`) provides every primitive needed.

- **`singletonKey` send option** — passed through `SendOptions` into `createJob` (`pg-boss/src/manager.ts:553,575`) and stored as `singleton_key` (`pg-boss/src/plans.ts:1071,1090`). A `delivery_id` can be used directly as the singletonKey.
- **`db` send option (tx enlist)** — `createJob` reads `db: wrapper` from options and runs the INSERT through the caller's connection (`pg-boss/src/manager.ts:556,597`: `const db = wrapper || this.db`). This is what enables a co-transaction outbox WITHOUT a new dep. Verified by `test/sendTest.ts:108-119` passing a `db.executeSql` wrapper bound to the open transaction's client.
- **`deadLetter`** — already wired (`queue.ts:90-98`, `WEBHOOK_DELIVERY_SEND_OPTIONS.deadLetter = WEBHOOK_DELIVERY_DLQ_QUEUE_NAME`); FK enforced at `pg-boss/src/plans.ts:502-503`.
- **Drizzle `db.transaction(...)`** — already used in this repo (`webhook-endpoints-store-pg.ts:249-265` wraps markDelivered in a tx), so the co-transaction path needs no new tooling.

> ⚠️ **Version skew to verify during /implement:** all `pg-boss/src/*` citations above are from the **v12.18.2** reference checkout. The codebase pins **v10.4.2** (`packages/api/package.json:30`, confirmed `node_modules` not present but manifest authoritative). `singletonKey`/`singletonSeconds` and the `db` tx-enlist option both exist in v10 (the unique-index + ON-CONFLICT mechanism predates v11), but the **exact `SendOptions` field names and the `db` wrapper shape MUST be re-checked against the installed v10 typings** before relying on them. This is captured as Unresolved Question Q1.

---

## Coverage Corner 3 — Tools

- **Postgres `SELECT ... FOR UPDATE SKIP LOCKED`** — the industry-standard relay/poller drain primitive. pg-boss itself uses it in its fetch CTE (`pg-boss/src/plans.ts:936`: `FOR UPDATE OF j SKIP LOCKED`). A theo-rag reconciler that drains orphan rows uses the same primitive to avoid two reconciler instances grabbing the same row.
- **Postgres partial UNIQUE INDEX** — pg-boss enforces singleton dedup with `CREATE UNIQUE INDEX job_i1 ON job (name, COALESCE(singleton_key, '')) WHERE state = 'created' AND policy = 'short'` (`pg-boss/src/plans.ts:507`) plus `ON CONFLICT DO NOTHING` on insert (`pg-boss/src/plans.ts:1137`). theo-rag does NOT need to build this itself — it gets it for free by using `singletonKey`.
- **pg-boss queue + worker** (`queue.ts`, `webhook-delivery-worker.ts`) — already operational; the reconciler re-enqueues onto the SAME `JOB_NAMES.WEBHOOK_DELIVERY` queue with the SAME `WEBHOOK_DELIVERY_SEND_OPTIONS`.
- **A periodic scheduler** — pg-boss has `boss.schedule(...)` (cron) and `boss.work(...)` for a self-scheduling reconciler job; alternatively the repo's `/loop` convention or a `setInterval` in `worker.ts`. The reconciler is a low-frequency scan (e.g., every 60s), not a hot path.

---

## Coverage Corner 4 — Techniques

1. **Transactional Outbox (canonical shape).** Write the outbox row **and** the business mutation (or the queue insert) in ONE database transaction; a separate relay/poller drains pending outbox rows. pg-boss makes the queue insert itself transactional via the `db` option (`pg-boss/src/manager.ts:556`, proven by `test/sendTest.ts:96-129`). The two valid shapes:
   - **Full co-transaction outbox:** `recordDelivery` INSERT + `boss.send({db: tx})` INSERT in ONE tx → atomic; the row and its job are born together; **no orphan window can exist.**
   - **Reconciler-only:** keep the two ops non-atomic, but add a periodic scan that finds orphaned pending rows and re-enqueues them idempotently. Cheaper to bolt on; eventual (not immediate) consistency.

2. **Reconciler / orphan re-enqueue.** Periodic `SELECT ... FOR UPDATE SKIP LOCKED` over rows where `delivered_at IS NULL AND failed_at IS NULL AND <no-job-marker> AND created_at < now() - grace`, then re-`boss.send` each with a dedup key. SKIP LOCKED (pattern from `pg-boss/src/plans.ts:936`) prevents two reconcilers double-picking.

3. **singletonKey dedup (idempotent enqueue).** Use `delivery_id` as `singletonKey`. pg-boss's partial unique index `job_i1` (`pg-boss/src/plans.ts:507`) + `ON CONFLICT DO NOTHING` (`pg-boss/src/plans.ts:1137`) means a second `send` with the same `(name, singletonKey)` while a `created`-state job exists returns `null` (no row created — `createJob` returns null when `try1.length !== 1`, `pg-boss/src/manager.ts:600-637`). This makes the **original send and the reconciler's re-send mutually exclusive** at the SQL layer — no `enqueued_at` column strictly required for dedup.

4. **At-least-once + consumer-side idempotency.** All three references model webhook/event delivery as at-least-once with consumer dedup:
   - inngest event-level idempotency: `MinimalEventPayload.id` — "Set this when sending events to ensure that the event is only processed once; if an event with the same ID is sent again, it will not invoke functions" (`inngest-js/packages/inngest/src/types.ts:642-648`).
   - inngest function-level idempotency key from event data (`inngest-js/packages/inngest/src/components/InngestFunction.ts:482-484`; schema `types.ts:1580`).
   - inngest step memoization (replay-safe steps) via hashed step IDs (`inngest-js/packages/inngest/src/components/execution/engine.ts:1157-1160`, `hashId`).
   - bullmq custom `jobId` dedup: when a custom jobId is supplied and the key already exists, the add is short-circuited to `handleDuplicatedJob` instead of creating a second job (`bullmq/src/commands/addStandardJob-9.lua:88-94`, `bullmq/src/commands/includes/handleDuplicatedJob.lua:8-31`), plus the newer `deduplicationId` option (`bullmq/src/classes/job.ts:165,257-258`).

5. **DLQ on exhaustion.** Already present in theo-rag (`queue.ts:90-98`); the references confirm DLQ is orthogonal to the outbox/reconciler concern (it handles *delivery* failure, not *enqueue* failure).

---

## ADRs

### ADR D1 — Reconciler-only vs full co-transaction outbox

**Decision: Reconciler-only (recommended).**

**Context.** `webhook_deliveries` is already the durable outbox row (`schema.ts:330`). The worker is already idempotent on `delivery_id` (`webhook-delivery-worker.ts:107`, `markDelivered`/`markFailed` no-op on absent row). pg-boss can do a true co-transaction send via the `db` option (`pg-boss/src/manager.ts:556`; `test/sendTest.ts:96-129`).

**Options.**
- **(A) Full co-transaction outbox.** Wrap `recordDelivery` INSERT + `boss.send({db: tx})` in one Drizzle tx per endpoint. Pro: zero orphan window — strongest guarantee. Con: requires threading a transaction/connection from the enqueuer down through the pg-boss `db` wrapper; the enqueuer is a **best-effort fan-out** loop (`webhook-enqueuer.ts:11-14,48-81`) whose contract today is "one endpoint's failure does not halt the others" — a shared tx across N endpoints couples them (one failure rolls back all); a tx-per-endpoint is N transactions and still leaves the v10 `db`-option shape to verify. Also the `WebhookDeliveryWriter` caller path (`webhook-delivery-writer.ts:54-81`) runs inside the ingest worker stage where a tx handle may not be readily available.
- **(B) Reconciler-only.** Leave the enqueuer non-atomic; add a periodic reconciler that re-enqueues orphans idempotently with `singletonKey = delivery_id`. Pro: minimal blast radius — the enqueuer is unchanged except for one marker write; the reconciler is a new, isolated module with its own tests; it ALSO recovers from the *other* orphan source (queue accepted the job but pg-boss later lost it / job expired). Con: eventual (bounded by scan interval, e.g. ≤ 60s) rather than immediate consistency.

**Rationale for (B).** The orphan window is rare (crash precisely between two awaits) and the cost of the bug is bounded (a delivery is delayed by one scan interval, never lost). A reconciler is strictly more robust than a co-tx outbox because it also catches post-enqueue job loss, expiry, and the historical orphans already in the table. KISS + YAGNI: the co-tx outbox couples the best-effort fan-out into one transaction and forces resolution of the v10 `db`-option uncertainty (Q1) for a window the reconciler already closes. The reconciler is additive and does not touch the hot path's failure semantics. (Unbreakable Rules 10 KISS, 11 YAGNI.)

**Consequence.** Delivery is at-least-once with worst-case latency = scan interval for the rare orphan. Acceptable under the webhook at-least-once contract (ADR D... → see § At-least-once below).

### ADR D2 — Dedup mechanism: pg-boss singletonKey on delivery_id vs enqueued_at column + reconciler

**Decision: pg-boss `singletonKey = delivery_id` as the PRIMARY race guard; add a nullable `enqueued_at` column ONLY as an observability/scan-filter aid, not as the correctness mechanism.**

**Context.** The reconciler and the original enqueuer can both try to send a job for the same `delivery_id`. Double-send must not produce double-delivery beyond the at-least-once floor.

**Options.**
- **(A) singletonKey only.** Both `boss.send` calls pass `singletonKey: delivery_id`. pg-boss's `job_i1` unique partial index (`pg-boss/src/plans.ts:507`) + `ON CONFLICT DO NOTHING` (`pg-boss/src/plans.ts:1137`) guarantees at most one `created`-state job per `delivery_id` at the SQL layer; the loser's `send` returns `null` (`pg-boss/src/manager.ts:600-637`). No new schema. Caveat: once the job leaves `created` state (active/completed/failed), the singleton window closes — a reconciler scanning for `created_at`-old rows could re-send if it cannot tell the job already ran. That's where (B) helps as a *filter*, not as the lock.
- **(B) enqueued_at column + reconciler.** Add `enqueued_at timestamptz NULL` to `webhook_deliveries`. Enqueuer sets it after a successful `send`; reconciler scans `delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL AND created_at < now()-grace`. Pro: makes "never enqueued" an explicit, indexable predicate (cheap scan, no full-table). Con: `enqueued_at` write is itself a second non-atomic op (same class of bug it tries to fix) UNLESS folded into the delivery tx; on its own it is a heuristic filter, not a guarantee.

**Rationale for the hybrid.** singletonKey gives the **hard correctness guarantee** against the original-vs-reconciler race for free (Corner 4 #3). `enqueued_at` gives the reconciler a **precise, cheap scan predicate** so it does not repeatedly re-send rows whose jobs already completed (avoiding wasted singletonKey-collisions and reconciler churn). Treat `enqueued_at` as best-effort metadata: if it is missing (the orphan case — crash before it was set), the reconciler re-sends, and singletonKey makes that re-send safe. Correctness never depends on `enqueued_at`; performance and noise-reduction do. (DRY: the dedup *knowledge* lives in one place — pg-boss's unique index — not duplicated into app logic.)

**Consequence.** One additive nullable column + a partial index on the scan predicate. No behavioral coupling. The singletonKey is the single source of truth for "is a job already queued for this delivery_id".

---

## Recommended design for r6 (concrete minimal fix)

### Schema change (one additive column + one partial index)

`packages/core/src/infrastructure/db/schema.ts` (after line 341):
```ts
enqueued_at: timestamp('enqueued_at', { withTimezone: true }),   // NULL until first successful boss.send
```
Migration adds a **partial index** for the reconciler scan:
```sql
CREATE INDEX webhook_deliveries_orphan_idx
  ON webhook_deliveries (created_at)
  WHERE delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL;
```

### Enqueuer change (minimal)

In `webhook-enqueuer.ts`, after a successful `queue.send` (line 74), pass `singletonKey: deliveryId` in the send options and set `enqueued_at` via a new `repo.markEnqueued(deliveryId, at)` (best-effort, same try/catch posture as today — a failure here is harmless because the reconciler covers it). `send` options become `{ ...WEBHOOK_DELIVERY_SEND_OPTIONS, singletonKey: deliveryId }`.

### New module: `webhook-reconciler.ts`

A pure function `findOrphanedDeliveries(deps)` + `reconcileOrphans(deps)`:
- `SELECT id, endpoint_id, payload FROM webhook_deliveries WHERE delivered_at IS NULL AND failed_at IS NULL AND enqueued_at IS NULL AND created_at < now() - interval '<grace>' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT <batch>` (SKIP LOCKED pattern from `pg-boss/src/plans.ts:936`).
- For each, `boss.send(JOB_NAMES.WEBHOOK_DELIVERY, {delivery_id, endpoint_id, payload}, { ...WEBHOOK_DELIVERY_SEND_OPTIONS, singletonKey: delivery_id })` — singletonKey makes the re-enqueue a no-op if the original `send` actually did land a job (`pg-boss/src/plans.ts:507,1137`).
- On a non-null send result, `markEnqueued(delivery_id, now)`.
- A runtime metric (wiring triad): counter `webhook_reconciler_reenqueued_total`.
- Scheduled every ~60s from `worker.ts` (the existing worker process owns the queue).
- DIP: inject `{ queue: Pick<PgBoss,'send'>, pool, clock, logger }` exactly like the enqueuer (`webhook-enqueuer.ts:26-35`).

### Race avoidance summary
- **Original-send vs reconciler-send race** → resolved by `singletonKey = delivery_id` (SQL unique index, not app logic).
- **Two reconciler instances** → resolved by `FOR UPDATE SKIP LOCKED` on the scan.
- **Job already completed but row marker stale** → `enqueued_at`/scan predicate filters it out; even if it slips through, the worker is idempotent on `delivery_id` (`webhook-delivery-worker.ts:162-169` markDelivered no-ops; `markFailed` no-ops on absent/terminal row).

### At-least-once contract confirmation
Webhooks are at-least-once by contract; consumers dedup on `event_id` (the payload carries `event_id`, generated at `webhook-enqueuer.ts:43`, schema `WebhookPayloadSchema`). The reconciler's re-enqueue can at worst cause ONE extra delivery of the SAME `event_id` (singletonKey makes even that rare). This is **within** the at-least-once contract — consumers already must dedup on `event_id`. The references confirm this is the standard model: inngest (`types.ts:642-648` — same id → not re-invoked) and bullmq (`queue-events.ts:130-136` — duplicate id → no new job) both put dedup responsibility on a stable id, exactly as theo-rag puts it on `event_id`. **The reconciler is safe.**

### Crash-window TDD test shape (RED first)

```
test: "reconciler re-enqueues a delivery row stranded between INSERT and send"
  GIVEN a webhook_deliveries row with delivered_at=NULL, failed_at=NULL,
        enqueued_at=NULL, created_at = now() - 2*grace  (simulates crash AFTER
        recordDelivery but BEFORE queue.send — no pg-boss job exists)
   AND  a fake queue spy recording boss.send calls
  WHEN  reconcileOrphans({queue, pool, clock, grace}) runs
  THEN  queue.send was called once with JOB_NAMES.WEBHOOK_DELIVERY,
        data.delivery_id === the orphan row id,
        options.singletonKey === the orphan row id
   AND  the row's enqueued_at is now set (markEnqueued called)
```

```
test: "reconciler does NOT re-enqueue a row already enqueued (singletonKey + enqueued_at)"
  GIVEN a row with enqueued_at set (or created_at within grace)
  WHEN  reconcileOrphans runs
  THEN  queue.send was NOT called for that row.   # scan predicate excludes it
```

```
test (integration): "concurrent reconcilers do not double-send the same orphan"
  GIVEN one orphan row, two reconcileOrphans() invocations racing on the same pool
  WHEN  both run
  THEN  exactly one boss.send lands a job (singletonKey unique index proves it);
        the other's send returns null.   # mirrors pg-boss sendTest.ts dedup
```

(The first test mirrors, inverted, pg-boss `test/sendTest.ts:96-129`: instead of asserting "rollback → no job", it asserts "orphaned committed row → reconciler produces the missing job".)

---

## Unresolved Questions

- **Q1 (verify before /implement):** Confirm the installed **pg-boss v10.4.2** `SendOptions` exposes `singletonKey` and that the dedup unique-index semantics (collision → `send` returns `null`, no second `created` job) match the v12 reference cited here (`pg-boss/src/plans.ts:507,1137`; `pg-boss/src/manager.ts:600-637`). If v10 differs, fall back to a Drizzle-side advisory-lock or an `enqueued_at`-driven `SELECT ... FOR UPDATE SKIP LOCKED` claim (the column already added per D2). All cited pg-boss files are from the v12.18.2 reference checkout — re-grep the v10 dist during planning.
- **Q2:** Reconciler grace period and scan interval values (proposed 60s grace, 60s interval) — tune against expected enqueue latency so the reconciler never races a still-in-progress original send within the same enqueuer invocation.
- **Q3:** Whether to ALSO set `enqueued_at` inside the worker's terminal transitions for completeness, or leave it enqueuer-only (D2 treats it as best-effort metadata, so enqueuer-only is sufficient for correctness).

## Drawbacks & Risks

- Reconciler-only accepts a bounded (≤ scan interval) delay for the rare orphan rather than immediate atomicity. Mitigation: short scan interval; the co-tx option (D1-A) remains available if zero-window is later required.
- `enqueued_at` is a second non-atomic write; treated as best-effort (D2) so it never gates correctness, but it could under-report orphans if it fails silently — the `created_at < now()-grace` predicate is the backstop.
- pg-boss v10 vs v12 API skew (Q1) is the single biggest implementation risk; the design degrades gracefully to a pure-SQL SKIP LOCKED claim if singletonKey is unavailable in v10.

## References (all resolve under .claude/knowledge-base/references/)

- pg-boss: `src/manager.ts:553-637` (createJob, singletonKey, db wrapper), `src/plans.ts:507` (job_i1 unique index), `src/plans.ts:936` (FOR UPDATE SKIP LOCKED), `src/plans.ts:1063-1137` (insertJobs ON CONFLICT DO NOTHING), `src/plans.ts:502-503` (DLQ FK), `test/sendTest.ts:96-170` (transactional send + singletonKey tests)
- inngest-js: `packages/inngest/src/types.ts:642-648` (event id idempotency), `types.ts:1580` (function idempotency schema), `packages/inngest/src/components/InngestFunction.ts:482-484` (idempotency key from event data), `packages/inngest/src/components/execution/engine.ts:1157-1160` (step memoization via hashId)
- bullmq: `src/classes/queue-events.ts:130-136` (duplicated event), `src/commands/addStandardJob-9.lua:88-94` (custom jobId dedup), `src/commands/includes/handleDuplicatedJob.lua:8-31` (no second job on duplicate id), `src/classes/job.ts:165,257-258` (deduplicationId option)
- theo-rag (fix target): `packages/api/src/server/webhooks/webhook-enqueuer.ts:53-80`, `webhook-delivery-worker.ts:107,162-169`, `webhook-delivery-writer.ts:54-81`, `packages/api/src/server/store/webhook-endpoints-store-pg.ts:207-279`, `packages/api/src/server/store/webhook-endpoints-store.ts:96-135`, `packages/api/src/server/queue/queue.ts:26-98`, `packages/core/src/infrastructure/db/schema.ts:330-342`
