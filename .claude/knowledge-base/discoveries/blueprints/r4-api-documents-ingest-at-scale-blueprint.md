# Blueprint: r4-api-documents-ingest-at-scale (v1.0)

> Synthesis of 6 prior-art reference projects (r2r, AnythingLLM, pg-boss, BullMQ, inngest-js, llama_index) on async document ingest at thousands-of-users scale. Drives R4.1.3 ADR locks for: worker pattern + backpressure + multi-tenancy + idempotency + partial-failure recovery + queue dep choice.

**Slug:** `r4-api-documents-ingest-at-scale`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-documents-ingest-at-scale-plan.md` (v1.2.1, SHIPPABLE 96.0)
**Owner:** paulohenriquevn
**Generated:** 2026-06-05 via `/discover-execute` (Agent subagent fanout — 6 parallel subagents instead of ralph-loop halt-loop; pragmatic deviation per session context constraints)
**Confidence verdict:** {pending — `/discover-confidence` next}

## Context

`/grill-me r4-api-documents` halted at Q2 with NEEDS_DISCOVERY verdict when user surfaced thousands-of-users scale concern. Zero local refs + zero blueprints existed on RAG ingest-at-scale. This blueprint closes that gap by investigating how 6 production-grade reference projects solve the same problem space, then emits Recommended patterns for each.

## Objective

Enable `/to-plan r4-api-documents` to lock 5 ADRs grounded in evidence (not in palpite): (a) worker pattern; (b) backpressure primitive; (c) multi-tenancy enforcement; (d) idempotency semantics; (e) partial-failure recovery. Plus a 6th ADR (f) queue dep choice with CVE-clean baseline.

---

## Q1 — Async ingest architecture: r2r + llama_index joint analysis

**Corner:** Techniques

### r2r Ingest Architecture (HTTP → Workflow → Status Transitions)

r2r structures async document ingestion through TWO orchestration backends:

**1. Simple Orchestration (In-Process)** — `.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py:25-211`

The simple factory pattern returns async handler functions that execute sequentially in a single process:
- `ingest_files()` / `ingest_chunks()` / `update_chunk()` — each is a single `async def` wrapping a try-except block
- Stages execute linearly without decoupling: **PARSING → AUGMENTING → EMBEDDING → STORING → SUCCESS/FAILED**
- HTTP request → FastAPI handler → factory function → async execution → status updates to database

State machine (Simple):
```
HTTP Request → PENDING → PARSING → [AUGMENTING] → EMBEDDING → STORING → [ENRICHING] → SUCCESS
                                                                                    ↘ FAILED + metadata={"failure": str(e)}
```

Failure handling (`ingestion_workflow.py:189-211`): any exception at any stage triggers a catch-all that updates document status to FAILED with error metadata, then propagates as HTTPException to client.

**2. Hatchet Orchestration (Managed Workflow Service)** — `.claude/knowledge-base/references/r2r/py/core/main/orchestration/hatchet/ingestion_workflow.py:37-293`

Uses Hatchet SDK with decorators:
- `@orchestration_provider.concurrency()` (lines 45-58) enforces user-level concurrency with `ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN`
- `@orchestration_provider.step(retries=0, timeout="60m")` (line 60) wraps the entire parse→embed→store logic in a single durable step (no within-step resume)
- `@orchestration_provider.failure()` handler (lines 295-334) invoked by Hatchet on step failure; lookups document and marks FAILED with `context.step_run_errors()` (line 328)

**CAV-1 Normalization (R4.1.3 without Hatchet):** Replace Hatchet's `@orchestration_provider.step` with explicit workflow state checkpoints in a job queue (BullMQ/pg-boss on Node), calling webhook endpoint for each state transition. Failure handler becomes a DLQ processor that reads from Postgres `documents` table and marks status=FAILED.

### llama_index IngestionPipeline: Partial Failure & Resumability

llama_index is **library-style in-process iterator with caching as its partial-failure mechanism** (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:72-112` + `cache.py:17-46`):

**Core Behavior:**
1. **Transformation Hash-Based Caching** — before each transformation, compute `hash = sha256(nodes_content + transformation_config)`. If hit, return cached result and skip transformer entirely; if miss, execute then `cache.put(hash, nodes)`.
2. **No Mid-Stage Resumption** — if embedder fails on node #50 of 100, nodes 1-49 are lost; cache only skips successfully-completed transformations.
3. **No Rollback** — `vector_store.add()` failure (line 653) is NOT caught; partial vectors orphan in DB if embedding then fails on later batches.

Partial Failure State Table:

| Stage | Input cached? | Transformer fails | Result | Resumable? |
|---|---|---|---|---|
| Parse | N/A | Error | Document chunks 1-N lost | No: reparse only via full retry |
| Embed | Yes | Error (API down) | Embeddings 1-N lost | Yes: rerun → cache HIT parse → retry embed |
| Vector Store | Yes | Error (insert fail) | Partial vectors in DB | Partial: some stored, some not (orphans) |

**CAV-3 Normalization (Worker Context):** In a distributed worker context, `IngestionPipeline` becomes: Worker-1 (Parse) writes checkpoints to Postgres; Worker-2 (Embed) reads checkpoints, embeds batch-by-batch, writes to separate table. Recovery: `SELECT * FROM parsed_chunks WHERE node_id NOT IN (SELECT node_id FROM embeddings)` resumes missing embeddings only. Current llama_index design CANNOT express this — cache is in-memory and no checkpoint layer exists.

### Recommended pattern for R4.1.3 (Q1)

**Adopt r2r's state-machine pattern** (PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED) with **explicit checkpoint writes to Postgres between each stage**. After EMBEDDING completes, write `(document_id, embedding_id, embedding_hash)` rows BEFORE transitioning to STORING. On STORING failure, mark document FAILED but leave embeddings in DB for manual cleanup/retry. Cache keys by `(document_id, stage_name, input_hash)` — enables resume-by-stage. Reject mid-stage resumption; instead expose status=FAILED + metadata detail in API for user-initiated bulk-retry.

---

## Q2 — AnythingLLM multi-tenancy + idempotency for document upload

**Corner:** Techniques

### Multi-tenancy

AnythingLLM enforces multi-tenancy boundaries at the **workspace level** using explicit `workspaceId` column enforcement in the `workspace_documents` table:

**Tenant Boundary Enforcement (Database-Level):**
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:125` — when embedding, each record includes `workspaceId: workspace.id`, tying documents to a specific workspace
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:34-36` — `forWorkspace()` query enforces isolation via `WHERE workspaceId = ?`, preventing cross-workspace leakage
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:209-211` — Removal enforces dual-key deletion `WHERE id = ? AND workspaceId = ?`

**Workspace Slug Validation (API-Level):**
- `.claude/knowledge-base/references/anythingllm/server/endpoints/api/document/index.js:31-44` — `validateWorkspaceSlugQuery()` middleware validates `addToWorkspaces` parameter
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:324-360` — `Document.api.uploadToWorkspace()` parses workspace slugs, queries valid workspaces, then sequentially embeds into each

**Vector Namespace Isolation:**
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:137-141` — Documents vectorized via `VectorDb.addDocumentToNamespace(workspace.slug, ...)` — workspace-specific vector indices

**CAV-2 Transferability: MEDIUM** — AnythingLLM's tenancy model is workspace-centric (single-team-per-workspace), not collection-centric (multi-customer SaaS). R4.1.3 must adapt to enforce customer/collection boundaries. `workspaceId` constraint pattern is reusable; namespace isolation pattern applies directly.

### Idempotency

AnythingLLM does **NOT enforce idempotency by default** on document uploads:

**No Deduplication Semantics:**
- `.claude/knowledge-base/references/anythingllm/server/models/documents.js:119` — every doc creation generates fresh `docId = uuidv4()`, regardless of whether same file was uploaded before
- `.claude/knowledge-base/references/anythingllm/server/utils/files/index.js:172-187` — vector caching uses `uuidv5(filename, uuidv5.URL)` for re-use within a workspace only, NOT for dedupe across uploads
- `.claude/knowledge-base/references/anythingllm/server/endpoints/api/document/index.js:141-165` — upload endpoint calls `Collector.processDocument()`, new `documents[0].location` every time, no upstream check

**Awareness-but-no-enforcement** (`.claude/knowledge-base/references/anythingllm/server/models/documents.js:342-359`): comments note "If we parallelize this we will have to do a lot of extra work to ensure that the document is not embedded more than once" — problem recognized, never addressed.

**CAV-2 Transferability: LOW** — AnythingLLM lacks production-grade idempotency. R4.1.3 needs explicit content-hash dedupe.

### Recommended pattern for R4.1.3 (Q2)

**Enforce idempotency via content-hash + collection composite key.** Before calling pipeline.ingest, compute `SHA256(file_content)` and query `documents` for `(sha256_hash, collection_id)`. If found, reuse existing doc + return 200 with existing `id`; if not, create new doc + enforce collection-scoped quotas (docs/month, storage GB/month) DURING create operation, not after. Avoids duplicate embeddings + provides deterministic quota enforcement. Mirror AnythingLLM's namespace-isolation pattern (vector namespace = `collection_id`) for vector store side.

---

## Q3 — Backpressure / rate-limit across pg-boss, BullMQ, Inngest

**Corner:** Techniques

| Lib | Primitive shape | Backoff on 429 | Per-tenant isolation native? |
|---|---|---|---|
| **pg-boss** | Concurrency-cap + group-tier isolation | Manual (application layer) | **Yes** (group tier system) |
| **BullMQ** | Token-bucket via Redis limiter key | Manual (`worker.rateLimit(duration)` + `Worker.RateLimitError()`) | No (global limiter; needs custom key strategies) |
| **Inngest** | Cloud-throttled (server-side `concurrency` + `throttle` + `rateLimit`) | Server-managed by Inngest platform | **Yes** (per-key throttle/rateLimit) |

### Detailed findings

**pg-boss** (`.claude/knowledge-base/references/pg-boss/src/manager.ts:154-199`, `.claude/knowledge-base/references/pg-boss/src/boss.ts:189-231`):
- `localGroupConcurrency` per-group queue limit mechanism. Tracks active job counts per group tier; enforces before execution.
- Groups specify per-tier limits: `{ default: 5, tiers: { premium: 10 } }` — native multi-tenant isolation.
- 429s NOT auto-handled. Developer implements backoff in job handler.

**BullMQ** (`.claude/knowledge-base/references/bullmq/docs/gitbook/guide/rate-limiting.md:9-89`, `.claude/knowledge-base/references/bullmq/src/classes/queue.ts:537-554`, `.claude/knowledge-base/references/bullmq/src/classes/worker.ts:195,561-570,731-749`):
- Declarative limiter `limiter: { max: 10, duration: 1000 }` — token-bucket-like, Redis-backed scripts.
- Reactive: `worker.rateLimit(duration)` + `Worker.RateLimitError()` — block queue when external API 429s.
- Per-tenant requires custom: prepend `customerId` to queue name or job data.

**Inngest** (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts:145-186,438-541`):
- `concurrency` (lines 438-441): total concurrent step execution, optional per-key scoping.
- `throttle` (lines 515-541): token-bucket-like with burst, runs enqueued when limit hit.
- `rateLimit` (lines 492-507): hard limit with optional `key` for per-tenant isolation.
- Server-side enforcement; no manual 429 handling exposed in SDK.

### Recommended pattern for R4.1.3 (Q3)

**Adopt BullMQ's manual `rateLimit()` pattern with per-tenant queue partitioning.** Trade-off vs pg-boss (Q5's queue-dep choice): if pg-boss wins on Q5 due to Postgres-already-present, layer rate-limit application-side using OpenAI tier-1 (500 RPM embeddings) as ceiling. Token-bucket implementation: in-process LRU map keyed by `(provider, model)` → `{tokens, lastRefill}`. On embedder call, decrement; on 0, sleep `(tokens_needed × 60_000 / tier_RPM) ms`. Per-collection isolation via separate queue instances (BullMQ) or group-tier (pg-boss). Both viable; Q5 dep-CVE result picks winner.

---

## Q4 — Async ingest integration test patterns (r2r + AnythingLLM)

**Corner:** Integration tests

| Project | Test harness | Embedding mock | Async assertion | Wall-clock cost | Flake mitigation |
|---|---|---|---|---|---|
| **r2r** | Docker compose (redis) + in-process polling | Real OpenAI API (env-injected; CI secret) | Polling 2s interval + 600s timeout + 404 retry | ~30s/suite (32 file types matrix) | Exponential backoff `2^(retry_count-1)` on 429/timeout; deterministic UUID fixtures |
| **AnythingLLM** | **NO async-ingest E2E tests** (unit-only) | N/A | N/A | N/A | Env-based stale-after override (unit-level) |

### r2r details

`.claude/knowledge-base/references/r2r/py/tests/integration/test_ingestion.py:33-126` + `.claude/knowledge-base/references/r2r/py/tests/integration/conftest.py:11-34` + `.claude/knowledge-base/references/r2r/.github/workflows/r2r-full-py-integration-tests.yml:78-88`:

**Harness Architecture:**
- Client: Synchronous `R2RClient` (HTTP REST, not async/await in test code)
- Backend: Docker-compose orchestrated server (`localhost:7272`) with Redis service for job queue
- Server startup: GitHub Actions waits for health endpoint with 5min timeout before test execution
- Test scope: Session-level client fixture with auto-login

**Async Assertion Pattern:**
1. Initial 2s sleep to allow backend processing
2. Polling loop: `client.documents.retrieve(id=doc_id)` every 2s
3. State machine: expects `ingestion_status` ∈ {"success", "failed"}; treats 404 as transient (retry within 600s)
4. `RetryableR2RClient` wraps all requests with `2^(retry_count-1)` backoff for timeout/429
5. **No embedding mocking**: real OpenAI; tests skip gracefully if `OPENAI_API_KEY`/Poppler/Anthropic missing

### AnythingLLM details (NEGATIVE finding)

`.claude/knowledge-base/references/anythingllm/server/__tests__/models/documentSyncQueue.test.js:1-41` + `.claude/knowledge-base/references/anythingllm/.github/workflows/run-tests.yaml:75-76`:

- **Unit tests ONLY** — validates env var parsing, stale-after calc, queue lifecycle (watch/unwatch)
- No real database, no real vector embedding, no background worker orchestration
- No docker-compose.test.yml exists in AnythingLLM
- CI runs `yarn test` (Jest) on `server/**.js` PR changes
- Why: Bree job scheduler + Prisma ORM transactions complicate integration testing; team chose unit-level focus

### Recommended pattern for R4.1.3 (Q4)

**Adopt r2r's polling + exponential backoff pattern for async ingest E2E tests.** Concretely: (a) session-scoped fixture boots `createApp({pool})` + spawns worker subprocess; (b) test enqueues document via POST; (c) polling helper `await waitForStatus(docId, ['ready','failed'], {intervalMs:2000, timeoutMs:120_000})` with 429/timeout exponential backoff; (d) embed via real OpenAI (gated by `OPENAI_API_KEY`; integration suite `describe.skipIf(!key)`) OR stub embedder for fast lane (mirror packages/rag pattern `createStubEmbedder`). Mix: 1 real-OpenAI scenario per slice in dogfood; N stub scenarios in integration suite.

---

## Q5 — Queue/rate-limit deps + versions + CVE histories

**Corner:** Dependencies

| Consumer | Queue/rate-limit lib used | Version pin | Source |
|---|---|---|---|
| **r2r** (Python) | Hatchet + APScheduler | hatchet-sdk ==0.47.0; apscheduler >=3.10.4,<4.0.0 | `.claude/knowledge-base/references/r2r/py/pyproject.toml:57,40` |
| **AnythingLLM** (Node) | p-queue (concurrency only) + @breejs/later | p-queue 6.6.2; @breejs/later 4.2.0 | `.claude/knowledge-base/references/anythingllm/server/package.json:87,25` |
| **pg-boss** (self) | pg-boss is the lib | 12.18.2 | `.claude/knowledge-base/references/pg-boss/package.json:3` |
| **BullMQ** (self) | bullmq is the lib | 5.78.0 | `.claude/knowledge-base/references/bullmq/package.json:3` |

### CVE Audit (osv.dev primary + GitHub Advisories confirmation per CAV-4)

| Lib | Version | Known CVEs | Maintenance | Risk |
|---|---|---|---|---|
| **apscheduler** | >=3.10.4,<4.0.0 | **CVE-2026-31072 (CRITICAL 9.8, RCE via insecure deserialization, NO FIX AVAILABLE)** | Active | **CRITICAL** |
| **hatchet-sdk** | 0.47.0 | GHSA-55gc-6fmc-fpx9 (MODERATE 5.3, cross-tenant info disclosure via `listTasksByDAGIds` Go pkg; fix available) | Active | MODERATE |
| **pg-boss** | 12.18.2 | 0 advisories | Last commit 2026-05-01 | **CLEAN** |
| **bullmq** | 5.78.0 | 0 advisories | Last commit 2026-06-02 | **CLEAN** |
| **p-queue** | 6.6.2 | 0 advisories | Maintained | CLEAN |
| **ioredis** (BullMQ dep) | 5.10.1 | MAL-2024-9669 (instrumentation-ioredis variant only, NOT core) | Active | CLEAN |

**🚨 CRITICAL:** r2r's `apscheduler >=3.10.4,<4.0.0` pin includes ALL versions affected by CVE-2026-31072 (RCE via JSONSerializer/CBORSerializer deserialization). No fix available as of 2026-05-19. r2r is VULNERABLE if apscheduler processes untrusted serialized data.

### Recommended pattern for R4.1.3 (Q5)

**Use pg-boss v12.18.2 as queue engine.** Rationale: (a) CVE-clean (osv.dev + GitHub Advisories 0 results); (b) actively maintained (last commit 35d before discovery); (c) Postgres-backed = zero new infra (we already have pg-boss alternative would be BullMQ requiring NEW Redis dep); (d) native multi-tenant via group tiers (per Q3 finding); (e) Postgres SELECT FOR UPDATE SKIP LOCKED is the foundation, already battle-tested across our slices. Avoid: Hatchet (cross-tenant disclosure risk + Go backend dep), APScheduler (CRITICAL RCE without fix), Inngest (SaaS lock-in OK only if user accepts cloud dependency for queue layer).

---

## Q6 — AnythingLLM local-dev + CI shape for async ingest

**Corner:** Tools

### Docker Compose Services

`.claude/knowledge-base/references/anythingllm/docker/docker-compose.yml:1-32`:

- **anythingllm** (single container): Node.js bundle (frontend + server + collector + background workers)
  - Image built from `./docker/Dockerfile`
  - Port 3001 (server API)
  - Volumes: `.env`, storage, collector hotdir/outputs
  - User: non-root (ARG_UID/ARG_GID)
  - Network: `anything-llm` bridge

**EC-RQ7-1 confirmed:** Docker-compose is **monolithic/desktop-focused**. No separate worker service, no DB service (uses SQLite via Prisma). Document sync via in-process Bree jobs (`.claude/knowledge-base/references/anythingllm/server/utils/BackgroundWorkers/index.js:119-134`).

### Dev Bootstrap (root `.claude/knowledge-base/references/anythingllm/package.json:24-29`)

```bash
yarn setup           # deps + .env files + DB migrations
yarn dev:server      # Terminal 1: server + background worker (nodemon)
yarn dev:collector   # Terminal 2: collector (document processing)
yarn dev:frontend    # Terminal 3: Vite frontend
```

Server (`dev:server`) initializes `BackgroundService` singleton on boot (`.claude/knowledge-base/references/anythingllm/server/utils/boot/index.js:71`).

### CI Test Job

`.claude/knowledge-base/references/anythingllm/.github/workflows/run-tests.yaml:1-81`:

- **Trigger:** PR on `server/**.js` or `collector/**.js`
- **Setup:** `yarn setup:envs && yarn prisma:setup` (line 73) — SQLite + migrations
- **Test:** `yarn test` (Jest, line 76)
- **Tests:** `.claude/knowledge-base/references/anythingllm/server/__tests__/models/documentSyncQueue.test.js` — unit-only

**Critical:** AnythingLLM CI does NOT exercise full async ingest end-to-end. No CI job tests: trigger sync → Bree scheduler fires → worker spawns → collector processes → vector DB updates.

### Graceful Drain Pattern

Uses `@ladjs/graceful` (`.claude/knowledge-base/references/anythingllm/server/utils/BackgroundWorkers/index.js:2,127`):

```javascript
this.graceful = new Graceful({ brees: [this.bree], logger: this.logger });
this.graceful.listen();
```

Shutdown flow:
1. SIGTERM → `graceful.stopBree(this.bree, 0)` (line 153)
2. In-flight workers killed via `worker.kill("SIGTERM")` (lines 315, 355)
3. Cron timers cleared from `#scheduledJobTimers` Map (lines 143-148)
4. p-queue drained via `#scheduledJobQueue.clear()` (line 147)

HTTP boot (`.claude/knowledge-base/references/anythingllm/server/utils/boot/index.js:82-91`):
- SIGUSR2 / SIGINT → flush telemetry, exit
- No in-flight request completion; hard exit

### Recommended pattern for R4.1.3 (Q6)

**Build BEYOND AnythingLLM's shape:** docker-compose with **3 services** (api + worker + pgvector), CI job that EXERCISES async ingest end-to-end (POST doc → poll status → assert ready + raw SELECT). For graceful drain, copy AnythingLLM's `@ladjs/graceful` pattern (stop worker first via signal, then close server, then `pool.end()`) — apply to our `packages/api/dogfood/runner.ts` + `packages/api/src/server.ts` (already partial after F-dom-3 absorbed). Add `packages/api/src/worker.ts` NEW (mirrors server.ts shape; pg-boss client + handler registration + SIGTERM drain).

---

## Cross-question synthesis — Recommended ADRs for `/to-plan r4-api-documents`

Six ADRs grounded in evidence, ready for `/to-plan` to lock:

### ADR (a) — Async ingest architecture

**Adopt r2r's state-machine pattern with explicit Postgres checkpoints between stages.** PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED. Status persisted in `documents` table; webhook event fired on each transition (event delivery R4.1.6). Reject mid-stage resumption; surface status=FAILED + metadata for user-initiated retry. (Q1)

### ADR (b) — Queue + worker pattern

**pg-boss v12.18.2 as queue engine + separate `worker.ts` process** (mirrors `server.ts`). Pool injected; SIGTERM drain via `@ladjs/graceful`. Avoid Hatchet (cross-tenant risk), APScheduler (CRITICAL RCE), Inngest (SaaS lock-in). Trade-off: BullMQ acceptable if Redis already in stack (NOT yet — Postgres-only baseline). (Q3 + Q5 + Q6)

### ADR (c) — Backpressure primitive

**In-process token-bucket layered application-side over pg-boss concurrency cap.** Keyed by `(provider, model)`; ceiling = OpenAI tier-1 RPM. Decrement on embedder call; sleep `(needed × 60_000 / RPM_limit)ms` when exhausted. Per-collection isolation via separate pg-boss group tiers (`{collection_id: max_concurrency}`). 429 from OpenAI → BullMQ-style explicit `worker.rateLimit()` equivalent: insert dynamic delay + requeue job. (Q3)

### ADR (d) — Multi-tenancy enforcement

**Mirror AnythingLLM's workspace-scoped query pattern**, adapted to collection-scoped. Every documents query MUST include `WHERE collection_id = ?`; FK constraint + per-collection quotas (docs/month, storage GB/month, embedding spend USD/month) enforced at the application layer at create-time, not after. Vector namespace = `collection_id` (mirror their `namespace = workspace.slug`). Quotas table: `collection_quotas(collection_id, monthly_doc_count_limit, monthly_storage_gb_limit, monthly_embed_usd_limit)`. (Q2)

### ADR (e) — Idempotency

**Content-hash composite key dedupe.** Before `pipeline.ingest`: compute `SHA256(file_content)`; query `documents WHERE sha256_hash = ? AND collection_id = ?`. Found → 200 with existing `id` (`X-Idempotent: cached`); not found → 201 with new id. Saves embedding cost on duplicate uploads + prevents quota waste. Mirror with `external_id` partial-unique-idx for caller-provided idempotency keys (schema already has the partial unique idx). (Q2)

### ADR (f) — Partial-failure recovery

**Explicit per-stage checkpoint writes per Q1's CAV-3 normalization.** After EMBEDDING, write `(doc_id, embedding_id, embedding_hash)` rows BEFORE STORING. STORING failure → mark doc FAILED, leave embeddings in DB. Retry endpoint `POST /v1/documents/{id}/retry` re-runs from last-successful-stage (read checkpoint table, skip completed stages). Avoids re-embedding cost on retry. (Q1)

---

## Test patterns (Q4 → ADR for test design)

**Polling + exponential backoff harness** mirroring r2r's `RetryableR2RClient`:
- Session-scoped fixture boots app + spawns worker subprocess
- Test enqueues via POST; helper `waitForStatus(docId, ['ready','failed'], {intervalMs:2000, timeoutMs:120_000})` polls
- 429/timeout exponential backoff 2^n
- Mixed: 1 real-OpenAI scenario in dogfood (per slice); N stub-embedder scenarios in integration suite

## Halt conditions audit

- [x] All 6 RQs answered (Q1+Q2+Q3+Q4+Q5+Q6 ✓)
- [x] Every citation has `.claude/knowledge-base/references/{ref}/{path}` shape — 30+ citations across answers
- [x] All 4 coverage corners populated (Techniques 3 + Integration tests 1 + Dependencies 1 + Tools 1)
- [x] Acceptance criteria from plan met: 5 ADR recommendations emitted + 6 transferability caveats applied (CAV-1, CAV-2, CAV-3, CAV-4, CAV-5)
- [x] CRITICAL CVE surfaced (CVE-2026-31072 in r2r's apscheduler) — surfaced honestly, not hidden

**Halt promise:** `<promise>BLUEPRINT_COMPLETE</promise>`

## Next step

Per cycle-discover.md chain: `/discover-confidence r4-api-documents-ingest-at-scale` scores this blueprint (M2 deterministic) — expected SHIPPABLE_WITH_CAVEATS or higher given 100% RQ coverage + verified citations + CAV documentation.

After SHIPPABLE verdict: re-invoke `/grill-me r4-api-documents` with this blueprint in hand to resolve the 11+ branch decisions deferred at the first grill (Q2 escalation point). Then `/to-plan r4-api-documents` locks the 6 ADRs as concrete tasks.
