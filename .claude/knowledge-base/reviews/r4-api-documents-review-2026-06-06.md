# Review: r4-api-documents

**Date:** 2026-06-06
**Verdict:** NEEDS_FIXES
**Reviewers (spawned agents):** 7 (review-r4-api-documents-architecture, review-r4-api-documents-cross-validation, review-r4-api-documents-domain-data-pipeline, review-r4-api-documents-domain-database, review-r4-api-documents-domain-security, review-r4-api-documents-tests, review-r4-api-documents-wiring)
**Total findings:** 75

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 2 |
| HIGH | 20 |
| MEDIUM | 25 |
| LOW | 24 |
| INFO | 4 |

## BLOCKER findings (2)

### F-dom-1: isPrivateIpv6 does NOT recognize the `::ffff:0:0/96` IPv4-mapped IPv6
range. Any private IPv4 address (loopback, RFC 1918, AWS metadata)
can be wrapped in IPv4-mapped IPv6 form and bypass the SSRF guard.
This is directly exploitable when the attacker controls `body.url`
on POST /v1/documents/url.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/lib/url-safety.ts` line 55-63
- **Plan reference:** EC-1 absorbed (T2.5 SSRF guard) — plan line 432 "OWASP A10"
- **Domain anchor:** OWASP A10:2021 SSRF; RFC 4291 § 2.5.5.2 (IPv4-mapped IPv6)
- **Evidence:**

  Empirical run of `assertPublicUrl(url, emptyResolver)`:
    http://[::ffff:7f00:1]/         → NOT REJECTED (wraps 127.0.0.1 loopback)
    http://[::ffff:127.0.0.1]/      → NOT REJECTED (same, dotted syntax)
    http://[::ffff:a9fe:a9fe]/      → NOT REJECTED (wraps 169.254.169.254 — AWS IMDS!)
  isIP() returns 6 for all three; `isPrivateIpv6` only matches
  `::1`, `fc*`, `fd*`, `ff*`, `fe[89ab]*` — `::ffff:` is uncovered.
  In cloud deployments (EKS/ECS/EC2) this enables direct exfiltration
  of IAM credentials via:
    POST /v1/documents/url {url:"http://[::ffff:a9fe:a9fe]/latest/meta-data/iam/security-credentials/<role>"}

- **Recommended action:** Add an early branch in `isPrivateIpv6` (BEFORE the prefix checks):
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    // mapped may be hex pairs (7f00:1) or dotted (127.0.0.1)
    // Reject the entire ::ffff:/96 prefix — IPv4-mapped IPv6
    // SHOULD NEVER appear on the public internet as a fetch target.
    return true;
  }
Add test cases verbatim:
  - http://[::ffff:7f00:1]/             → expect reject
  - http://[::ffff:127.0.0.1]/          → expect reject
  - http://[::ffff:a9fe:a9fe]/          → expect reject (AWS IMDS)
  - http://[::ffff:c0a8:101]/           → expect reject (192.168.1.1)
Optional: also reject `::ffff:0:0:*` / `64:ff9b::/96` (NAT64) and
`2002::/16` (6to4 — historically used in bypasses).


### F-wire-1: createTokenBucket + TokenBucket interface are public exports with ZERO
production callers. Implementation log marked pillar (a) as
"defer→T4.1" but T4.1 (worker.ts) does NOT import or invoke
createTokenBucket. The placeholder executeStage in the worker boot
block doesn't call any embedder, so there is no place where token
consumption could fire. This is a textbook `dead_public_export` per
code-quality-golden-rule § 2 (FAIL_HARD, identifier
`dead_code_unallowlisted_typescript`).


- **Found by:** review-r4-api-documents-wiring
- **File:** `packages/api/src/server/lib/token-bucket.ts` line 37
- **Plan reference:** T2.2 + ADR D5 (token-bucket backpressure) + Coverage row 5 (T2.2, T4.1 — worker consume before embedder)
- **Evidence:**

  grep -rl 'createTokenBucket' packages/api/src/ --exclude='*test*'
    → ONLY packages/api/src/server/lib/token-bucket.ts (self-reference)
  grep -rl 'createTokenBucket' packages/api/tests/ packages/api/dogfood/
    → (empty)
  packages/api/src/worker.ts L189-192 placeholder executeStage:
    const executeStage = (stage: IngestStage, doc: Document): Promise<string | null> => {
      logger.info({ stage, doc_id: doc.id }, `placeholder executeStage ${stage}`);
      return Promise.resolve(`placeholder://stage/${stage}/doc/${doc.id}`);
    };
  Plan v1.3 ADR D5 + Coverage Matrix row 5: "Token-bucket backpressure
  (D5) | T2.2, T4.1 | token-bucket lib + worker consume before embedder"
  — but the worker never consumes.

- **Recommended action:** Choose one of:
(1) WIRE pillar (a) in this slice — invoke createTokenBucket inside
    the placeholder executeStage with a zero-cost no-op consume (e.g.,
    token-bucket created at module scope, bucket.consume(0)) so the
    symbol has a real caller AND the public export survives /code-quality.
    Plan note explicitly states the helper is consumed "before embedder
    call" — even with no embedder yet, a smoke caller proves the wiring.
(2) ADR-DEFER as `r4-api-worker-token-bucket-wiring` backlog slice and
    add an inline `// dead-code-allowlist: r4-api-worker-token-bucket-wiring`
    marker per code-quality-allowlist.txt protocol with sunset ≤ 90 days.
Either path requires CHANGELOG update under `[Unreleased] § Changed`.
Decision is BLOCKER for /code-quality (current state will fire FAIL_HARD).



## HIGH findings (20)

### F-arch-1: Worker boot wires a placeholder executeStage that silently transitions every doc to status='ready' without producing chunks/embeddings — production scaffold ships a "fake-ready" pipeline

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/worker.ts` line 185-192
- **Plan reference:** T4.1 + ADR D7 § Consequences / Goal § s002 sub-cases
- **Evidence:**

  // packages/api/src/worker.ts:185-192
  // Placeholder executeStage: writes a marker output_ref and returns.
  // Real pipeline.ingest wiring lands at slice `r4-api-worker-pipeline-wiring`
  const executeStage = (stage: IngestStage, doc: Document): Promise<string | null> => {
    logger.info({ stage, doc_id: doc.id }, `placeholder executeStage ${stage}`);
    return Promise.resolve(`placeholder://stage/${stage}/doc/${doc.id}`);
  };
  // ... combined with createIngestJobHandler:103
  await deps.docsRepo.update(docId, { status: 'ready' });
  
  Plan Goal explicitly requires "POST raw TXT → poll until status=ready ≤ 30s →
  raw SELECT documents+chunks+embeddings counts > 0". With the placeholder,
  counts are 0 — silently. The worker reports success but produces no work.

- **Recommended action:** EITHER (a) refuse to boot the worker entrypoint when placeholder is in use
(e.g., env flag `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` required to start, fail-fast
otherwise per Unbreakable Rule 3 Honestidade Extrema), OR (b) gate worker.ts top-level
boot behind a feature flag and remove the auto-boot guard until `r4-api-worker-pipeline-wiring`
lands. Current state ships a deployment-ready entrypoint that silently lies about
ingest completion — exactly the failure mode dogfood + integration tests
cannot detect (s002 doesn't run the worker; integration tests use fake queue).


### F-arch-2: DELETE handler does NOT call queue.cancel(jobId) — EC-3 cancel-before-cascade is "DEFERRED" in code despite plan v1.1 explicitly absorbing it as MUST-FIX

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/handlers/documents.ts` line 23-27, 239-254
- **Plan reference:** T4.2 EC-3 absorbed + plan v1.1 Absorbed MUST-FIX § EC-3 + ADR D5
- **Evidence:**

  // packages/api/src/server/handlers/documents.ts:23-27 (doc comment)
  //  - EC-3 DELETE: status transition to 'deleting' BEFORE cascade.
  //    boss.cancel(jobId) OPTIMIZATION DEFERRED — the worker (T4.1)
  //    self-aborts on next per-stage status check; correctness preserved
  //    via state machine. Backlog:
  //    `r4-api-documents-delete-cancel-optimization`.
  
  // packages/api/src/server/handlers/documents.ts:239-254
  app.delete('/v1/documents/:id', async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(id);
    if (doc === undefined) return notFound(c, id);
    if (isCancellable(doc.status)) {
      await deps.repository.update(id, { status: 'deleting' });
    }
    await deps.repository.delete(id);   // NO queue.cancel call anywhere
    return c.body(null, 204);
  });
  
  Plan v1.1 § EC-3 absorbed (line 882-884):
  "T4.2 DELETE handler: if isCancellable(doc.status) → repo.transitionStatus(id, 'deleting')
   THEN queue.cancel(doc.internal.job_id) THEN repo.delete(id)"
  
  The handler also has `queue?: PgBoss` in DocumentsRoutesDeps but the DELETE
  branch never references queue at all. Worker self-abort is correct but the
  job stays in pg-boss queue table burning resources until pg-boss garbage
  collects it. More importantly, this DOWNGRADES an absorbed MUST-FIX to a
  backlog item without ADR.

- **Recommended action:** Add queue.cancel(jobId) wiring in DELETE: persist the pg-boss job id on
documents.internal_job_id (new column OR jsonb metadata field), then call
`await deps.queue?.cancel(doc.internal_job_id)` before repo.delete. If
truly deferred, add an ADR in the plan documenting why the absorbed MUST-FIX
is being demoted (Unbreakable Rule 4: changes to plan-locked decisions require
explicit revision, not handler-comment deferrals).


### F-arch-3: POST /v1/documents/:id/retry endpoint missing entirely — Coverage Matrix claims 15/15 (100%) but retry endpoint required by Goal is unimplemented

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/handlers/documents.ts` line 13-14, plus absence everywhere
- **Plan reference:** Goal + Objective checklist line 54 + Coverage Matrix row 15
- **Evidence:**

  // packages/api/src/server/handlers/documents.ts:13-14
  // DEFERRED:
  //  - POST /v1/documents/:id/retry — requires full T3.3 checkpoint
  //    integration; backlog slice `r4-api-documents-retry-endpoint`
  
  Plan line 54 (Objective checklist):
  "NEW handlers/documents.ts (POST raw + POST url + GET by_id + GET list + PATCH
   + DELETE + POST :id/retry)"
  Plan line 720 (T5.1 integration scenarios):
  "11. POST /v1/documents/:id/retry on failed doc → re-runs from last checkpoint"
  Plan Coverage Matrix row 11 (line 770) and ADR D6 + Risk #4 all reference
  retry as part of the slice.
  
  Per `grep -rn "/retry\|POST.*retry" packages/api/src/`:
    - 0 implementations
    - 5 doc-only mentions all saying "deferred"

- **Recommended action:** EITHER implement the minimal retry endpoint (read checkpoints, skip
completed stages, re-enqueue), OR formally update plan v1.3 → v1.4 with
retry deferral as a new ADR + adjust Coverage Matrix accordingly so
the gate doesn't claim 100% coverage. The current state silently breaks
Goal acceptance.


### F-arch-4: Worker iterates ALL stages every job — checkpointsRepo is write-only, never read for resume; retry would re-pay full embedding cost

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/worker.ts` line 94-101
- **Plan reference:** ADR D6 + plan line 575 + Risk
- **Evidence:**

  // packages/api/src/worker.ts:94-101
  for (const stage of STAGES) {
    const doc = await deps.docsRepo.get(docId);
    if (doc === undefined) return;
    if (doc.status === 'deleting') return;
    if (isTerminal(doc.status)) return;
    const outputRef = await deps.executeStage(stage, doc);
    await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
  }
  
  `checkpointsRepo.readCheckpoints` and `listCompletedStages` (defined in
  checkpoints-store-pg.ts:34-37) are NEVER consumed by the worker. The
  handler iterates over the hard-coded STAGES array unconditionally.
  
  ADR D6 (plan line 108):
  "POST /v1/documents/{id}/retry reads checkpoints + skips completed stages
   → avoids re-embedding cost (real $ saving on OpenAI bills)."
  
  Cost-saving claim is unimplemented. The checkpoint reader API is dead code
  until the deferred retry endpoint lands.

- **Recommended action:** Even with retry endpoint deferred, the worker SHOULD already read
`checkpointsRepo.listCompletedStages(docId)` at handler entry and skip
stages whose name is present — this absorbs the resume semantic at the
worker layer so retry endpoint becomes a thin re-enqueue. Today the
asymmetric write-only checkpoint pattern is a YAGNI smell PRESENT BUT
UNUSED — pick a side per Unbreakable Rule 11.


### F-arch-5: token-bucket.ts exported but NEVER consumed by worker or handler — backpressure primitive ships unused, ADR D5 single-worker cap rationale collapses

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/lib/token-bucket.ts` line full file + worker.ts (no consumer)
- **Plan reference:** T2.2 + ADR D5 + Coverage Matrix row 5 + Risk
- **Evidence:**

  $ grep -rn "createTokenBucket\|TokenBucket\|token-bucket" packages/api/src/ \
      --include="*.ts" | grep -v ".test.ts"
  packages/api/src/server/lib/token-bucket.ts:2: * In-process token-bucket ...
  packages/api/src/server/lib/token-bucket.ts:28:export interface TokenBucket {
  packages/api/src/server/lib/token-bucket.ts:37:export function createTokenBucket(opts: {
  
  Only its own file references it. Plan ADR D5 (line 124-135) declares this
  lib as THE primitive that justifies the single-worker `replicas: 1` cap,
  AND Coverage Matrix row 5 lists "T2.2 + T4.1 — token-bucket lib + worker
  consume before embedder". The worker never consumes it.
  
  Worker.ts has placeholder executeStage that DOESN'T call OpenAI, so the
  lack of token-bucket wiring is masked by F-arch-1. When the real pipeline
  lands, somebody will need to retrofit token-bucket — or the single-worker
  cap rationale (Risk #6) doesn't apply because there's no rate limiter to
  coordinate across workers anyway.

- **Recommended action:** EITHER wire createTokenBucket() into the worker boot block (e.g., inject
into executeStage's closure for embedding stage), OR remove the lib +
ADR D5 + Risk #6 from the plan and re-scope as part of
`r4-api-worker-pipeline-wiring` backlog. Current state is dead-code-by-
promise — a YAGNI/Coverage Matrix integrity violation.


### F-arch-6: API-layer DocumentStatus adds 'deleting' state not present in lib's Zod schema — type assertion in _mapRow bypasses validation; lib contract drift acknowledged-but-deferred

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/lib/ingest-state-machine.ts` line 35-40, 91-93
- **Plan reference:** ADR D7 + plan line 21-28 + lib document-status.ts
- **Evidence:**

  // packages/api/src/server/lib/ingest-state-machine.ts:35-40
  export type DocumentStatus =
    | 'pending' | 'processing' | 'ready' | 'failed' | 'deleting';
  
  // packages/rag/src/core/document/document-status.ts:8 (lib SoT)
  export const DocumentStatusSchema = z.enum(['pending', 'processing', 'ready', 'failed']);
  
  // packages/api/src/server/store/documents-store-pg.ts:54
  status: row.status as DocumentStatus,  // type assertion bypasses Zod
  
  State-machine doc comment (lines 23-28) acknowledges:
  "Lib-side packages/rag/src/core/document/document-status.ts still enumerates
   4 states (no `deleting`) — that is INTENTIONAL divergence ... Reconciliation
   (extend lib schema OR add ADR for permanent api-only `deleting`) is
   tracked in implementation Followups."
  
  Plan ADR D7 (line 146-154) declares "schema is SoT in lib"; api now silently
  ships a superset enum without an ADR resolution. Webhook payload contract
  (`packages/rag/src/core/webhook/payload.ts:17-22`) uses lib's 4-state enum —
  when worker emits a `document.status_changed` event for transition to
  'deleting' it will fail Zod validation.

- **Recommended action:** Either (a) extend lib's DocumentStatusSchema to 5 states via the lib-slice
ahead path that ADR D7 explicitly rejected (YAGNI), OR (b) keep 'deleting'
as a STORAGE-only state that never crosses the api↔lib boundary — gate
ALL write paths in api code by mapping back to lib's 4-state for any
cross-boundary read (webhook payloads, lib-owned ingest helpers). Document
the choice in a new ADR. Don't ship a `as` cast as the SoT.


### F-xval-1: ADR D10 mandates worker writes webhook_deliveries rows on each state transition.
Coverage Matrix #10 claims T4.1 delivers this. Worker.ts has ZERO references to
webhook_deliveries. No new ADR in plan or implementation dismisses D10. No backlog
slug captures the gap.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/worker.ts`
- **Plan reference:** ADR D10 + Coverage Matrix
- **Evidence:**

  grep -rn "webhook_deliveries\|webhook_endpoints" packages/api/src/ → 0 hits
  grep -n "webhook" packages/api/src/worker.ts packages/api/src/server/handlers/documents.ts → 0 hits
  Plan L177-184 (ADR D10) explicit: "Worker MUST insert rows into webhook_deliveries
  table on each state transition (document.created, document.status_changed, document.deleted)
  with delivered_at = NULL. ... Decoupling event-write from event-deliver allows R4.1.6
  to ship independently. Avoids write-throwaway rework — events written today are
  valid R4.1.6 inputs."
  Consequence per ADR D10: R4.1.6 webhooks slice will have NO seeded rows to deliver.
  The re-work cost ADR D10 was meant to prevent is now incurred for the future slice.

- **Recommended action:** Either (a) implement webhook_deliveries writes in worker.ts before merge (compose
with placeholder executeStage; the 3 rows per ingest are independent of pipeline
content); or (b) add explicit ADR to plan + new backlog slug r4-api-webhook-events-writes
acknowledging the silent divergence; or (c) update ADR D10 to defer event-write to
R4.1.6 itself (which contradicts its stated rationale).


### F-xval-2: ADR D9 mandates handler validates mode ∈ {fast}; non-fast → 422 mode_not_supported.
Coverage Matrix #9 claims T4.2 delivers this. handlers/documents.ts has ZERO mode-field
handling. T5.1 commit body acknowledges deferral to backlog r4-api-documents-mode-validation,
but the ADR D9 itself was never updated, the Coverage Matrix row was never marked
partial, and T4.2 commit body did not surface the deferral. This is a SILENT DIVERGENCE
pattern: deferred at the test-writing layer (T5.1), but the handler-level ADR remains
stated as DONE.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/server/handlers/documents.ts`
- **Plan reference:** ADR D9 + Coverage Matrix
- **Evidence:**

  grep -n "mode\b\|hi_res\|mode_not_supported" packages/api/src/server/handlers/documents.ts → 0 hits
  Plan L168-174 (ADR D9): "Handler validates mode ∈ {fast} per EC-23 (lib only implements fast).
  Non-fast values rejected with 422 {error: 'mode_not_supported', supported: ['fast'], received: '<val>'}."
  Plan T4.2 line 685 implicit (POST endpoints declared to integrate D9 via "mode validation per D9")

- **Recommended action:** Add explicit ADR amendment to plan: "ADR D9 amended — mode validation deferred to
backlog slice r4-api-documents-mode-validation." Update Coverage Matrix row #9 to
"partial — handler-side deferred". Surface in CHANGELOG as a known limitation.
OR: implement the 5-line guard in T4.2 handler before merge (zod schema + 422 throw is trivial).


### F-pipe-4: `server.ts` boot fires-and-forgets `queue.start()` with `.catch(...)` —
meaning the HTTP server begins accepting requests BEFORE pg-boss has
finished its schema migration + connection bootstrap. A POST
/v1/documents/raw arriving in the millisecond gap between
`serve({fetch, port})` and `queue.start()` resolving will reach
`enqueueIngestJob` (handlers/documents.ts:108) calling `queue.send()`
on an uninitialised Boss. pg-boss v10 `boss.send` BEFORE `boss.start`
throws — surfacing as 500 to the caller. With dogfood s002 (which
POSTs almost immediately on boot), this is a flaky-by-design race.
The handler does not guard against `queue.send` throwing the
pre-start error.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server.ts` line 84-88
- **Plan reference:** ADR D1 + T4.3 wiring
- **Domain anchor:** boss.start() race against first POST /v1/documents/*
- **Evidence:**

  packages/api/src/server.ts:84-88
  ```ts
  if (queue !== undefined) {
    queue.start().catch((err) => {
      console.error('[@usetheo/rag-api] queue.start() failed at boot:', err);
    });
  }
  
  const server = serve({ fetch: app.fetch, port }, ({ port: actualPort }) => {
    console.log(`@usetheo/rag-api listening on http://127.0.0.1:${actualPort}`);
  });
  ```
  Handler at packages/api/src/server/handlers/documents.ts:107-109 does
  not guard against `queue.send` throwing a pre-start error.
  Worker boot at packages/api/src/worker.ts:121-122 correctly awaits
  `queue.start()` — the divergence is HTTP-only.

- **Recommended action:** Option A (preferred): make boot async — `await queue.start()` BEFORE
`serve(...)`. The cost is +N ms boot latency where N is the pg-boss
schema-create + ensure-tables time (typically 100-500ms on a healthy
Postgres). This is the canonical pattern from r2r/inngest blueprint
sources cited at .claude/knowledge-base/discoveries/blueprints/r4-api-documents-ingest-at-scale-blueprint.md.

Option B: keep fire-and-forget BUT track a `boss.startedAt` boolean +
have the handler return 503 `{error: 'queue_warming_up'}` while it's
false. Cleaner audit trail at the cost of one extra atomic.

Either fix requires a regression test in server.test.ts that POSTs
within 1ms of serve()-returning to pin the contract.


### F-pipe-7: The DELETE handler currently does:
  1. repo.get(id) — confirm doc exists
  2. if isCancellable → repo.update(id, {status: 'deleting'})
  3. repo.delete(id) — fires CASCADE
It does NOT call `boss.cancel(doc.internal.job_id)`. The plan
explicitly absorbed EC-3 as: "T4.2 DELETE handler: if
isCancellable(doc.status) → repo.transitionStatus(id, 'deleting')
THEN queue.cancel(doc.internal.job_id) THEN repo.delete(id)"
(plan-r4-api-documents-plan.md:880-885). The implementation
DEFERS the boss.cancel call to backlog
`r4-api-documents-delete-cancel-optimization` (handlers/documents.ts:24-27).

The IMPACT of the deferral is bounded: the worker's per-stage
status re-fetch (worker.ts:95-98) catches `status === 'deleting'`
and self-aborts at the NEXT stage boundary, so correctness IS
preserved (no data loss). BUT the worker may still be executing
the current stage when the cascade fires — opening the EXACT race
that F-pipe-5 describes (worker writes checkpoint to deleted row
→ 23503). With the placeholder executeStage (which returns
synchronously), the window is nanoseconds; with real
pipeline.ingest, the embedding stage holds the worker for seconds.

The plan said "absorbed". The code says "deferred". This is a
drift between plan v1.1 EC-3 contract and the implementation that
requires an ADR or a plan revision.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/documents.ts` line 239-254
- **Plan reference:** EC-3 absorbed — DELETE handler coordinates with in-flight job (boss.cancel + status='deleting')
- **Domain anchor:** DELETE / worker race window — boss.cancel deferred
- **Evidence:**

  packages/api/src/server/handlers/documents.ts:239-254
  ```ts
  app.delete('/v1/documents/:id', async (c) => {
    const id = c.req.param('id');
    const doc = await deps.repository.get(id);
    if (doc === undefined) return notFound(c, id);
  
    // EC-3: when ingest is in-flight, transition to 'deleting' so worker
    // self-aborts at next per-stage status check (T4.1 contract). Cascade
    // FKs from T1.2 schema clean up checkpoints + downstream rows.
    // boss.cancel(jobId) optimization deferred — correctness preserved
    // via state machine.
    if (isCancellable(doc.status)) {
      await deps.repository.update(id, { status: 'deleting' });
    }
    await deps.repository.delete(id);
    return c.body(null, 204);
  });
  ```
  Plan absorbed EC-3 directive at .claude/knowledge-base/plans/r4-api-documents-plan.md:880-885 (queue.cancel call required) vs comment at line 24-27 deferring.

- **Recommended action:** Either:
(a) Implement boss.cancel before repo.delete (closes the race within
    this slice). The Document type doesn't currently carry
    `internal.job_id` — the handler at POST time would need to record
    the pg-boss job id on the document row (new column or in metadata).
    ~20 LoC + 1 test.
(b) Surface the deferral as an ADR in the plan (or note in
    "Accepted Risks") explaining why boss.cancel is NOT in this slice
    — the contract said it would be. This is the honest path if (a)
    can't fit.

Today the deferral is buried in a source-comment that contradicts
the absorbed-MUST-FIX section of the plan. /review will flag this.


### F-pipe-9: The consume() while-loop has NO max-wait timeout. Pathological
input — e.g., `ratePerMinute: 1, burst: 1, n: 100` — sleeps
`ceil(100 * 60_000 / 1) = 6,000,000 ms = 100 minutes`. This
blocks the worker on a single ingest job for an hour and a half.
pg-boss's job-execution timeout (default 30 min in v10) will
eventually kill the job, leaving it in pg-boss DLQ with no
clear signal that the cause was token-bucket starvation.

Worse: with vi.useFakeTimers in the test suite (token-bucket.test.ts),
this behavior is never exercised against real wallclock — the
tests use ratePerMinute:60 burst:2, where deficit:1 sleeps 1
second. Real production with ratePerMinute=500 (OpenAI tier-1)
burst=10 and a 200-element batch (deficit 190) sleeps
`ceil(190 * 60_000 / 500) = 22,800ms = ~23s` — manageable but
still bigger than the dogfood s002 30s budget.

A max-wait timeout is standard in token-bucket libraries
(RateLimit-X / nestjs-throttler / bottleneck all expose it).
Today there is none. Operator gets no signal that worker is
stalled vs slow.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/token-bucket.ts` line 61-75
- **Plan reference:** ADR D5 — token-bucket sleep formula
- **Domain anchor:** Unbounded sleep when deficit >> burst
- **Evidence:**

  packages/api/src/server/lib/token-bucket.ts:61-75
  ```ts
  async function consume(key: string, n: number): Promise<void> {
    let remaining = n;
    while (remaining > 0) {
      const b = getBucket(key);
      const taken = Math.min(b.tokens, remaining);
      b.tokens -= taken;
      remaining -= taken;
      if (remaining > 0) {
        const sleepMs = Math.ceil((remaining * 60_000) / ratePerMinute);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, sleepMs);
        });
      }
    }
  }
  ```
  No callers of `consume` exist yet (placeholder executeStage at
  worker.ts:189-192 doesn't invoke the bucket). The lib is
  provisioned but UN-WIRED in this slice — risk materializes when
  `r4-api-worker-pipeline-wiring` lands.

- **Recommended action:** Add a `maxWaitMs` factory option (default Infinity to preserve
current behavior + opt-in safety): if the cumulative sleep for a
single consume() call would exceed it, throw `TokenBucketTimeoutError`
with `{key, requested:n, available:tokens, neededMs}`. The worker
then catches this and transitions the doc to status:'failed' with
a structured error message — caller sees "openai rate limit
sustained" instead of mysterious 30-min timeout in pg-boss DLQ.

~5 LoC + 1 test. Worth the investment BEFORE
r4-api-worker-pipeline-wiring lands so the contract is in place
when the bucket is actually consumed.


### F-pipe-12: The idempotency guard is:
```ts
let draining = false;
const drain = async (signal) => {
  if (draining) return;
  draining = true;
  ...
  try {
    for (const fn of opts.drainables) await fn();
    ...
    proc.exit(0);
  } catch (err) {
    ...
    proc.exit(1);
  }
};
```
The 1st SIGTERM sets `draining = true`. If a drainable throws,
catch runs `proc.exit(1)` — in PRODUCTION the process actually
exits and `draining` doesn't matter (no second signal can be
processed). In TESTS (drain test at graceful-drain.test.ts:142-172
uses a FAKE process whose `.exit()` is a spy, NOT a real exit) —
OR in production when `process.exit` is somehow suppressed (e.g.,
a `node --no-process-exit` mode, or a future refactor) — the
second SIGTERM finds `draining === true` and silently no-ops
forever.

The idempotency test at graceful-drain.test.ts:142-172 actually
pins this brittleness as desired behavior: it asserts "second
SIGTERM no-op" — but that's tested against the happy path
(drainable still running), not the failure path. Test coverage
gap: no test for "drainable fails → 2nd SIGTERM during drain →
?".

In production, `process.exit(1)` does terminate immediately, so
the bug is latent. It surfaces if someone replaces `process.exit`
with a softer abort, or runs the drain helper in a context
without a real process (Workers, Bun, edge runtimes).

The user's review prompt explicitly flagged: "if 1st drain fails
after setting draining=true, 2nd signal also no-op → never exits.
Should reset guard on error?" — yes, this should reset.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/graceful-drain.ts` line 33-57
- **Plan reference:** T2.6 — graceful drain idempotency
- **Domain anchor:** Idempotency guard does NOT reset on drain failure → second SIGTERM stuck
- **Evidence:**

  packages/api/src/server/lib/graceful-drain.ts:31-65
  ```ts
  export function setupGracefulDrain(opts: SetupGracefulDrainOptions): void {
    const proc = opts.processRef ?? process;
    let draining = false;
  
    const drain = async (signal: string): Promise<void> => {
      if (draining) return;
      draining = true;
      ...
      try {
        for (const fn of opts.drainables) {
          await fn();
        }
        clearTimeout(timer);
        opts.logger.info({}, 'graceful drain complete');
        proc.exit(0);
      } catch (err) {
        clearTimeout(timer);
        opts.logger.error({ err }, 'graceful drain failed');
        proc.exit(1);
      }
    };
  ```
  Test gap at graceful-drain.test.ts:142-172 — idempotency only tested
  on happy path, not on failed-drain path.

- **Recommended action:** Either:
(a) Reset `draining = false` in the catch block BEFORE proc.exit(1).
    Adds 1 LoC. Adds a regression test "drainable throws on first
    SIGTERM → second SIGTERM re-triggers drain".
(b) Add an explicit invariant in the doc-comment: "this helper
    assumes proc.exit() terminates the process — if you pass a
    mock processRef whose exit() is a spy, idempotency may not
    hold on the failure path". This makes the contract honest
    but doesn't fix the latent bug.

Recommend (a) — defensive programming costs nothing AND closes
a real (if latent) hole.


### F-db-1: Drizzle migration journal is OUT-OF-SYNC with schema.ts after T1.2. Only
0000_striped_bloodstorm.sql exists; the four T1.2 additions
(documents.sha256_hash, documents.idempotency_key, document_checkpoints,
collection_quotas, plus three new partial unique idxs) live only in
schema.ts and were applied via direct psql BEGIN/COMMIT with IF NOT
EXISTS guards (per implementation log iter 3 / SHA from log line 103).
No 0001_*.sql migration file generated; meta/_journal.json still
stops at idx=0.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/rag/src/vectorstore/migrations/meta/_journal.json` line 1
- **Plan reference:** T0.2 + ADR D7 — schema migration coordinated with packages/rag
- **Domain anchor:** drizzle-kit migration discipline; implementation log iter 6 (SHA = T0.2)
- **Evidence:**

  $ ls packages/rag/src/vectorstore/migrations/
    0000_striped_bloodstorm.sql
    meta/
  $ cat meta/_journal.json
    {"version":"7","dialect":"postgresql","entries":[
      {"idx":0,"version":"7","when":1780427325908,
       "tag":"0000_striped_bloodstorm","breakpoints":true}]}
  
  Implementation log iter 6 confirms:
    "drizzle-kit push proposed DROP INDEX embeddings_vector_hnsw
     (HNSW created out-of-band via ensureHnswIndex helper from R1.4)
     ... MAJOR risk — would break R1.4 vector retrieval. Applied
     additive migration via direct psql BEGIN/COMMIT (IF NOT EXISTS
     guards = idempotent re-run safe)"

- **Recommended action:** Option A (preferred): Generate `0001_<tag>.sql` via `drizzle-kit
generate` AND hand-edit out the `DROP INDEX embeddings_vector_hnsw`
hunk (keep ONLY the additive T1.2 statements). Commit alongside the
regenerated _journal.json idx=1 entry. Document in
packages/rag/ROADMAP.md or a comment block why the file was
hand-edited (the HNSW preservation rationale).
Option B: Promote `ensureHnswIndex` from the test helper to a
production migration utility so HNSW is part of the canonical schema
state; THEN drizzle-kit generate cleanly. Bigger change but ends
the special-casing forever.
Either way, do this NOW — every additional schema change compounds
the divergence.


### F-db-2: The DELETE handler performs two SEPARATE database round-trips that
are NOT wrapped in a transaction: (1) `repository.update(id,
{status:'deleting'})`, (2) `repository.delete(id)`. Between them,
the worker may STILL be mid-stage (the worker's per-stage status
check at worker.ts:95 closes its own race but ONLY at stage
boundaries). Concretely: if the worker reads `doc.status` between
step (1) and step (2), it correctly aborts. But if it reads BEFORE
step (1), it executes the stage, and then `writeCheckpoint` at
worker.ts:100 INSERTs into document_checkpoints. The DELETE at
step (2) then ON DELETE CASCADEs the just-inserted checkpoint —
data integrity is preserved by the cascade FK, but the worker
ALSO calls `docsRepo.update(docId, {status:'ready'})` after the
loop (worker.ts:103), which fires `_validateStateTransition` in
`documents-store-pg.ts:141` and throws "invalid transition
deleting -> ready" — IF the row still exists. After the DELETE it
simply returns undefined (no row found). Neither path corrupts
data, but the worker logs an exception in the first case.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/api/src/server/handlers/documents.ts` line 239
- **Plan reference:** EC-3 absorbed (T4.2 DELETE coordinates with in-flight job)
- **Domain anchor:** state-machine + ACID transactional boundaries
- **Evidence:**

  handlers/documents.ts:239-254:
    if (isCancellable(doc.status)) {
      await deps.repository.update(id, { status: 'deleting' });
    }
    await deps.repository.delete(id);
  
  worker.ts:94-103:
    for (const stage of STAGES) {
      const doc = await deps.docsRepo.get(docId);
      if (doc === undefined) return;
      if (doc.status === 'deleting') return;
      ...
      await deps.executeStage(stage, doc);
      await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
    }
    await deps.docsRepo.update(docId, { status: 'ready' });
  
  documents-store-pg.ts:138-146:
    if (!_validateStateTransition(...) ) {
      throw new Error(`...invalid transition ${...} -> ${...}`);
    }

- **Recommended action:** Wrap the DELETE handler's `update + delete` in a Drizzle
transaction so the cascade and status mutation are atomic — this
will hold the row lock for the cascade duration, blocking the
worker's SELECT FOR UPDATE in its terminal `docsRepo.update`.
Defensively, the worker terminal `docsRepo.update(docId,
{status:'ready'})` should `getDoc -> if doc === undefined return`
(or wrap in try-catch matching the existing pattern) so the
planned-not-found case is silent rather than exception-throwing.
Alternatively, make the worker terminal update conditional on
doc.status !== 'deleting'.


### F-dom-2: isPrivateIpv4 misses 100.64.0.0/10 (Carrier-Grade NAT / RFC 6598).
Verified empirically: `http://100.64.0.1/` is NOT rejected. Many
cloud / lab environments use this range for internal services
(it is reserved precisely so it does NOT clash with RFC 1918). It
is also commonly used by Tailscale-style overlays.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/lib/url-safety.ts` line 41-53
- **Plan reference:** EC-1 absorbed (T2.5 SSRF guard)
- **Domain anchor:** RFC 6598 (Shared Address Space / CGN); IANA IPv4 special registry
- **Evidence:**

  Empirical: assertPublicUrl('http://100.64.0.1/', emptyResolver) →
  NOT REJECTED. Inspection of isPrivateIpv4 confirms 100.64-127.x.x is
  uncovered (the function checks 10/8, 127/8, 169.254/16, 172.16-31/12,
  192.168/16, ≥224 multicast/reserved; no 100.64/10 branch).

- **Recommended action:** Add in `isPrivateIpv4` between the 169.254 and 172.16-31 branches:
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGN (RFC 6598)
Add a test in url-safety.test.ts:
  it('rejects 100.64.0.0/10 CGN range (IP literal)', async () => {
    for (const second of [64, 80, 100, 127]) {
      await expect(assertPublicUrl(`http://100.${second}.0.1/`))
        .rejects.toBeInstanceOf(UrlSafetyError);
    }
  });
Cross-check at the same time: 198.18.0.0/15 (RFC 2544 benchmarking)
and 192.0.0.0/24 (IETF protocol assignments) — both also missing
and should be added for defense-in-depth.


### F-dom-3: `assertPublicUrl` resolves DNS, validates, then returns the original
`URL` object. The handler immediately calls `fetcher(safeUrl.toString())`
which performs a SECOND independent DNS resolution inside `fetch`.
An attacker-controlled DNS server can return a public IP for the
validation lookup and a private IP for the fetch lookup (DNS
rebinding), bypassing the entire guard. TTL=0 on the DNS response
makes this trivial.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 187-202
- **Plan reference:** EC-1 absorbed deep-dive (plan line 604-619)
- **Domain anchor:** OWASP "DNS rebinding" — TOCTOU between resolve() and fetch()
- **Evidence:**

  url-safety.ts:94-97  resolves via injected resolver
  url-safety.ts:109     returns the SAME url object the caller passed
  handlers/documents.ts:198  global fetch() re-resolves the hostname
  No `lookup` option passed to fetch() to pin the validated IP.

- **Recommended action:** Option A (correct, minimum-deps): Switch `fetch` to use a custom
  `undici.Agent` whose `connect` callback pins the IP to one of the
  IPs that PASSED validation. Example pattern:
    import { Agent, request } from 'undici';
    const agent = new Agent({ connect: { lookup: (host, opts, cb) => {
      // resolve once; cache; reuse validated IP; revalidate on miss
    }}});
  Then in handler: `await fetcher(safeUrl.toString(), { dispatcher: agent })`
Option B (deps-free, pragmatic): After `assertPublicUrl`, rewrite the
  URL to use the validated IP literal and set `Host: <original-hostname>`
  in a custom header. Note: this breaks SNI for HTTPS targets — fine
  for the slice's MUST scenarios (PDF/MD over HTTPS to known hosts).
Option C (defer with a HIGH backlog ticket): Document DNS-rebind as
  a known gap and open `r4-api-documents-dns-rebind-pin`. Acceptable
  ONLY if the operator deploys behind an egress firewall that blocks
  private-range egress at L3 (e.g., AWS VPC endpoint policy). The
  deployment doc MUST state this requirement.
Recommended: A. Defer-with-firewall (C) is acceptable for v0.x but
MUST be reverted before any production-grade language is used in
README per public-copy rule § 3.


### F-dom-4: Neither POST /raw nor POST /url enforces a size cap. POST /raw reads
the full JSON body via `c.req.json()` — an attacker can post a
multi-gigabyte `content` string and exhaust worker memory before
reaching sha256(). POST /url calls `res.text()` on the fetch
response with no Content-Length check and no streaming cap, so the
attacker just hosts a large blob.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 155-161, 174-202
- **Plan reference:** T4.2 handler body validation
- **Domain anchor:** OWASP "Unrestricted file upload size" / DoS via memory exhaustion
- **Evidence:**

  handlers/documents.ts:155  `await c.req.json()` — no size limit.
  handlers/documents.ts:200  `return res.text();` — full body materialized.
  Grep across packages/api/src for `bodyLimit|maxBodySize|MAX_BODY`
  returns ZERO matches. No middleware wraps the app with a body limit.

- **Recommended action:** 1. Wire Hono's `bodyLimit` middleware in app.ts for the documents
   routes — e.g., 25 MB hard cap for POST /raw (matches typical
   document size; PDF/MD/HTML inputs rarely exceed this). On excess:
     return c.json({error:'payload_too_large', limit_bytes: 26214400}, 413);
2. For POST /url: check `res.headers.get('content-length')` BEFORE
   buffering; if absent OR > cap, abort. Better: stream via
   res.body.getReader() with a running byte-count and abort the
   stream on overflow.
3. Add a per-collection quota linkage too — `collection_quotas`
   already has `monthly_storage_gb_limit` (schema.ts:170). Wire
   it at create-time as plan T1.2 indicates ("Enforced at create-time
   in T4.2 handler") — currently NOT wired in the handler.
Test cases:
  - POST /raw with 30 MB content → expect 413 (NOT 202).
  - POST /url where Content-Length=999999999 → expect 413 before
    any byte is read.


### F-dom-5: No authentication on any /v1/documents endpoint. `collection_id` is
accepted from the request body without any caller-owns-collection
check. The FK enforces "collection exists" but NOT "caller may write
to this collection". Today the system has no tenants, but the
threat model emerges the moment any auth is added — and the same
handler will then be IDOR-vulnerable by default unless the check is
designed in at the slice level. Same gap exists on PATCH/DELETE/GET
for arbitrary doc IDs.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 152-214
- **Plan reference:** § 4 Authn/Authz (slice mínimo posture)
- **Domain anchor:** OWASP A01:2021 Broken Access Control; IDOR (Insecure Direct Object Reference)
- **Evidence:**

  Grep across packages/api/src/server/handlers/documents.ts for
  `Authorization|authVerifier|x-api-key|c.req.header` returns ZERO
  matches. createApp() options reserve `authVerifier?: never`
  (app.ts:33) but no implementation is wired.

- **Recommended action:** 1. Document the no-auth posture in the OpenAPI spec generated at
   this slice (header `X-Slice-Mode: multitenant-unsafe`) so callers
   cannot accidentally expose the API to the internet.
2. Add a deployment-time `THEORAG_REQUIRE_AUTH=1` env that, when
   set, refuses to boot unless an `authVerifier` is wired in
   createApp(). Fail-closed by default at the deploy boundary
   even if the handler-level check is deferred.
3. Open a HIGH backlog slice `r4-api-documents-tenancy-and-authz`
   that adds (a) a verifier interface in createApp(), (b) a
   per-handler IDOR check (`assertCallerOwns(collection_id, principal)`),
   (c) tenancy scoping on list/get/patch/delete.
4. README MUST NOT call this slice "production-ready" — per
   public-copy.md § 3 — until at least (1) and (2) ship.


### F-tests-4: Coverage Matrix item #9 (mode validation D9 → 422 hi_res) silently uncovered AND unimplemented

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/src/server/handlers/documents.ts` line N/A — feature not implemented
- **Plan reference:** Coverage Matrix #9 + Plan T5.1 scenario 5 + Plan ADR D9
- **Evidence:**

  Coverage Matrix line 769:
    "| 9 | Mode validation (D9) | T4.2 | 422 on hi_res |"
  Integration test header (line 23):
    "mode=hi_res 422 validation (handler doesn't carry mode yet — defer)"
  `grep -n "hi_res\|mode" packages/api/src/server/handlers/documents.ts`
    → no matches.
  `grep -n "hi_res\|mode_not_supported" packages/api/tests packages/api/src -r --include="*.test.ts"`
    → no test for the 422 path.

- **Recommended action:** EITHER (a) implement the mode field in the request schema + handler 422
path + 1 contract test (5 min of work), OR (b) explicitly document in
Coverage Matrix that item #9 is deferred to a future slice with a backlog
slug, and update the plan to 14/15. Honesty over claims.


### F-wire-3: The Global DoD declares a runtime metric: "worker process drains
gracefully on SIGTERM (no orphaned in-flight jobs)". This metric has
NEVER been observed in a real workload. The only evidence is:
(a) unit tests in graceful-drain.test.ts that fire signals against a
    fake `process` object (`makeFakeProcess`);
(b) unit tests in worker.test.ts that mock setupGracefulDrain via the
    `setupDrain` injection seam;
(c) NO integration test boots `node src/worker.ts` as a subprocess,
    sends a real SIGTERM, and verifies pg-boss drain completes;
(d) NO dogfood scenario covers worker SIGTERM (s002 documents the
    worker subprocess as deferred to backlog `r4-api-dogfood-worker-subprocess`).
Pillar (c) for setupGracefulDrain + createIngestJobHandler + setupWorker
is therefore NOT_OBSERVED. The implementation table on row T4.1 of the
implementation log shows wiring (c) = `defer→T5.1`, but T5.1 integration
tests do NOT exercise the worker subprocess — they only call createApp()
in-process with a fake queue.


- **Found by:** review-r4-api-documents-wiring
- **File:** `packages/api/src/worker.ts` line 152-208 (boot block + placeholder executeStage)
- **Plan reference:** Global DoD § Runtime metric — `worker process drains gracefully on SIGTERM (no orphaned in-flight jobs)`
- **Evidence:**

  grep -rln 'process.kill\|SIGTERM\|worker.*subprocess\|child_process' \
    packages/api/tests/ packages/api/dogfood/scenarios/
    → (empty)
  packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts L8-10:
    "The runner injects a NO-OP fake queue ... the full worker subprocess
     + real pg-boss roundtrip is deferred to backlog
     `r4-api-dogfood-worker-subprocess`."
  Global DoD line 807: "Runtime metric: worker process drains gracefully
  on SIGTERM (no orphaned in-flight jobs)" — UNCHECKED.
  ADR D2 + plan T4.1 Acceptance: "SIGTERM drain order: boss.stop →
  pool.end (test pins)" — pinned in UNIT test only, not integration.

- **Recommended action:** Either (1) add a minimal subprocess integration test (spawn `tsx
src/worker.ts`, wait for "started" log, send SIGTERM, assert clean
exit ≤ drainTimeoutMs) as part of THIS slice — this is the cheapest
path to honor the declared runtime metric, OR (2) explicitly ADR-defer
to the existing `r4-api-dogfood-worker-subprocess` backlog slice AND
uncheck the Global DoD line so the cycle-review verdict reflects the
truth. Current state silently claims an observed metric that was never
observed (Unbreakable Rule 3 — Honestidade Extrema).



## MEDIUM findings (25)

### F-arch-7: runner.ts hard-codes `slice === 'r4-api-documents'` for fake-queue injection — same OCP violation that the PG_BOUND_SLUGS pattern was created to prevent

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/dogfood/runner.ts` line 147-151
- **Plan reference:** rules/architecture.md § OCP + Open/Closed + prior absorbed F-arch-pass2-7 comment in runner.ts:115
- **Evidence:**

  // packages/api/dogfood/runner.ts:147-151
  const fakeQueueForDocs = slice === 'r4-api-documents' && pool !== undefined ? {
    send: () => Promise.resolve('fake-job-id'),
    stop: () => Promise.resolve(),
    cancel: () => Promise.resolve(),
  } as unknown as import('pg-boss').default : undefined;
  
  Compare with the corrected pattern earlier in the same file (line 130-138):
  // H8 absorbed (F-arch-2 / F-dom-2): pool injection is driven by
  // THEORAG_PG_URI presence, NOT by slice slug. The slice-slug coupling
  // forced every new pg-bound slice to edit runner.ts (OCP violation).
  
  The fake-queue injection now repeats the EXACT OCP violation that was just
  fixed for the pool. Next slice that needs queue injection will edit
  runner.ts again, or worse: add a chained `||` to this conditional.

- **Recommended action:** Extract a `QUEUE_BOUND_SLUGS` sibling to `PG_BOUND_SLUGS` in
_helpers/pg-bound-slugs.ts (rename file to slug-modes.ts if it grows),
OR factor the gate as `isQueueBoundSlug(slice)` helper. Per architecture.md
§ 6 god modules concern, name the file by intent (e.g., slug-bindings.ts).


### F-arch-8: Two entrypoints, two divergent graceful-drain implementations — server.ts inlines its own try/finally+deadline; worker.ts uses setupGracefulDrain helper. DRY violation that re-creates the issue the T2.6 in-tree helper was supposed to solve

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server.ts vs packages/api/src/worker.ts` line server.ts:99-138 vs worker.ts:131-139
- **Plan reference:** rules/architecture.md § Module hygiene + DRY + T2.6 Rule 9 exc (c)
- **Evidence:**

  // packages/api/src/worker.ts:131-139 — uses the in-tree helper
  const drain = deps.setupDrain ?? setupGracefulDrain;
  drain({
    drainables: [
      () => deps.queue.stop().then(() => undefined),
      () => deps.pool.end().then(() => undefined),
    ],
    timeoutMs: deps.drainTimeoutMs ?? 30_000,
    logger: deps.logger,
  });
  
  // packages/api/src/server.ts:99-138 — bespoke try/finally + deadline
  const shutdown = async (signal: string): Promise<void> => {
    const deadline = setTimeout(() => { ... process.exit(1); }, SHUTDOWN_DEADLINE_MS);
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => { if (err) reject(err); else resolve(); });
      });
    } finally {
      if (queue !== undefined) { try { await queue.stop(); } ... }
      if (pool !== undefined) { try { await pool.end(); } ... }
      clearTimeout(deadline);
      process.exit(0);
    }
  };
  
  Two contracts now exist: server's drain swallows per-drainable errors
  (try/catch around each), worker's setupGracefulDrain aborts on first
  throw (line 53-56). When the next slice needs to add a third entrypoint
  (e.g., backlog `r4-api-dogfood-worker-subprocess` per runner.ts:143),
  author has to choose between two patterns that both claim to be the
  drain helper.

- **Recommended action:** Extend setupGracefulDrain to accept an optional `preDrainables` array
OR an http-server first-step parameter, then have server.ts adopt it.
The Rule 9 exception (c) justification for the in-tree helper was
"abstração tão fina que a dependência externa custa mais que a
implementação" — that justification breaks down when the abstraction
doesn't cover both consumers.


### F-arch-9: nextStage() helper exported but never used — worker.ts hard-codes ['parsing', 'embedding', 'storing'] in STAGES const; STAGE progression knowledge is duplicated

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/lib/ingest-state-machine.ts` line 91-93 + packages/api/src/worker.ts:57, 94
- **Plan reference:** T2.4 + DRY (rules/architecture.md § 3 cohesion)
- **Evidence:**

  $ grep -rn "nextStage" packages/api/src/ --include="*.ts" | grep -v test
  packages/api/src/server/lib/ingest-state-machine.ts:91:export function nextStage(...)
  (no other production references)
  
  // packages/api/src/worker.ts:57
  const STAGES: readonly IngestStage[] = ['parsing', 'embedding', 'storing'];
  
  // packages/api/src/server/lib/ingest-state-machine.ts:71-77
  const STAGE_NEXT: Readonly<Record<IngestStage, IngestStage | undefined>> = ...
  
  Two declarations of "what comes next" — STAGE_NEXT in the state machine
  (linked via `pending → parsing → embedding → storing → undefined`) and
  STAGES in the worker. Add a stage and both must update.

- **Recommended action:** Replace worker.ts STAGES with stage iteration via `let stage = nextStage('pending');
while (stage !== undefined) { ... ; stage = nextStage(stage); }`, OR remove the
unused nextStage helper from the state machine and accept the worker's
STAGES const as the SoT. Either way, ONE declaration of the linear
progression.


### F-arch-10: DocumentsRoutesDeps surfaces `fetcher` and `dnsResolver` test seams but createApp can't pass them through — seams are unreachable from the composition root

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/handlers/documents.ts` line 71-79 + packages/api/src/server/app.ts:68-83
- **Plan reference:** rules/architecture.md § DIP + ISP + T4.3 wiring
- **Evidence:**

  // packages/api/src/server/handlers/documents.ts:71-79
  export interface DocumentsRoutesDeps {
    readonly repository: DocumentsRepository;
    readonly queue?: PgBoss;
    readonly fetcher?: (url: string) => Promise<string>;
    readonly dnsResolver?: DnsResolver;
  }
  
  // packages/api/src/server/app.ts:75-80
  registerDocumentsRoutes(
    app,
    options.queue === undefined
      ? { repository: documentsRepo }
      : { repository: documentsRepo, queue: options.queue },
  );
  
  `fetcher` and `dnsResolver` are NEVER threaded through createApp. To
  inject a DNS mock in integration tests, callers must bypass createApp
  and call registerDocumentsRoutes directly — which means createApp's DIP
  contract is incomplete for the SSRF/fetch surface, and EC-1 absorbed
  DNS-rebind tests can only fire in unit tests, never in integration.

- **Recommended action:** Add `fetcher?: ...; dnsResolver?: ...;` to CreateAppOptions and forward
to registerDocumentsRoutes. Per ISP+DIP, the test seam should be visible
at the boundary the test crosses — not buried inside a sub-call.


### F-xval-3: ADR D6 mandates "Quota check before SHA256 compute (cheap fail-fast)". collection_quotas
table exists in T1.2 schema, but no handler reads it. Coverage Matrix #6 partially
covered (collection_id scoping IS enforced) but the quota half is silently dropped.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/server/handlers/documents.ts`
- **Plan reference:** ADR D6 (Quota check before SHA256 compute)
- **Evidence:**

  grep -rn "collection_quotas\|quota" packages/api/src/ → 0 hits
  Plan L144 (ADR D6 Consequences): "Middleware enforces tenant scope on every collection-touching
  query. Quota check before SHA256 compute (cheap fail-fast)."

- **Recommended action:** Add backlog slug r4-api-collection-quotas-enforcement OR amend ADR D6 with explicit
deferral. The schema table is now schema dead-weight until the consumer ships.


### F-xval-4: token-bucket.ts has 5/5 unit tests PASS but ZERO non-test callers. Plan Coverage Matrix
#5 declares "T2.2 token-bucket lib + worker consume before embedder". Because worker
uses placeholder executeStage (deferred to r4-api-worker-pipeline-wiring per T4.3
commit body), the bucket is currently unused infrastructure.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/server/lib/token-bucket.ts`
- **Plan reference:** Coverage Matrix
- **Evidence:**

  grep -rn "createTokenBucket\|tokenBucket" packages/api/src/ | grep -v .test.ts
  → only the export in token-bucket.ts itself; no consumer.
  T4.3 commit body acknowledges placeholder executeStage but does not flag that the
  token-bucket is therefore orphan.

- **Recommended action:** Acceptable to ship as-is IF the orphan status is explicitly logged in the deferred-backlog
audit (r4-api-worker-pipeline-wiring must declare it consumes the bucket). Otherwise
review pillar (a) static caller is technically failing for createTokenBucket.


### F-xval-5: Plan was bumped v1.2 → v1.3 at SHA 3c77226 AFTER /implement halt-loop scaffold (SHA 896ddc9).
Per cross-validation.md Step G literal reading, this is plan drift. The drift is HONESTLY
MOTIVATED (pg-boss engine block during iter 2) and DOCUMENTED in the plan v1.3 head
paragraph + commit b02258e "T1.1 BLOCKED".


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `.claude/knowledge-base/plans/r4-api-documents-plan.md (drift)`
- **Plan reference:** cross-validation.md Step G
- **Evidence:**

  git log main..HEAD --pretty=format:'%h %ci %s' -- .claude/knowledge-base/plans/r4-api-documents-plan.md
  → 3c77226 2026-06-05 19:12:54 (v1.2→v1.3 bump) is AFTER 896ddc9 2026-06-05 18:58:52 (halt-loop scaffold).
  The v1.3 bump preceded all code-bearing commits (first was eb11ebe T1.1 at 19:38:50).

- **Recommended action:** Accept as LOW-impact drift. The deliberate revision-before-code pattern is honest and
preserves audit trail integrity. Consider amending cycle-review.md Step G to allow
revision-during-blocking-stop-condition explicitly so future cycles do not need to
flag this pattern.


### F-pipe-2: `setupWorker` correctly wraps the single-job handler in a batch adapter
`async (jobs) => { for (const job of jobs) await deps.handler(...) }` — this
matches pg-boss v10 work() semantics (handler receives Job<T>[]).
HOWEVER, the for-of loop runs jobs SEQUENTIALLY within a batch; if the
pg-boss default `batchSize` is increased later (e.g., via WorkOptions in a
future slice), throughput per worker stays serial. This is consistent with
single-worker MVP cap (EC-4) so NOT a defect today. Risk surfaces when the
r4-api-worker-horizontal-scale slice ships: if that slice also bumps
batchSize without revisiting this wrapper, the token-bucket inside
executeStage (when wired) will serialize anyway, leaving the boss-level
batching as pure overhead.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 123-130
- **Plan reference:** ADR D1 + ADR D2 / pg-boss v10 batch-handler contract
- **Domain anchor:** pg-boss v10 work() handler shape — handler receives Job<T>[]
- **Evidence:**

  packages/api/src/worker.ts:121-130
  ```ts
  export async function setupWorker(deps: SetupWorkerDeps): Promise<void> {
    await deps.queue.start();
    await deps.queue.work<{ doc_id: string }>(
      JOB_NAMES.INGEST_DOCUMENT,
      async (jobs) => {
        for (const job of jobs) {
          await deps.handler({ id: job.id, data: job.data });
        }
      },
    );
  ```
  Worker test at worker.test.ts:84-91 pins sequential-in-order semantics.

- **Recommended action:** Add an inline comment near the for-of loop noting that "intra-batch
execution is intentionally sequential — token-bucket backpressure (T2.2)
and per-stage status re-fetch (EC-3) assume one doc at a time per worker".
When r4-api-worker-horizontal-scale ships, audit this loop for whether
batched concurrency is desirable.


### F-pipe-5: The handler's per-stage status re-fetch (worker.ts:95-98) is the
correct mitigation for EC-3, but it's NOT a true serializable
coordination — there's a TOCTOU window between `docsRepo.get(docId)`
(line 95) and `executeStage(stage, doc)` (line 99) + the subsequent
`checkpointsRepo.writeCheckpoint(...)` (line 100). A DELETE arriving
between those calls runs the cascade FIRST (because the documents-
store-pg `update(..., {status: 'deleting'})` only locks documents.id
for the update tx, not for the duration of executeStage), and the
worker then writes a checkpoint for a row that no longer exists.
Today the checkpoint INSERT will fail with 23503 (foreign key) — but
the failure becomes a job DLQ entry without any user-visible signal.
Operator sees "ingest_document failed" in pg-boss DLQ days later
with no document to correlate.

A stronger pattern: have executeStage hold a SELECT FOR UPDATE on
the documents row for the duration of the stage. This is what the
blueprint's r2r citation actually does (.claude/knowledge-base/references
r2r path noted in plan v1.3 ADR D1). The worker does NOT do this today.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 84-104
- **Plan reference:** EC-3 absorbed — DELETE coordinates with in-flight job
- **Domain anchor:** TOCTOU window between docsRepo.get and docsRepo.update / executeStage
- **Evidence:**

  packages/api/src/worker.ts:94-101
  ```ts
  for (const stage of STAGES) {
    const doc = await deps.docsRepo.get(docId);
    if (doc === undefined) return;
    if (doc.status === 'deleting') return; // EC-3 mid-stage abort
    if (isTerminal(doc.status)) return;
    const outputRef = await deps.executeStage(stage, doc);
    await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
  }
  ```
  Repo `get` at packages/api/src/server/store/documents-store-pg.ts:106-110 is a
  plain SELECT (no FOR UPDATE). Repo `update` at line 124-162 uses FOR UPDATE
  but only for the UPDATE tx itself — the lock is released before
  executeStage starts.

- **Recommended action:** Two options at acceptable complexity:

Option A (correct + costly): wrap each stage in a SELECT FOR UPDATE tx
that spans the executeStage call. Real `pipeline.ingest` will hold a
Postgres connection for the full stage duration (seconds for embedding,
potentially minutes for storing). Connection pool tuning required.

Option B (pragmatic): keep current architecture; add a try/catch around
`checkpointsRepo.writeCheckpoint` that detects the 23503 foreign-key
violation (use `isForeignKeyViolation` already exported from pg-errors.ts)
and emits a structured warn log "checkpoint write after delete — race
benign". Then update the per-stage abort to ALSO check before
`writeCheckpoint` runs (a second `docsRepo.get` between executeStage
return and checkpoint write — adds one round-trip per stage).

Today's behavior is NOT data corruption — the CASCADE cleans up the
checkpoints row when documents row goes — but it IS a silent DLQ
noise generator. Document as Accepted Risk if option B is rejected.


### F-pipe-8: The factory builds `const buckets = new Map<string, BucketState>()`
with a TODO(EC-LRU) comment but no actual bound. The plan said
"in-process LRU-backed Map" (plan ADR D5) — the implementation is
regular Map. The TODO's premise is "YAGNI for current key
cardinality (<= 10 distinct (provider, model) tuples per worker
process)". This is correct for the MVP single-worker scenario:
OpenAI's embedding models are few; even with all OpenAI + Anthropic
+ future providers, key cardinality stays bounded.

Risk surfaces if the key scheme is widened to include user/tenant
identifiers (a future evolution that's not unreasonable for
per-tenant rate limiting — see backlog
r4-api-worker-horizontal-scale). At that point cardinality is
unbounded and the Map is a leak.

Today's MVP behavior is fine. The contract is mis-stated: plan
said LRU; impl says "TODO LRU". The mismatch is a documentation
problem more than a code problem.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/token-bucket.ts` line 42-45
- **Plan reference:** ADR D5 — token-bucket backpressure / EC-4 single-worker cap
- **Domain anchor:** Per-key Map memory growth without LRU eviction
- **Evidence:**

  packages/api/src/server/lib/token-bucket.ts:42-45
  ```ts
    // TODO(EC-LRU): bound Map size. YAGNI for current key cardinality (<= 10 distinct
    // (provider, model) tuples per worker process). Promote to LRU when key
    // cardinality grows.
    const buckets = new Map<string, BucketState>();
  ```
  Plan ADR D5 at .claude/knowledge-base/plans/r4-api-documents-plan.md:126:
  "NEW packages/api/src/server/lib/token-bucket.ts — in-process LRU-backed
  Map<key, {tokens, lastRefill}>".

- **Recommended action:** Two options:
(a) Reconcile by editing the plan ADR D5 to say "in-process Map
    (LRU promotion deferred per Rule 11 YAGNI — current key
    cardinality bounded by (provider, model) tuples)". This makes
    the plan honest about the MVP state. Lowest-cost fix.
(b) Implement a tiny LRU (~10 lines using a `Map` insertion-order
    property — when size > N, delete the first key). The
    `lru-cache` library is OVERKILL for this use case (Rule 9
    exception (c)). Pin a small max via factory option:
    `createTokenBucket({ratePerMinute, burst, maxKeys=64})`.
    Adds 4 LoC.

Recommend (a) for this slice + log (b) in backlog. Production
memory-leak risk is genuine but bounded by current key scheme.


### F-pipe-10: `docker-compose.yaml:95-97` declares `deploy: replicas: 1` for the
worker service with a strong comment explaining EC-4 + ADR D5.
However, `deploy.*` keys are ONLY honored by Docker Swarm (docker
stack deploy); for plain `docker compose up`, they are silently
ignored. The comment correctly acknowledges this: "deploy.replicas:
1 is honored by Docker Swarm. For plain `docker compose up`,
replicas is advisory — operator MUST NOT invoke `docker compose
up --scale worker=N>1`".

Operator-experience reality check: in dev / staging / quick-and-
dirty production setups, plain compose is the dominant deployment.
The enforcement therefore relies on (a) operator reading the
comment, AND (b) operator not invoking `--scale`. There's no
RUNTIME guard inside worker.ts. A team member spinning up a 2nd
worker for "more throughput" gets silent OpenAI 429 storms.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `docker-compose.yaml` line 95-97
- **Plan reference:** EC-4 absorbed — single-worker MVP cap / Accepted Risk
- **Domain anchor:** replicas:1 enforcement — Swarm-only, advisory in plain compose
- **Evidence:**

  docker-compose.yaml:78-99
  ```yaml
    # EC-4 absorbed (ADR D5 — SINGLE-WORKER MVP CAP):
    #   The in-process token-bucket backpressure helper (T2.2) is per-process.
    #   Running multiple worker replicas would give each its OWN independent
    #   bucket → collectively exceed the OpenAI ceiling → 429 storms.
    ...
    worker:
      ...
      deploy:
        replicas: 1
        # EC-4 + ADR D5 — see comment block above. Operator MUST NOT scale.
  ```
  Worker source has no runtime singleton enforcement.

- **Recommended action:** Optional runtime guard: at worker boot, acquire a Postgres advisory
lock via `pg_try_advisory_lock(NAMED_LOCK_ID)`. If the lock is
already held by another worker process, log "another worker is
already running; refusing to start" and exit 1. ~10 LoC + uses
existing pg.Pool (no new dep). The lock is auto-released on
process exit/connection close.

Alternative (simpler): env-gated assertion. require the env var
`THEORAG_WORKER_SINGLETON_ACK=true` to boot. Operators copying
env between hosts will fail-fast.

Either fix elevates the MUST-NOT to an enforceable contract.


### F-pipe-13: Plan v1.3 EC-15 says: "ONLY parsing-stage failures (pre-embed; zero
cost incurred) may use retryLimit: 1 with exponential backoff for
transient parser issues (e.g., unpdf hiccup)". The implementation
DEFERS this to the `r4-api-parsing-retry-once-only` backlog slice
with the rationale: "pg-boss retryLimit is whole-job not per-stage
in v10".

The technical premise is correct. pg-boss v10 retryLimit applies
to the entire job execution; you cannot retry the parsing stage
alone without (a) issuing a second job-name like `parse_document`
that, on success, enqueues the original `ingest_document`, OR
(b) implementing retry-on-throw inside the worker handler for the
parsing branch only. Both add cognitive complexity.

Operator-experience cost of NO retry: every transient parsing
hiccup (unpdf timeout, malformed PDF edge case, intermittent file
I/O on /url source) forces a manual POST /retry. With dogfood s002
(single-file TXT happy path) this never fires. But once users
ingest real-world PDFs at scale, the failure rate is non-zero —
industry baseline 0.5-2% for unpdf-like libs.

Implementation complexity of EC-15 (option b — in-worker retry):
~15 LoC + 2 unit tests in worker.ts. NOT high. The deferral is
defensible per Rule 11 YAGNI when paired with the placeholder
executeStage (which can't actually fail in interesting ways) —
but becomes shippability-questionable the moment
`r4-api-worker-pipeline-wiring` lands and real PDFs hit the
parsing stage.

Conclusion: deferral is JUSTIFIED for THIS slice (no real
pipeline yet → no real parsing failures to retry) but should be
a HARD BLOCKER for the pipeline-wiring slice. The plan should
surface this dependency explicitly.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 14-21
- **Plan reference:** EC-15 absorbed (DOCUMENT) — retry policy
- **Domain anchor:** Backlog deferral justification — operator-experience cost vs implementation complexity
- **Evidence:**

  packages/api/src/worker.ts:14-21
  ```ts
   * EC-15 absorbed (BASE policy): ingest jobs are SENT with `retryLimit: 0`
   * via the producer at T4.2 (see `INGEST_SEND_OPTIONS` in queue.ts). In
   * pg-boss v10 `retryLimit` is a SendOption (producer side), NOT a
   * WorkOption (consumer side here). Failures land in pg-boss DLQ; the
   * operator triggers a NEW job via POST /v1/documents/:id/retry (which
   * honors per-stage checkpoints from T3.3 to skip already-completed
   * work). The "parsing-stage-only retry-1" nuance from EC-15's permissive
   * clause is DEFERRED to the `r4-api-parsing-retry-once-only` backlog
   * slice — pg-boss retryLimit applies to the whole job, not per-stage.
  ```
  But POST /v1/documents/:id/retry is itself deferred (handlers/documents.ts:12-14).
  Both deferrals chain — operator currently has NO retry path at all.

- **Recommended action:** Update the plan's "Accepted Risks" + backlog section to make explicit:
"Risk N — Retry path entirely absent in MVP". When the pipeline-wiring
slice lands AND the retry-endpoint slice lands, ensure EC-15
retry-1-for-parsing is a HARD PRE-REQUISITE before status='production-ready'
claim (dogfood golden rule § 3 territory). For THIS slice, the
deferral is acceptable because the placeholder executeStage can't
fail in interesting ways. Add an inline comment near the placeholder
`executeStage` (worker.ts:189-192) noting "RETRY POLICY GAP — see
F-pipe-13 in review; resolve before pipeline-wiring lands".


### F-db-3: The PATCH path uses `SELECT FOR UPDATE` + `_validateStateTransition`
check. This is correct for the PATCH-vs-PATCH race but does NOT
coordinate with the WORKER's update path. The worker (worker.ts:91,
worker.ts:103) calls `docsRepo.update` without holding any
application-level lock — it relies on the SELECT FOR UPDATE inside
the repository's `update` method (which is per-transaction, so
yes, locking IS happening — good). However, the worker's read at
worker.ts:95 (`docsRepo.get(docId)`) is a non-locking read, then
`executeStage` runs (potentially seconds — embedding round-trips),
then `writeCheckpoint` INSERTs. During that window, a PATCH could
land changing status. The worker doesn't re-check status before
the checkpoint INSERT or the terminal `update` to `ready`. This
means a PATCH that lands during the embedding stage could be
silently overwritten when the worker rolls the row to `ready`.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/api/src/server/store/documents-store-pg.ts` line 124
- **Plan reference:** SELECT FOR UPDATE pattern from R4.1.2 T1.2
- **Domain anchor:** lost-update prevention vs status-aware path coverage
- **Evidence:**

  worker.ts:94-103:
    for (const stage of STAGES) {
      const doc = await deps.docsRepo.get(docId);  // non-locking
      ...
      await deps.executeStage(stage, doc);          // seconds
      await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
    }
    await deps.docsRepo.update(docId, { status: 'ready' });
  
  documents-store-pg.ts:124-161 (PATCH path):
    return db.transaction(async (tx) => {
      const existing = await tx.select()...for('update').limit(1);
      ...
      const [updated] = await tx.update(documents).set({...})...;
    });

- **Recommended action:** The worker's terminal status update should be SAFE — either:
(a) Check current status before the update and skip if terminal
    (mirrors the per-stage check pattern already in worker.ts:96-98),
    OR
(b) Treat the validation error as expected (try/catch + info-log
    rather than letting it propagate).
Option (a) is structurally cleaner — the pattern is already
established at worker.ts:96-98 (`if (isTerminal(doc.status))
return`). Apply the same gate at the terminal `update` to ready.


### F-db-4: `pg-errors.ts` has NO test file — there is no `pg-errors.test.ts` in
packages/api/src/server/lib/. The DrizzleQueryError.cause unwrap
chain (depth 5, while loop) is exercised only INDIRECTLY via the
integration test "EC-2 race: concurrent POST x5 same content"
(documents-pg.integration.test.ts:142). The contract test at
documents.contract.test.ts:243 stubs the error as
`Object.assign(new Error(...), {code:'23505'})` — that's a RAW pg
error shape (no Drizzle wrapper). Therefore the unit-test pyramid
has a GAP at the unwrap-through-DrizzleQueryError layer.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/api/src/server/lib/pg-errors.ts` line 14
- **Plan reference:** EC-2 absorbed (race recovery via 23505 partial unique idx)
- **Domain anchor:** error introspection contract through Drizzle wrapping
- **Evidence:**

  $ ls packages/api/src/server/lib/ | grep pg-errors
  pg-errors.ts          # no .test.ts sibling
  
  pg-errors.ts:32-51 (unwrap loop, depth 5):
    function unwrapPgError(err: unknown): PgError | undefined {
      let cursor: unknown = err;
      let depth = 0;
      while (cursor !== null && cursor !== undefined && depth < 5) {
        if (typeof cursor === 'object' && hasCode(cursor)) return cursor;
        if (typeof cursor === 'object' && hasCause(cursor)) {
          cursor = cursor.cause;
        } else return undefined;
        depth += 1;
      }
      return undefined;
    }
  
  Drizzle wraps SINGLE-LEVEL per node_modules/drizzle-orm/errors.d.ts:9-14:
    export declare class DrizzleQueryError extends Error {
      query: string; params: any[]; cause?: Error | undefined;
    }
  
  documents.contract.test.ts:265-271 (raw pg error, NOT wrapped):
    const pgError = Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint: 'documents_collection_sha256_unique',
    });

- **Recommended action:** Add packages/api/src/server/lib/pg-errors.test.ts with:
 - test_unwrapPgError_returns_raw_pg_error_when_top_level
 - test_unwrapPgError_unwraps_single_DrizzleQueryError_wrapper
   (instantiate the real DrizzleQueryError from drizzle-orm/errors)
 - test_unwrapPgError_handles_arbitrary_3_level_cause_chain
 - test_unwrapPgError_returns_undefined_at_depth_5_cap
 - test_isUniqueViolation_filters_by_constraint_name
~6 unit tests, 5min to write. The conservative depth-5 cap is
fine as long as it's PINNED by test so anyone changing it has to
justify in PR.


### F-db-5: The `sha256_hash text NOT NULL DEFAULT ''` sentinel pattern works
for the cited reason (R1.5 ingest path doesn't supply the column;
sentinel sidesteps the NOT NULL constraint). But the comment at
schema.ts:88-93 admits the consequence: legacy R1.5 rows
"can never be deduplicated" (paraphrasing). This is correct AND
it means there's a permanent production-data class that bypasses
EC-2 race recovery semantics. The backlog slice
`r4-api-sha256-backfill` is named but no detail is captured.
Concretely: if R1.5 ingests doc_A with sha256_hash='' and a
separate caller posts the SAME content via T4.2 with the real
hex digest, T4.2 will create doc_B (sentinel-excluded from the
partial idx), and the user has two documents with the same
content but different ids — silently violating the idempotency
contract for users who mix old and new paths.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/rag/src/vectorstore/schema.ts` line 95
- **Plan reference:** ADR D7 + iter 5 implementation log (sentinel default rationale)
- **Domain anchor:** backward-compat sentinel pattern + dedupe semantics
- **Evidence:**

  schema.ts:95:
    sha256_hash: text('sha256_hash').notNull().default(''),
  
  schema.ts:88-93 (docstring acknowledges the gap):
    "SENTINEL DEFAULT '' exists for backward compatibility ...
     Partial unique idx filter `WHERE sha256_hash != ''` excludes
     the sentinel from dedupe so multiple R1.5 pre-T2.1 inserts
     in the same collection do NOT collide.
     Real-hash backfill of legacy rows deferred to
     `r4-api-sha256-backfill` backlog slice"
  
  No backlog file exists at:
    $ find .claude/knowledge-base -name 'r4-api-sha256-backfill*'
    (empty)

- **Recommended action:** 1. Write up `r4-api-sha256-backfill` (or `r4-api-sha256-legacy-rows`)
   as a one-paragraph entry in backlog.md or a stub plan with the
   constraint "raw input was not retained by R1.5; SHA256 of
   concatenated chunks ≠ SHA256 of raw input".
2. Add a documented WARNING to CHANGELOG `[Unreleased] § Changed`:
   "Documents created via R1.5 ingest path (pre-r4-api-documents)
    do not participate in SHA256 content-hash dedupe — POST
    /v1/documents/raw with the same content will create a new row."
3. Surface the limitation in the public OpenAPI doc OR in the
   README's documents section. Otherwise users will report it
   as a bug.


### F-dom-6: `isUniqueViolation(err, SHA256_IDX_NAME)` is correctly narrow — it
ignores 23505 fired by `documents_collection_external_id_unique` or
`documents_collection_idempotency_unique` (schema.ts:127). When a
DIFFERENT idx triggers 23505, the catch block falls through to
`throw err` → Hono propagates to 500. This is the correct
behavior, but: (a) external_id is taken from input.external_id
which T4.2 does NOT pass today, so this is currently unreachable;
(b) `idempotency_key` IS passed from `body.idempotency_key` and
CAN trigger a 23505 on the idempotency_key idx — which the handler
then returns as 500 to the caller. Acceptable degradation, but
the dedupe semantics are inconsistent: caller-supplied
idempotency_key collisions return 500; content-hash collisions
return 200 cached. Two idempotency axes, two outcomes.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 124-149
- **Plan reference:** EC-2 absorbed (race recovery on 23505)
- **Domain anchor:** SQL UNIQUE constraint semantics + Drizzle error propagation
- **Evidence:**

  handlers/documents.ts:134 narrows to SHA256_IDX_NAME only.
  schema.ts:127 declares idempotencyKeyUnique
    ('documents_collection_idempotency_unique') on
    (collection_id, idempotency_key) WHERE idempotency_key IS NOT NULL.
  handlers/documents.ts:168 forwards body.idempotency_key into input.

- **Recommended action:** Either:
(a) Add a second `isUniqueViolation` branch in `createOrReturnCached`
    for `IDEMPOTENCY_IDX_NAME`. Recovery path is the same shape: look
    up the row by (collection_id, idempotency_key) and return 200
    with `X-Idempotent: cached-via-idempotency-key`. Make the dedupe
    contract uniform.
(b) Add a fast-path `checkIdempotencyKey` in the repo (mirror of
    `checkContentHash`) and call it BEFORE attempting insert when
    `idempotency_key !== null`. Eliminates the 23505 path entirely
    for that axis.
(c) Document explicitly in the OpenAPI / handler comment that
    idempotency_key collisions return 409 (not 500) and adjust the
    error mapping. Less ergonomic but acceptable.
Recommended: (b) — fail-fast is simpler and avoids the inconsistent
verdict shapes.


### F-dom-7: DELETE handler reads doc via repository.get(id) (plain SELECT, no
lock), then calls update({status:'deleting'}) (uses SELECT FOR
UPDATE in T3.2), then delete() (plain DELETE). Two concurrent
DELETE requests both pass the get(id) check, both invoke update,
both invoke delete. The state machine forbids re-transition to
deleting (only pending/processing can go to deleting per
ingest-state-machine.ts:52-61) — so the SECOND update throws an
Error('invalid transition deleting -> deleting'), and the handler
has no catch — Hono returns 500. The first DELETE succeeds; the
second client sees 500 instead of 204 or 404.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 239-254
- **Plan reference:** EC-3 absorbed (delete cancel-before-cascade)
- **Domain anchor:** TOCTOU on cascading DELETE — concurrent-DELETE race
- **Evidence:**

  handlers/documents.ts:241  await deps.repository.get(id) — no lock
  handlers/documents.ts:249-251 update(id, {status:'deleting'}) —
    T3.2 update throws on invalid transition (documents-store-pg.ts:143)
  documents-store-pg.ts:128-161 transaction acquires SELECT FOR UPDATE,
    but the throw happens INSIDE the transaction — bubbles up to handler.
  No try/catch in DELETE handler around the update call.

- **Recommended action:** 1. Make the DELETE handler idempotent for the "already deleting"
   case: catch the invalid-transition error and proceed with
   delete() (which will be a no-op or return false on the racing
   second call). Map race-loser to 204 (idempotent DELETE).
2. Better: use a single transaction for the get + status update +
   delete sequence so concurrent DELETEs serialize on the SELECT
   FOR UPDATE. Add `deleteInTransaction` to the repo and call it
   from the handler.
3. Add a regression test:
     test_concurrent_deletes_return_204_not_500
   that issues 5 simultaneous DELETEs against one doc and asserts
   all responses are 204 (or one 204 + four 404; both are valid
   idempotent outcomes — 500 is NOT).


### F-dom-8: The placeholder `executeStage` has no side effects and no cost.
Once the real `pipeline.ingest` fragment wires in
(r4-api-worker-pipeline-wiring backlog slice), the embedding stage
will issue OpenAI API calls that incur cost. EC-3 mid-stage abort
check is BETWEEN stages, NOT between OpenAI batched calls within
a single stage. A DELETE that lands while the embedding stage is
mid-batch will burn cost on the rest of the batch before the next
stage-boundary check sees status='deleting'. Today: cost = $0;
after wiring: variable cost not bounded by user-visible action.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/worker.ts` line 94-105 (real executeStage is deferred)
- **Plan reference:** EC-3 absorbed + EC-15 retry policy
- **Domain anchor:** Cost-control on cancelled work (real-world OpenAI spend)
- **Evidence:**

  worker.ts:94-101 — loop iterates STAGES = [parsing, embedding,
    storing]; cancel check is at the TOP of each stage iteration.
  worker.ts:99 — await deps.executeStage(stage, doc) is opaque;
    no cancellation token passed in.

- **Recommended action:** When the real `executeStage` wires in (separate slice), the
Embedder interface MUST accept an AbortSignal that the worker
can flip when status transitions to 'deleting'. Pattern:
  const controller = new AbortController();
  // poll status every N items; controller.abort() on deleting
  await deps.executeStage(stage, doc, controller.signal);
Track this requirement in the backlog slice
`r4-api-worker-pipeline-wiring` BEFORE that slice ships — once
it lands, retrofitting cancellation through a stable interface
is costly. Add to plan now as a hard requirement on that slice.
Also: the placeholder executeStage returning a marker output_ref
and writing checkpoints means a delete during placeholder
execution still writes to the doc row. FK cascade saves
checkpoints (FK on doc_id) — verified OK.


### F-dom-9: `createOrReturnCached` calls `repository.create(input)` (Postgres
INSERT, autocommit), THEN `enqueueIngestJob(queue, created.id)`
(pg-boss send). If the second call fails (network blip, pg-boss
transient error), the row exists but no job exists → document
stuck in status='pending' forever. Not a security vuln per se,
but a reliability gap that interacts with the cost-of-DoS surface
(attacker spams /raw, half succeed-and-orphan, monitoring fires
on stuck pending count).


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 124-128
- **Plan reference:** T4.2 handler outbox pattern (implicit)
- **Domain anchor:** Outbox pattern / dual-write inconsistency
- **Evidence:**

  handlers/documents.ts:125-128 — repository.create, then
    enqueueIngestJob, with no transaction or compensating action.
  Both pg.Pool and pg-boss share the same DB (per plan ADRs), so a
  single TRANSACTION wrapping both writes is technically feasible
  via pg-boss `sendAfter` / explicit `client.query` path.

- **Recommended action:** Two acceptable patterns:
(a) Outbox: write the doc row + an `outbox_send_ingest` row in the
    SAME transaction. A separate dispatcher polls the outbox and
    forwards to pg-boss. Eventually consistent, robust to crashes.
(b) Transactional enqueue: pg-boss exposes `client` injection for
    sending within an external transaction
    (https://github.com/timgit/pg-boss/blob/master/docs/usage.md).
    Wrap `repository.create` + `boss.send` in a single Drizzle
    transaction using the same `pg.Client`. Atomicity guaranteed.
For the slice-mínimo, (b) is the lowest-cost robust answer. Track
as MEDIUM backlog `r4-api-documents-transactional-enqueue` if not
done now.


### F-dom-10: `new URL(rawUrl)` is WHATWG-compliant and lowercases the protocol
(verified: `new URL('HTTPS://...').protocol === 'https:'`). Good.
However, Node's WHATWG URL parser is more permissive than the
fetch implementations downstream (`undici` is WHATWG-aligned in
Node 20, so no immediate parser-divergence bug). Two residual
concerns:
(1) URL `username`/`password` fields are accepted silently:
    `new URL('http://attacker.com@127.0.0.1/')` parses with
    host=127.0.0.1; the IP check catches it. But
    `new URL('http://127.0.0.1@evil.com/')` parses with
    host=evil.com (the 127.0.0.1 is userinfo) — DNS resolves
    evil.com, which can return a private IP and be caught — OK.
    What is NOT caught: a URL with embedded credentials that leak
    to logs when stored in `documents.source_uri`. Today's row
    stores `safeUrl.toString()` (line 208) which preserves
    userinfo.
(2) URL normalization can produce a different hostname than the
    one ultimately fetched if a custom fetcher is injected
    (deps.fetcher takes a string back). Current production fetcher
    does `fetch(url)` on the stringified URL — same parser, safe.
    But the seam at line 195-201 makes this a future regression
    risk.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/lib/url-safety.ts` line 77-80
- **Plan reference:** EC-1 absorbed
- **Domain anchor:** URL parser quirks across implementations (WHATWG vs RFC 3986)
- **Evidence:**

  url-safety.ts:78 — `url = new URL(rawUrl)` — no userinfo stripping.
  handlers/documents.ts:208 — `source_uri: safeUrl.toString()` —
    userinfo preserved in the stored row.

- **Recommended action:** 1. Strip userinfo before storing source_uri:
     safeUrl.username = ''; safeUrl.password = '';
   BEFORE the `source_uri: safeUrl.toString()` line. Add a test:
     test_post_url_strips_userinfo_from_stored_source_uri
2. Reject URLs with embedded credentials outright (treat as
   operator error / log injection). Add to `assertPublicUrl`:
     if (url.username !== '' || url.password !== '')
       throw new UrlSafetyError('credentials_in_url');
   Stronger guard — fail-fast (Inquebrável Rule 8).
Recommended: (2) — fail-closed is safer than scrubbing.


### F-tests-2: Test theatre — `cleanup: closes shared pool` asserts a type, not behavior

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/tests/integration/documents-pg.integration.test.ts` line 308
- **Plan reference:** n/a (test theatre)
- **Evidence:**

  it('cleanup: closes shared pool', async () => {
    // sentinel; setupCleanDb handles closePool in afterAll
    expect(typeof closePool).toBe('function');
  });

- **Recommended action:** Delete it. afterAll already runs closePool via setupCleanDb.

### F-tests-3: Plan declared TWO EC-3 DELETE tests; only ONE shipped (negative-path not asserted)

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/tests/contract/documents.contract.test.ts` line 403
- **Plan reference:** T4.2 TDD section line 676 — test_delete_on_ready_doc_skips_cancel_path
- **Evidence:**

  Plan T4.2 declared:
    - test_delete_during_in_flight_ingest_cancels_job_first (EC-3 positive)
    - test_delete_on_ready_doc_skips_cancel_path (EC-3 negative)
  Shipped (line 403):
    it('EC-3 DELETE transitions cancellable doc to deleting + cascades')
  The negative branch — DELETE on a ready/failed doc should skip the
  transition-to-deleting step — is NOT explicitly tested. The handler code
  at packages/api/src/server/handlers/documents.ts:249 has
    if (isCancellable(doc.status)) { ... }
  meaning the branch exists but has no asserting test. Also worth noting:
  the positive test does NOT verify queue.cancel was called — the handler's
  EC-3 implementation deliberately defers boss.cancel() (see comment lines
  244-248) and instead relies on worker self-abort via state machine. Plan
  T4.2 EC-3 Deep Dive (plan line 658) explicitly required queue.cancel call
  ordering verification.

- **Recommended action:** Add the negative test:
  it('EC-3 DELETE on ready doc skips transition-to-deleting', ...)
Verify the handler does NOT call repo.update({status:'deleting'}) on a
ready/failed doc. The current single test never proves the negative branch
is reachable without false positives.


### F-tests-5: Two T5.1 scenarios silently dropped — NOT listed in the file-header defer set

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/tests/integration/documents-pg.integration.test.ts` line N/A — missing integration coverage
- **Plan reference:** T5.1 scenario 4 (POST with invalid collection_id) + scenario 2 (POST valid URL)
- **Evidence:**

  Header lines 16-25 lists 5 deferred scenarios (worker pipeline polling,
  PATCH content re-ingest, DELETE cascades chunks/embeddings, POST /retry,
  mode=hi_res 422). It does NOT mention:
    - Scenario 2: "POST url with valid URL → fetched + ingested"
    - Scenario 4: "POST with invalid collection_id (FK violation) → 404 collection_not_found"
  Scenario 4 is covered transitively (contract test 212 with mocked 23503;
  dogfood s002 sub-case 3 with real PG). Scenario 2 is uncovered at integration
  level — only EC-1 SSRF rejection in contract.

- **Recommended action:** EITHER add the missing scenarios (especially #4 — trivial) OR update the
file header to enumerate all 4 dropped scenarios with one-line defer reason
each.


### F-wire-2: `nextStage` is a public export with zero production callers. The worker
hard-codes the STAGES array (`const STAGES: readonly IngestStage[] = ['parsing', 'embedding', 'storing']`)
instead of iterating via nextStage. It's only used by its own unit test.


- **Found by:** review-r4-api-documents-wiring
- **File:** `packages/api/src/server/lib/ingest-state-machine.ts` line nextStage export
- **Plan reference:** T2.4 § Acceptance + plan TDD `test_nextStage_progression_through_internal_steps`
- **Evidence:**

  grep -rl '\bnextStage\b' packages/api/src/ --exclude='*test*'
    → ONLY packages/api/src/server/lib/ingest-state-machine.ts (self)
  packages/api/src/worker.ts:57 uses const STAGES instead of nextStage

- **Recommended action:** Either (1) refactor worker.ts to iterate via nextStage so the symbol
has a production caller, OR (2) mark nextStage with an internal-helper
convention (`_nextStage`) + ADR documenting that the state-machine
reasoning is internally encoded by callers using STAGES const.
Lower-severity than F-wire-1 because the worker's STAGES const IS the
production encoding of stage ordering — nextStage is genuinely dead
and removing it would lose nothing.


### F-wire-4: The Goal metric on line 13 of the plan promises "raw SELECT
documents+chunks+embeddings counts > 0" but the worker's placeholder
executeStage writes only marker checkpoints — never chunks, never
embeddings, never OpenAI cost. The s002 dogfood scenario explicitly
documents this (`expected.md:43-44` — "this scenario does not call
OpenAI (the placeholder executeStage returns a marker output_ref
without touching the embedder)") and the Global DoD line 806
(`openai_cost_usd > 0` in evidence) cannot be honored as-is. This is
a SCOPE drift from the Goal but the implementation log shows T5.2
marked DOGFOOD_PASS regardless. Functionally, the worker's
createPostgresCheckpointsRepository wiring is DEAD against real
pipeline output until backlog `r4-api-worker-pipeline-wiring` lands.


- **Found by:** review-r4-api-documents-wiring
- **File:** `packages/api/src/worker.ts` line 185-192 (placeholder executeStage)
- **Plan reference:** T4.1 EC-15 + Goal metric `raw SELECT documents+chunks+embeddings counts > 0`
- **Evidence:**

  Plan v1.3 Goal (line 13): "POST raw TXT → poll until status=ready ≤ 30s
  → raw SELECT documents+chunks+embeddings counts > 0"
  Plan Global DoD line 806: "openai_cost_usd > 0 in evidence (first slice
  with real OpenAI cost)"
  packages/api/src/worker.ts:185-192 — placeholder executeStage returns
  marker URL without invoking pipeline.ingest.
  Worker code self-documents (worker.ts:146-151) that real pipeline.ingest
  wiring is "out of scope for r4-api-documents MVP".

- **Recommended action:** Surface the scope reduction explicitly in the cycle-review consolidated
report. The Goal metric was renegotiated mid-implementation (from "full
ingest happy-path with chunks+embeddings > 0" to "POST raw creates
pending doc + 200 cached on duplicate + 404 on missing collection").
This renegotiation is documented in s002 expected.md and the worker.ts
header, but it is NOT reflected in plan v1.3 Goal line 13. Recommend
one of:
(1) Plan amendment v1.4 that renegotiates the Goal metric to match
    shipped scope (plus a new pending Goal metric in
    `r4-api-worker-pipeline-wiring`); OR
(2) Mark the original Goal metric as NOT_MET in cycle-review verdict
    + open the backlog slice immediately as v1.0 blocker.



## LOW findings (24)

### F-arch-11: collection_quotas table defined in lib schema but never consumed — D6 quota enforcement claimed for this slice ("Enforced at create-time handler-side") is unimplemented; schema cruft accumulates

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/rag/src/vectorstore/schema.ts` line 164-173
- **Plan reference:** ADR D6 + T1.2 + Coverage Matrix row 6
- **Evidence:**

  // packages/rag/src/vectorstore/schema.ts:164-173
  export const collection_quotas = pgTable('collection_quotas', {
    collection_id: text('collection_id').primaryKey()...
    monthly_doc_count_limit: integer('monthly_doc_count_limit'),
    ...
  });
  
  $ grep -rn "collection_quotas\|monthly_doc_count_limit" packages/api/src/ \
      --include="*.ts"
  (no results)
  
  Plan ADR D6 (line 138-140):
  "Per-collection quotas table NEW: collection_quotas(...). Enforced at
   create-time (handler-side) NOT after."
  
  Handler in T4.2 does NOT call any quota check. The table will be created
  empty on `db:push` and stay empty until the deferred backlog slice
  lands. Lib schema additions for a feature not implemented in the same
  slice should land in the lib slice that needs them (Unbreakable Rule 11
  YAGNI applied to schema).

- **Recommended action:** Move `collection_quotas` table out of the lib schema into the future
slice that implements quota enforcement (e.g., `r4-api-quota-enforcement`),
OR add a TODO + ADR justifying its presence today. Avoid schema-ahead-of-
consumer accumulation in @usetheo/rag.


### F-arch-12: Boot block at worker.ts:152 lacks unit-test coverage and uses the same fragile `import.meta.url === \`file://${process.argv[1]}\`` idiom as server.ts — vulnerable to symlinks / pnpm exec / tsx loader path normalization

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/worker.ts` line 152, 173-180
- **Plan reference:** rules/architecture.md § Module hygiene + worker.test.ts coverage
- **Evidence:**

  // packages/api/src/worker.ts:152
  if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  
  Same idiom in server.ts:73. Both fail when process.argv[1] is a symlink
  (e.g., pnpm shim) or when tsx normalizes paths differently than file://
  protocol. Worker boot block (lines 152-208) is excluded from unit tests
  per worker.test.ts:5 ("Signal-trap testing lives in T2.6 ..."), so the
  module entrypoint is unverified.
  
  Composition-root code that auto-detects entry-point invocation should
  either (a) use a documented pattern (e.g., `import.meta.main` once it
  lands in Node), or (b) live in a separate file like worker-bin.ts
  that has no `if` guard.

- **Recommended action:** Refactor: introduce packages/api/src/worker-bin.ts (or rename
composition root path) that just calls a `bootWorker()` function
defined in worker.ts. Tests can then unit-test `bootWorker` directly
without import-side-effect issues.


### F-arch-13: Drizzle error unwrap chain hardcodes max depth 5 — sensible default but no test pins the depth or covers post-Drizzle-upgrade wrapping changes

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/lib/pg-errors.ts` line 28-51
- **Plan reference:** T4.2 EC-2 absorbed + Drizzle internals
- **Evidence:**

  // packages/api/src/server/lib/pg-errors.ts:39-50
  function unwrapPgError(err: unknown): PgError | undefined {
    let cursor: unknown = err;
    let depth = 0;
    while (cursor !== null && cursor !== undefined && depth < 5) {
      if (typeof cursor === 'object' && hasCode(cursor)) {
        return cursor;
      }
      if (typeof cursor === 'object' && hasCause(cursor)) {
        cursor = cursor.cause;
      } else {
        return undefined;
      }
      depth += 1;
    }
    return undefined;
  }
  
  Drizzle 0.31 currently wraps with `DrizzleQueryError.cause = pgError`
  (depth 2 in production path). Depth 5 is conservative but arbitrary.
  No assertion in pg-errors.test.ts covers the cap (search for "depth" or
  "max depth" turns up nothing). When Drizzle 0.32+ deepens the chain
  (precedent: 0.29→0.30 added DrizzleError between), EC-2 race-recovery
  silently degrades to 500 errors instead of 200 X-Idempotent.

- **Recommended action:** Either (a) raise depth to a more generous cap (e.g., 10) and add a
regression test that asserts the cap, OR (b) drop the cap and rely on
cycle detection (Set of seen objects). Document the depth choice in
pg-errors.ts source comments with the Drizzle version that motivated it.


### F-arch-14: API package directly imports Drizzle tables from lib via './vectorstore' export — lib's persistence schema is now a public contract; coupling api implementations to lib internals

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/rag/src/vectorstore/schema.ts ↔ packages/api/src/server/store/` line documents-store-pg.ts:26 imports {documents, type DocumentRow} from '@usetheo/rag/vectorstore'
- **Plan reference:** rules/architecture.md § DIP + ADR D7
- **Evidence:**

  // packages/rag/package.json (new export from this slice)
  "./vectorstore": {
    "types": "./src/vectorstore/index.ts",
    "default": "./src/vectorstore/index.ts"
  }
  
  // packages/api/src/server/store/documents-store-pg.ts:26
  import { documents, type DocumentRow } from '@usetheo/rag/vectorstore';
  
  // packages/api/src/server/store/checkpoints-store-pg.ts:20
  import { document_checkpoints, type DocumentCheckpointRow } from '@usetheo/rag/vectorstore';
  
  Per architecture.md § 2 DIP: "domain defines the interface; adapter
  implements". Here lib exposes its Drizzle table definitions as a
  public boundary, and api adapts to them. ADR D7 made this an explicit
  decision so flagging as LOW, but worth noting:
  - Lib bumping a column type now breaks api typecheck across the workspace.
  - Lib is no longer "stateless" in the sense of "infrastructure-free" —
    it now exports Drizzle schema metadata that downstream consumers depend
    on at compile time.

- **Recommended action:** Document the coupling in a follow-up ADR specifying which schema columns
are "public contract" (covered by semver, breaking changes require lib
major bump) vs "internal" (lib can mutate freely). Without this, api
slices will silently break on lib refactors.


### F-xval-6: api defines 5-state DocumentStatus (pending|processing|ready|failed|deleting). Lib
`packages/rag/src/core/document/document-status.ts` still 4-state (no deleting).
T2.4 commit body flags this as "Followup tracked (NOT absorbed in T2.4 scope per
SEPA CRITICAL #2): lib DocumentStatusSchema in packages/rag still 4-state; api 5-state
divergence intentional. Reconcile via (a) extend lib enum, OR (b) explicit ADR for
permanent api-only deleting semantics." No backlog slug filed.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/server/lib/ingest-state-machine.ts`
- **Plan reference:** T2.4 deleting state + downstream lib divergence
- **Evidence:**

  grep -n "deleting" packages/rag/src/core/document/document-status.ts → check needed
  T2.4 commit body lines 41-44 explicitly call out the divergence as Followup.

- **Recommended action:** File backlog slug r4-document-status-lib-api-reconcile (option (b) is cheaper —
the api-only deleting reflects HTTP cancellation semantics that may not belong in
the lib).


### F-xval-7: Plan Goal declared "3 sub-cases" for s002. T5.2 delivered 4 sub-cases (over-delivery,
acceptable). Sub-case 4 (persistence_roundtrip_pg) is env-gated but does NOT exercise
the full ingest happy-path (no chunks + embeddings counts > 0 — because executeStage
is placeholder). The Goal SMART criterion "raw SELECT documents+chunks+embeddings
counts > 0" is NOT observable; sub-case 4 only confirms documents row reached DB,
not the downstream cascade.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts`
- **Plan reference:** Goal SMART metric (3 sub-cases)
- **Evidence:**

  Plan Goal line 13: "raw SELECT documents+chunks+embeddings counts > 0"
  T5.2 sub-case 4: only verifies documents row insertion; chunks + embeddings not asserted.
  T5.2 expected.md documents this in "deferred work" section.

- **Recommended action:** Acceptable IF backlog r4-api-worker-pipeline-wiring is committed to delivering the
chunks/embeddings observable path. Confirm the backlog slug exists in roadmap before
merge.


### F-xval-8: Plan T4.2 line 659-660 specifies: "boss.cancel(jobId) — pg-boss native API — returns
once job is moved to 'cancelled' state". T4.2 commit body declares "boss.cancel(jobId)
OPTIMIZATION DEFERRED to backlog r4-api-documents-delete-cancel-optimization (job_id
not yet tracked in slice-mínimo Document shape)". Correctness is preserved via worker
self-abort on status='deleting', BUT the FK race window (in-flight job continues until
it next checks status, then aborts) is wider than the plan envisioned.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `packages/api/src/server/handlers/documents.ts (DELETE handler)`
- **Plan reference:** EC-3 absorbed (boss.cancel optimization)
- **Evidence:**

  grep -n "boss.cancel\|queue.cancel" packages/api/src/server/handlers/documents.ts → 0 hits
  Plan L659: "await queue.cancel(doc.internal.job_id)" — declared but not implemented.
  T4.2 commit body acknowledges deferral + backlog slug r4-api-documents-delete-cancel-optimization.

- **Recommended action:** Accept the deferral — correctness IS preserved by worker self-abort. Confirm backlog
r4-api-documents-delete-cancel-optimization captures the FK race tightening as
acceptance criterion when it ships.


### F-xval-9: Plan L257 cites idx name `documents_sha256_hash_unique` in T0.2 VERIFY command.
Plan L636 (T4.2 EC-2 race recovery) cites `documents_collection_sha256_unique`.
Implementation adopted T4.2's load-bearing name (correct choice). Plan L257
remains a typo and should be corrected if plan is ever re-used as a reference.


- **Found by:** review-r4-api-documents-cross-validation
- **File:** `.claude/knowledge-base/plans/r4-api-documents-plan.md (L257)`
- **Plan reference:** T0.2 VERIFY idx name typo
- **Evidence:**

  grep -n "documents_sha256_hash_unique\|documents_collection_sha256_unique" plan.md
  L257 typo + L636 + L871 use correct name.
  T1.2 commit body explicitly logs this as plan defect #2.

- **Recommended action:** Patch plan L257 in a docs(plan) commit before archiving to plans/completed/.
Cosmetic but the load-bearing nature warrants the correction for posterity.


### F-pipe-1: INGEST_SEND_OPTIONS = { retryLimit: 0 } is CORRECTLY placed for pg-boss v10
semantics — `retryLimit` is a SendOption (set at boss.send) per the v10 API
and the export name (`INGEST_SEND_OPTIONS`) honours that distinction. Usage
at packages/api/src/server/handlers/documents.ts:108 invokes
`queue.send(JOB_NAMES.INGEST_DOCUMENT, { doc_id: docId }, INGEST_SEND_OPTIONS)`
— the third positional arg is `SendOptions` in v10, so the wire is correct.
Counterpart at worker.ts:123-130 calls `queue.work(name, handler)` with NO
WorkOptions object — also correct (no retryLimit at consumer side).


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/queue.ts` line 45-47
- **Plan reference:** ADR D1 — pg-boss v10.4.2 / EC-15 retry policy
- **Domain anchor:** pg-boss v10 API — SendOption.retryLimit (producer side) vs WorkOption (consumer side)
- **Evidence:**

  packages/api/src/server/lib/queue.ts:45-47
  ```ts
  export const INGEST_SEND_OPTIONS: Readonly<{ retryLimit: number }> = Object.freeze({
    retryLimit: 0,
  });
  ```
  packages/api/src/server/handlers/documents.ts:107-109
  ```ts
  async function enqueueIngestJob(queue: PgBoss, docId: string): Promise<void> {
    await queue.send(JOB_NAMES.INGEST_DOCUMENT, { doc_id: docId }, INGEST_SEND_OPTIONS);
  }
  ```

- **Recommended action:** MINOR docs nit: The TS structural type `Readonly<{ retryLimit: number }>`
doesn't narrow against PgBoss.SendOptions — `retryLimit` is one of ~15 fields.
Optional improvement: type it as `Readonly<Pick<PgBoss.SendOptions, 'retryLimit'>>`
so the TS compiler errors if pg-boss renames `retryLimit` on a major bump.
Not a defect; defensive idiom.


### F-pipe-3: JOB_NAMES has a single entry `INGEST_DOCUMENT: 'ingest_document'`. The
EC-15 absorbed plan documents that pg-boss retryLimit is whole-job not
per-stage in v10, so parsing-stage retry-1 cannot be implemented via a
WorkOption tweak — it requires either: (a) a second job name like
`ingest_document_parsing_retry` re-emitted by the worker on parsing
failure (with its own retryLimit:1), OR (b) in-worker manual retry loop.
Either path adds a second JOB_NAMES entry. Today there's only one. NOT
a defect — backlog slice `r4-api-parsing-retry-once-only` is the right
home — but the comment block at queue.ts:30-44 should note that adding
a new job name is a one-line change for the future slice (it does, the
comment is excellent).


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/queue.ts` line 26-28
- **Plan reference:** EC-15 absorbed — parsing-stage retry-1 deferred to backlog
- **Domain anchor:** JOB_NAMES registry sufficiency
- **Evidence:**

  packages/api/src/server/lib/queue.ts:26-28
  ```ts
  export const JOB_NAMES = Object.freeze({
    INGEST_DOCUMENT: 'ingest_document',
  } as const);
  ```
  Plan v1.3 EC-15 deferral cited at worker.ts:14-21 + queue.ts:34-44.

- **Recommended action:** No code change. The single-entry JOB_NAMES is sufficient for the current
slice. The deferral is explicitly documented in source comments AND in
plan ADR D1/EC-15. Operator-experience cost of NO retry is moderate —
every parsing hiccup (e.g., unpdf transient) forces operator-triggered
POST /retry. See F-pipe-12 for the broader EC-15 deferral analysis.


### F-pipe-6: The placeholder `executeStage` at worker.ts:189-192 always succeeds.
When real `pipeline.ingest` lands in the `r4-api-worker-pipeline-wiring`
backlog slice, partial failure within a stage is silently lost: the
handler writes the checkpoint ONLY if executeStage returns; if it
throws mid-stage, the checkpoint is not written AND the job re-enters
pg-boss DLQ (retryLimit:0). POST /v1/documents/:id/retry would then
re-run the failed stage from scratch — wasting any partial work that
DID complete (e.g., 80% of an embedding batch already paid for at
OpenAI).

This is fine for parsing (cheap, atomic) but expensive for embedding
(per-call OpenAI cost). The plan ADR D6 acknowledges this — POST
/retry exists for this reason — but the retry endpoint is DEFERRED
per handlers/documents.ts:12-14: "POST /v1/documents/:id/retry —
requires full T3.3 checkpoint integration; backlog slice
`r4-api-documents-retry-endpoint`". So today there's no caller of
the checkpoint-skip logic at all. Checkpoints get written but never
read.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 99-100
- **Plan reference:** ADR D3 — checkpoint after stage completes
- **Domain anchor:** Partial-failure handling for real pipeline.ingest
- **Evidence:**

  packages/api/src/worker.ts:99-101
  ```ts
  const outputRef = await deps.executeStage(stage, doc);
  await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
  ```
  packages/api/src/server/handlers/documents.ts:12-14
  ```ts
   * DEFERRED:
   *  - POST /v1/documents/:id/retry — requires full T3.3 checkpoint
   *    integration; backlog slice `r4-api-documents-retry-endpoint`
  ```
  Checkpoints repo `readCheckpoints` / `listCompletedStages` at
  checkpoints-store-pg.ts:98-110 exist but have zero callers
  (grep confirms only the test file imports them).

- **Recommended action:** No fix in this slice. Document explicitly in the plan's "Accepted
Risks" section: "Risk N — Checkpoints write-only in MVP". When
the `r4-api-documents-retry-endpoint` slice lands, ensure the
retry handler uses `listCompletedStages(docId)` to skip embed and
storing stages already complete. Add an integration test that
proves the skip-completed path saves the OpenAI cost (assertion
on call-count of a spy embedder).


### F-pipe-11: The worker boot constructs drainables as:
  `[() => deps.queue.stop().then(() => undefined), ...]`
The `.then(() => undefined)` normalizes the return type (pg-boss v10
`boss.stop()` returns `Promise<void>` per its types — actually
`Promise<unknown>` in some overloads, hence the explicit normalize).
No value is swallowed because pg-boss v10 `stop()` does not return
a "drain status" object — it either resolves (drain complete) or
rejects (drain timeout / connection error).

The current code is therefore SEMANTICALLY equivalent to plain
`() => deps.queue.stop()`. The `.then(() => undefined)` is purely
a TS type-narrowing trick. If pg-boss bumps to v11/v12 (deferred
to r4-api-pg-boss-major-bump), the return type might change —
revisit at that time.

Not a defect. Note for the pg-boss bump slice.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 131-139
- **Plan reference:** ADR D2 v1.2 — graceful drain in-tree / drain order non-negotiable
- **Domain anchor:** queue.stop().then(() => undefined) swallows drain result
- **Evidence:**

  packages/api/src/worker.ts:131-139
  ```ts
  const drain = deps.setupDrain ?? setupGracefulDrain;
  drain({
    drainables: [
      () => deps.queue.stop().then(() => undefined),
      () => deps.pool.end().then(() => undefined),
    ],
    timeoutMs: deps.drainTimeoutMs ?? 30_000,
    logger: deps.logger,
  });
  ```

- **Recommended action:** Add a code comment near the .then(() => undefined) noting it's
TS-narrowing only — readers shouldn't assume signal-handling
semantics. Or replace with `async () => { await deps.queue.stop(); }`
which is clearer at the same cost.


### F-pipe-14: The state-machine comment notes: "Lib-side
packages/rag/src/core/document/document-status.ts still enumerates 4
states (no `deleting`) — that is INTENTIONAL divergence: the api-side
`deleting` is a transient handler-coordination concept that does NOT
need to be observable to lib consumers."

This is a defensible choice (api-only deleting transient state) BUT
it has a concrete consequence: `_mapRow` at documents-store-pg.ts:50-64
casts `row.status as DocumentStatus` (the 5-state api enum) without
validation. If somehow a row's `status` column gets `'deleting'` and
a lib consumer (e.g., @usetheo/rag's pipeline.query) reads the same
table, the lib's narrow type assertion will be wrong. The api owns
the documents table today — so this is a theoretical concern — but
if a future slice extracts a lib-side query path that re-uses the
table, the divergence becomes a real bug.

Plan v1.1 absorbed EC-3 acknowledged this followup: "Reconciliation
(extend lib schema OR add ADR for permanent api-only `deleting`)
is tracked in implementation Followups." Verify the followup is
actually tracked in implementation summary (knowledge-base/
implementations/r4-api-documents-implementation.md).


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/server/lib/ingest-state-machine.ts` line 23-29
- **Plan reference:** T2.4 — state machine 'deleting' state
- **Domain anchor:** api-side superset diverges from lib-side enum
- **Evidence:**

  packages/api/src/server/lib/ingest-state-machine.ts:23-29
  ```ts
   * Lib-side `packages/rag/src/core/document/document-status.ts` still
   * enumerates 4 states (no `deleting`) — that is INTENTIONAL divergence:
   * the api-side `deleting` is a transient handler-coordination concept
   * that does NOT need to be observable to lib consumers. Reconciliation
   * (extend lib schema OR add ADR for permanent api-only `deleting`) is
   * tracked in implementation Followups.
  ```
  packages/api/src/server/store/documents-store-pg.ts:50-54
  ```ts
  export function _mapRow(row: DocumentRow): Document {
    return {
      id: row.id,
      collection_id: row.collection_id,
      status: row.status as DocumentStatus,  // <-- type assertion, no validation
  ```

- **Recommended action:** No code change required for this slice. Confirm the followup is
logged in implementation summary. When the lib slice adds query
paths over `documents`, raise an ADR for the divergence (or
converge the two enums).


### F-pipe-15: The handler does `if (initial.status === 'pending') update(..., {status: 'processing'})`.
pg-boss v10 with retryLimit:0 SHOULD NOT redeliver, but if a worker
crashes after pulling the job but before completion, pg-boss will mark
the job as 'created' again at the next supervise cycle (default 30s).
The redelivered job arrives; another worker (if multi-worker) — or
the SAME worker after reboot — runs the handler. By then `status`
may already be `processing` (from the prior attempt) — the if branch
skips the transition (correct) BUT the for-stages loop re-runs all
stages from scratch (placeholder = no-op; real pipeline.ingest =
re-pay for embeddings already done).

Mitigation: the checkpoints would tell the worker which stages are
already done — but the worker doesn't consult them in the
placeholder executeStage (F-pipe-6). Once
r4-api-worker-pipeline-wiring lands, this becomes a real
cost-blowup vector. The single-worker MVP cap (EC-4) prevents the
multi-worker variant but NOT the same-worker-after-reboot variant.


- **Found by:** review-r4-api-documents-domain-data-pipeline
- **File:** `packages/api/src/worker.ts` line 90-92
- **Plan reference:** T4.1 worker — pending → processing transition
- **Domain anchor:** pending→processing transition vulnerable to double-execution if pg-boss redelivers
- **Evidence:**

  packages/api/src/worker.ts:81-104 (full handler)
  ```ts
  return async (job) => {
    const docId = job.data.doc_id;
    const initial = await deps.docsRepo.get(docId);
    if (initial === undefined) return; // deleted; idempotent skip
    if (initial.status === 'deleting') return; // EC-3 cancel before work started
    if (isTerminal(initial.status)) return; // already done/failed; idempotent skip
    if (initial.status === 'pending') {
      await deps.docsRepo.update(docId, { status: 'processing' });
    }
    for (const stage of STAGES) {
      ...
      const outputRef = await deps.executeStage(stage, doc);
      await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
    }
  ```
  No consult of `checkpointsRepo.listCompletedStages(docId)` to
  skip already-completed stages.

- **Recommended action:** Add to the implementation followup (or backlog
`r4-api-worker-pipeline-wiring`): "Before each stage, consult
listCompletedStages(docId) and skip if present". This closes the
worker-reboot duplicate-execution vector. The checkpoints table
EXISTS for this exact reason (plan ADR D6); it's just not
consumed.


### F-db-6: `checkContentHash` short-circuits with `if (sha256_hash === '')
return undefined` (line 178) AND adds `ne(documents.sha256_hash,
'')` to the WHERE clause (line 186). The early return makes the
`ne` clause unreachable for the sentinel — defensive but
structurally redundant. The `ne` is justified ONLY as a
protection against a future caller that mistakenly skips the
early-return path (e.g., calling `eq + and` directly without the
helper). Worth noting because the structure may confuse a reader
("why both?").


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/api/src/server/store/documents-store-pg.ts` line 178
- **Plan reference:** ADR D5 idempotency check
- **Domain anchor:** defensive SQL composition
- **Evidence:**

  documents-store-pg.ts:172-192:
    async checkContentHash(...): Promise<Document | undefined> {
      if (sha256_hash === '') return undefined;           // (1) early
      const rows = await db.select()...where(
        and(
          eq(documents.collection_id, collection_id),
          eq(documents.sha256_hash, sha256_hash),
          ne(documents.sha256_hash, ''),                  // (2) belt
        ),
      ).limit(1);
      ...
    }

- **Recommended action:** Leave the `ne` in place — it documents the contract with the
partial unique idx and the cost is zero (Postgres planner
collapses `eq(x, $1) AND ne(x, '')` to `eq` when $1 != '').
OPTIONAL: add a one-line comment on the `ne(...)` line citing
the partial unique idx filter so a future reader understands
the intent. Already 80% there via the comment block at
lines 176-177.


### F-db-7: The INSERT path at documents-store-pg.ts:86-99 omits 6 columns
(`current_step`, `external_id`, `size_bytes`, `page_count`,
`chunk_count`, `errors`). DB defaults handle them — `current_step`
and `external_id` are nullable, `size_bytes/page_count/chunk_count`
are nullable, `errors` defaults to `ARRAY[]::text[]`,
`sha256_hash` is required (passed). This works TODAY because the
slice-mínimo Document shape doesn't surface those fields. But
`errors` is intentional state (worker writes error messages
there per ADR D3) and `current_step` is the per-stage tracker
ADR D3 calls for. A future slice that needs to READ those values
will find R4.1.3-created rows have empty defaults vs hand-curated
values. Not wrong, but worth a comment block matching the one
at lines 81-103 for sha256_hash sentinel.


- **Found by:** review-r4-api-documents-domain-database
- **File:** `packages/api/src/server/store/documents-store-pg.ts` line 84
- **Plan reference:** T3.1 slice-mínimo Document shape
- **Domain anchor:** DB defaults vs application defaults
- **Evidence:**

  documents-store-pg.ts:86-99 (INSERT):
    const [row] = await db
      .insert(documents)
      .values({
        id, collection_id, status: 'pending',
        name, source_type, source_uri, sha256_hash, idempotency_key,
        metadata,                  // 9 explicit fields
      })
      // 6 columns NOT supplied → DB defaults:
      //   current_step: null (no default; nullable column)
      //   external_id: null (nullable)
      //   size_bytes/page_count/chunk_count: null (nullable)
      //   errors: ARRAY[]::text[] (DB default per migration line 44)
      .returning();

- **Recommended action:** No action required. The docstring already calls it out.


### F-dom-11: `unwrapPgError` caps cause-chain traversal at depth 5. Drizzle
wraps `pg` errors typically at depth 1-2; depth 5 is generous
and unlikely to be reached by accident. The defensive cap is
appropriate. No exploit vector — an attacker has no way to deeply
nest Drizzle's `cause` chain via user input (Drizzle constructs
it internally). Listed for completeness because the spawn
contract asks; no action required.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/lib/pg-errors.ts` line 36-51
- **Plan reference:** EC-2 absorbed (race recovery)
- **Domain anchor:** Defensive depth limits on adversary-controlled error nesting
- **Evidence:**

  pg-errors.ts:39 — while loop with depth < 5.

- **Recommended action:** No change. Defensive limit is well-chosen.

### F-dom-12: Error response shape differs between 422 (invalid_collection_id /
invalid_content / invalid_url / url_unsafe) and 404
(collection_not_found / document_not_found). An unauthenticated
caller can probe: well-formed body + nonexistent collection_id
returns 404 collection_not_found echoing the id; malformed body
returns 422. This is acceptable disclosure (the FK validates
existence either way) but means an attacker can enumerate valid
collection_ids ONCE the slug pattern is known. Mitigation today
is that collection IDs use cuid2 (high entropy), so brute-force
enumeration is infeasible.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/server/handlers/documents.ts` line 144, 157, 181, 190
- **Plan reference:** § 7 output leakage
- **Domain anchor:** Information disclosure via error-shape differentiation
- **Evidence:**

  handlers/documents.ts:144 — 404 with id: input.collection_id.
  handlers/documents.ts:157 — 422 on invalid shape.
  Different status codes; ID echoed in 404 branch.

- **Recommended action:** Accept the disclosure for the slice (cuid2 makes enumeration
infeasible). Document this as a known posture in the slice
review notes. If auth ships (per F-dom-5), revisit: an
authenticated caller probing other tenants' collection IDs is
a real IDOR signal and should return 404 uniformly (do not
differentiate "exists but not yours" from "does not exist").


### F-dom-13: `resolvePool` / `resolveQueue` warn to stderr only when
THEORAG_PG_URI is ABSENT (good — does not log when present).
However, the in-tree DrainLogger at worker.ts:164-167 logs
arbitrary `obj` content to console.log. If a future caller
passes a pg-boss job object containing connection info, the URI
WITH PASSWORD is logged. Today no such code path exists, but
the seam is there.


- **Found by:** review-r4-api-documents-domain-security
- **File:** `packages/api/src/worker.ts` line 169-178
- **Plan reference:** § 5 secrets / env
- **Domain anchor:** Credential exposure via console logging
- **Evidence:**

  worker.ts:165 — info: (obj, msg) => console.log(...obj)
  no redaction layer in place.

- **Recommended action:** Add a redaction wrapper around the logger:
  function redact(obj) {
    // walk obj, mask any field matching /pass|token|secret|key$/i
    return masked;
  }
  info: (obj, msg) => console.log('[worker]', msg, redact(obj));
Low priority — defensive hardening for the moment the logger is
passed real job objects. Track as backlog
`r4-api-worker-log-redaction` for when structured logging
replaces console.* (per observability slice).


### F-tests-1: Promise.all(5) for EC-2 race is on the floor of useful concurrency

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/tests/integration/documents-pg.integration.test.ts` line 153
- **Plan reference:** T5.1 scenario 12 + EC-2 absorbed § Concurrency
- **Evidence:**

  const requests = Array.from({ length: 5 }, () => app.request(...))
  const responses = await Promise.all(requests);
  ...
  // 5 requests against in-process Hono app.request — runs serially-ish in
  // microtasks. Postgres-level race is still real (5 SELECT then 5 INSERT
  // attempts) and unique index is the protection.

- **Recommended action:** Increase to 10 (cheap, doubles confidence) OR keep as-is and add comment
stating why 5 is sufficient. Promote to MEDIUM if real-world bugs surface.


### F-tests-6: Module-level mutable `_seededIds` map across Promise.all sub-cases — fragile but currently safe

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` line 73
- **Plan reference:** T5.2 dogfood sub-cases must be independent (testing.md § 3)
- **Evidence:**

  const _seededIds: Record<string, string> = {};
  ...
  Object.assign(_seededIds, { [id]: body.id });
  // sub-case reads:
  const collectionId = _seededIds['sc1'];
  // ...
  const subCases = await Promise.all([
    _subCase1_postRawCreatesPendingDoc(ctx),  // uses key 'sc1'
    _subCase2_duplicateReturnsCached(ctx),    // uses key 'sc2'
    _subCase3_invalidCollectionReturns404(ctx),
    _subCase4_persistenceRoundtripPg(ctx),    // uses key 'sc4'
  ]);

- **Recommended action:** Lift `_seededIds` and `_nonce` to function-local state inside the default
export. Pass them through `ctx` or use a Map keyed by sub-case name. Or
regenerate the nonce per run by capturing a fresh value when the default
export is invoked.


### F-tests-7: Race pattern between `void pending.then(() => resolved=true)` and `vi.advanceTimersByTimeAsync` is fragile in vitest 4

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/src/server/lib/token-bucket.test.ts` line 41
- **Plan reference:** testing.md § 6 — deterministic tests; vi.useFakeTimers usage
- **Evidence:**

  let resolved = false;
  void pending.then(() => { resolved = true; });
  await vi.advanceTimersByTimeAsync(1999);
  expect(resolved).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(resolved).toBe(true);

- **Recommended action:** Prefer Promise.race() to assert ordering deterministically:
  const winner = await Promise.race([pending, Promise.resolve('not-yet')])
  expect(winner).toBe('not-yet')
OR add a `await Promise.resolve()` after advanceTimersByTimeAsync to
explicitly drain microtasks before assertion.


### F-tests-9: Plan-declared EC-15 parsing-stage retry-1 test substituted with generic throw-propagation test

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/src/worker.test.ts` line 145
- **Plan reference:** T4.1 plan TDD line 584 — test_worker_handler_retries_parsing_stage_failures_once_only
- **Evidence:**

  Plan TDD line 584:
    "test_worker_handler_retries_parsing_stage_failures_once_only (EC-15)"
  Shipped (line 145):
    it('propagates executeStage throw → handler throws (so pg-boss DLQs at retryLimit:0)')
  worker.ts JSDoc L19-22 documents:
    "The 'parsing-stage-only retry-1' nuance from EC-15's permissive clause
     is DEFERRED to the `r4-api-parsing-retry-once-only` backlog slice"

- **Recommended action:** Update plan v1.3 → v1.4 (or note in implementation summary) to amend T4.1
TDD section reflecting that EC-15 retry-1 is deferred. Or add a stub
it.todo('EC-15 parsing-stage retry-1 deferred to r4-api-parsing-retry-once-only')
to make the deferral visible at test-discovery time.


### F-wire-5: Several exported types (PostRawBody, PostUrlBody, DocumentsRoutesDeps,
IngestJobPayload, IngestJobDeps, SetupWorkerDeps, ResolveQueueDeps)
are only used within their own file as parameter types. None are
re-exported via a package barrel. They are NOT genuinely orphan
(they parameterize exported functions consumed in the same file),
but their `export` keyword is unnecessary and risks code-quality
noise. INFO/LOW because internal type-export co-location is a
legitimate pattern; just inconsistent across the codebase.


- **Found by:** review-r4-api-documents-wiring
- **File:** `packages/api/src/server/handlers/documents.ts` line 55-69 (PostRawBody, PostUrlBody)
- **Plan reference:** T4.2 § public surface
- **Evidence:**

  grep -rln '\bResolveQueueDeps\b\|\bPostRawBody\b\|\bIngestJobPayload\b' \
    packages/api/src/ --exclude='*test*'
    → each appears ONLY in its defining file
  No barrel export file (e.g., packages/api/src/index.ts) re-exports them.

- **Recommended action:** Either (1) drop the `export` keyword (downgrade to private types),
OR (2) accept as documented convention. Pure hygiene; not gating.



## INFO findings (4)

### F-arch-15: DIP boundary correctly enforced — queue.ts is the SINGLE module with a runtime pg-boss import; other consumers correctly use `import type` for typing only

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/api/src/server/lib/queue.ts + all other src files` line queue.ts:18 (only runtime pg-boss import) + 6 other type-only imports
- **Plan reference:** T2.3 DIP wrapper + Unbreakable Rule 11
- **Evidence:**

  $ grep -rn "from 'pg-boss'" packages/api/src/ --include="*.ts" | \
      grep -v "import type" | grep -v "queue.test"
  packages/api/src/server/lib/queue.ts:18:import PgBoss from 'pg-boss';
  
  $ grep -rn "import type PgBoss" packages/api/src/ --include="*.ts"
  packages/api/src/server/app.ts:19:import type PgBoss from 'pg-boss';
  packages/api/src/server.ts:30:import type PgBoss from 'pg-boss';
  packages/api/src/server/handlers/documents.ts:35:import type PgBoss from 'pg-boss';
  (etc.)
  
  `import type` is erased at runtime (TypeScript's typeOnly imports). The
  DIP invariant "API only imports pg-boss via lib/queue.ts" is honored at
  the runtime boundary, which is what matters for the substitution
  property. The type leak is acceptable per Rule 11 YAGNI — a fully
  type-abstracted wrapper would require defining an interface mirror of
  every PgBoss method, which is YAGNI until a second queue implementation
  lands.

- **Recommended action:** No action. INFO finding to document the DIP invariant is correctly
enforced per the plan's intent. If the second queue implementation
lands (e.g., BullMQ for Redis-backed deploys), revisit by introducing
a Queue interface and demoting `PgBoss` type imports to lib/queue.ts only.


### F-arch-16: Lib stays stateless — no Pool/Queue ownership leaked; schema additions are infrastructure-as-contract (intentional ADR D7), not runtime state

- **Found by:** review-r4-api-documents-architecture
- **File:** `packages/rag/src/ (entire workspace)` line only schema.ts changes
- **Plan reference:** rules/architecture.md "lib stateless" invariant + CLAUDE.md
- **Evidence:**

  $ git diff main..HEAD --name-only -- packages/rag/
  packages/rag/package.json
  packages/rag/src/vectorstore/schema.ts
  
  $ grep -rn "pg-boss\|new Pool\|new PgBoss" packages/rag/src/
  (no matches — lib never instantiates pool or queue)
  
  package.json delta: adds ./vectorstore subpath export + 2 @types
  devDeps (no runtime deps). retrievers/vector-retriever.ts still
  accepts injected Pool per the existing R1.4 DIP contract.

- **Recommended action:** No action. INFO finding to record the lib-stateless invariant is
preserved. Pool + queue lifecycle remain owned at composition roots
(src/server.ts + src/worker.ts) per architecture.md § 1 + plan ADR D7.


### F-tests-8: Fake queue is semantically equivalent to pg-boss v10 for the test contract — by design

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/src/worker.test.ts` line 59
- **Plan reference:** T4.1 fake-queue contract / question 5 from review prompt
- **Evidence:**

  Test directly mocks PgBoss as: { start, work, stop }. The test exercises:
    - work(jobName, batchHandler) is called with 'ingest_document'
    - batchHandler wraps single-handler with for-loop over jobs[]
    - drainables to setupGracefulDrain are ordered [queue.stop, pool.end]
  Real pg-boss v10 contract:
    - boss.work<T>(name, handler) where handler is batch
    - boss.stop() shuts down workers
    - boss.send() (producer-side) carries retryLimit via INGEST_SEND_OPTIONS

- **Recommended action:** Accept as-is for this slice (HONEST gap per plan Risk #2 + Risk #4 +
backlog). Surface in cross-validation that pg-boss schema lifecycle is
untested at integration level.


### F-tests-10: Duplicate-signal test uses microtask-yield (await Promise.resolve()) which is correct but undocumented

- **Found by:** review-r4-api-documents-tests
- **File:** `packages/api/src/server/lib/graceful-drain.test.ts` line 142
- **Plan reference:** T2.6 TDD line 484 — duplicate signal idempotency
- **Evidence:**

  // first SIGTERM starts the drain
  void proc.fire('SIGTERM');
  await Promise.resolve();
  expect(invocations).toBe(1);
  // second SIGTERM during in-flight drain: should be a no-op (idempotent)
  await proc.fire('SIGTERM');
  expect(invocations).toBe(1); // NOT 2

- **Recommended action:** None — note the convention in a top-of-file comment for future maintainers.


## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-architecture.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-cross-validation.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-domain-data-pipeline.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-domain-database.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-domain-security.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-tests.md`
- `.claude/agents/review-r4-api-documents-2026-06-06/review-r4-api-documents-wiring.md`
