# SEPA — Iteration 13 (resumed) / Task T4.1 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — T4.1 is substantial; pre-COMMIT full Agent call recommended)
**Verdict:** PROCEED with scope caveats

## Locked decisions before RED
1. **Files:**
   - `packages/api/src/worker.ts` (NEW)
   - `packages/api/src/worker.test.ts` (NEW)
2. **Pure factories exported** (DIP — production wires real deps; tests inject fakes):
   - `createIngestJobHandler({docsRepo, checkpointsRepo, executeStage, logger}): (job) => Promise<void>`
   - `setupWorker({pool, queue, handler, logger, drainTimeoutMs?, setupDrain?}): Promise<void>`
3. **Handler structure** (per plan deep-dive lines 553-571):
   - First fetch doc; abort if deleted/`deleting`/terminal; transition `pending → processing` if needed
   - For each stage in `['parsing','embedding','storing']`:
     - Re-fetch doc; abort if `deleting` (EC-3 mid-stage)
     - Call injected `executeStage(stage, doc)` returning `outputRef|null`
     - Write checkpoint via `checkpointsRepo.writeCheckpoint(doc.id, stage, outputRef)`
   - Final: `docsRepo.update(doc.id, {status: 'ready'})`
4. **retryLimit: 0** base policy (EC-15 cost protection). EC-15 parsing-retry-1 nuance DEFERRED — `pg-boss` retryLimit is whole-job not per-stage, so implementing requires a separate job name `ingest_document_parsing_retry`. Backlog: `r4-api-parsing-retry-once-only` slice.
5. **executeStage as injected dep** — production wires it to `pipeline.ingest` from `@usetheo/rag` at T4.3; T4.1 itself does NOT directly import pipeline (DIP).
6. **Drain ORDER** = `[() => queue.stop(), () => pool.end()]` — boss BEFORE pool per plan line 549 (non-negotiable).
7. **Test 5 interpretation:** since parsing-retry-1 is deferred, test 5 verifies retryLimit:0 is the global default for `ingest_document` job (the safe MVP policy per EC-15 base clause).

## 5 RED tests
1. `setupWorker boots queue.start() + queue.work(INGEST_DOCUMENT, {retryLimit:0}, handler)`
2. `setupWorker passes drainables to setupGracefulDrain in correct order [queue.stop, pool.end]`
3. `handler aborts when initial doc status is 'deleting' (EC-3) — no executeStage call, no checkpoint write`
4. `handler propagates executeStage throw → handler throws (pg-boss DLQ on retryLimit:0)`
5. `handler progresses through 3 stages writing 3 checkpoints + final status:ready transition (happy path proof)`

## Watchouts
- Avoid importing pg-boss types in the test file's fake — use `as unknown as PgBoss` cast
- Avoid importing actual pipeline.ingest from rag — executeStage is the DIP seam
- `import.meta.url` boot gate at file bottom prevents test imports from booting the worker
