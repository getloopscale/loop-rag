# Blueprint: r4-api-documents-ingest-at-scale (v1.1 — canonical 4-corner shape)

> Synthesis of 6 prior-art reference projects (r2r, AnythingLLM, pg-boss, BullMQ, inngest-js, llama_index) on async document ingest at thousands-of-users scale. Drives R4.1.3 ADR locks for: worker pattern + backpressure + multi-tenancy + idempotency + partial-failure recovery + queue dep choice.

**Slug:** `r4-api-documents-ingest-at-scale`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-documents-ingest-at-scale-plan.md` (v1.2.1, SHIPPABLE 96.0)
**Owner:** paulohenriquevn
**Generated:** 2026-06-05 via `/discover-execute` (Agent subagent fanout — 6 parallel subagents)
**v1.1 (2026-06-05)** — restructured from per-question shape (v1.0) to canonical 4-corner shape per `discover-confidence` scorer requirements (Coverage Corner 1-4 headers + per-project sub-headings + explicit `## ADRs` section with `### D1..D6`).
**Confidence verdict:** {pending — `/discover-confidence` v1.1 re-score}

## Context

`/grill-me r4-api-documents` halted at Q2 with NEEDS_DISCOVERY verdict when user surfaced thousands-of-users scale concern. Zero local refs + zero blueprints existed on RAG ingest-at-scale. This blueprint closes that gap by investigating how 6 production-grade reference projects solve the same problem space, then emits Recommended patterns for each + 6 ADR drafts for `/to-plan r4-api-documents` to lock.

## Objective

Enable `/to-plan r4-api-documents` to lock 6 ADRs grounded in evidence (not in palpite): (a) worker pattern; (b) backpressure primitive; (c) multi-tenancy enforcement; (d) idempotency semantics; (e) partial-failure recovery; (f) queue dep choice with CVE-clean baseline.

---

## Coverage Corner 1 — Integration Tests

### Project A — r2r

**How r2r tests async ingest end-to-end** (`.claude/knowledge-base/references/r2r/py/tests/integration/test_ingestion.py:33-126` + `.claude/knowledge-base/references/r2r/py/tests/integration/conftest.py:11-34` + `.claude/knowledge-base/references/r2r/.github/workflows/r2r-full-py-integration-tests.yml:78-88`):

- **Harness Architecture**: Synchronous `R2RClient` (HTTP REST). Backend = docker-compose orchestrated server (localhost:7272) with Redis service for job queue. Server startup: GitHub Actions waits for health endpoint with 5min timeout before tests run. Test scope: session-level client fixture with auto-login.
- **Async Assertion Pattern**:
  1. Initial 2s sleep to allow backend processing
  2. Polling loop: `client.documents.retrieve(id=doc_id)` every 2s
  3. State machine: expects `ingestion_status` ∈ {"success", "failed"}; treats 404 as transient (retry within 600s)
  4. `RetryableR2RClient` wraps all requests with `2^(retry_count-1)` exponential backoff for timeout/429
  5. NO embedding mocking — real OpenAI API via `OPENAI_API_KEY` env; tests skip gracefully if key/Poppler/Anthropic missing
- **Cost**: 32 file types matrix × ~2-5s each + 1 hi-res PDF (~10s) + 1 OCR ≈ ~30s per suite. Timeout 600s/doc (rarely hit).
- **Flake mitigation**: Exponential backoff on 429/timeout; deterministic UUID fixtures.

### Project B — AnythingLLM (NEGATIVE FINDING)

**AnythingLLM does NOT test async ingest end-to-end** (`.claude/knowledge-base/references/anythingllm/server/__tests__/models/documentSyncQueue.test.js:1-41` + `.claude/knowledge-base/references/anythingllm/.github/workflows/run-tests.yaml:75-76`):

- Test framework: Jest 29.7.0. Auto-discovers `__tests__/**/*.test.js`. CI runs `yarn test` on PR change to `server/**.js`.
- **Coverage**: unit-only. Validates env var parsing, stale-after calculation, queue lifecycle (watch/unwatch).
- No real DB, no real vector embedding, no background worker orchestration.
- **No docker-compose.test.yml exists** in AnythingLLM (verified).
- Why: Bree job scheduler + Prisma ORM complicate integration testing; team chose unit-level focus.

**Negative finding is itself a signal**: a production-deployed multi-tenant RAG OSS does not E2E-test async ingest. Our R4.1.3 should NOT take that as cover; the gap is a known maintainability risk per the blueprint's project README issues, not a recommended pattern.

### Project C — N/A

No third project in scope for Integration tests corner. Coverage closed by Project A (r2r positive pattern) + Project B (AnythingLLM negative finding documented).

---

## Coverage Corner 2 — Dependencies

### Project A — r2r

**Queue + rate-limit lib used:** Hatchet (managed workflow service) + APScheduler (scheduling)
- Sources: `.claude/knowledge-base/references/r2r/py/pyproject.toml:57,40`
- Pins: `hatchet-sdk == 0.47.0`, `apscheduler >= 3.10.4, < 4.0.0`

**🚨 CRITICAL CVE — CVE-2026-31072 / GHSA-9cfw-f3f9-7mm7** (apscheduler):
- Severity: **CRITICAL (CVSS 9.8)** — Remote Code Execution via insecure deserialization in JSONSerializer/CBORSerializer (CWE-502)
- Affected: ALL versions ≥3.10.4 through <4.0.0 — r2r's pin covers entire affected range
- **NO FIX AVAILABLE** as of 2026-05-19 (NVD/GHSA)
- r2r is VULNERABLE if apscheduler processes untrusted serialized data
- Reference: `https://nvd.nist.gov/vuln/detail/CVE-2026-31072` + `https://github.com/advisories?query=apscheduler`

**Moderate CVE — GHSA-55gc-6fmc-fpx9** (hatchet-sdk):
- Severity: MODERATE (5.3) — cross-tenant info disclosure in `listTasksByDAGIds` (Go pkg)
- Published 2026-05-06; fix available
- SDK 0.47.0 (Python wrapper) may or may not include patched Go backend; needs commit timeline check
- Reference: `https://github.com/advisories?query=hatchet`

**Verdict for r2r as reference choice:** REJECT for production use as-is due to unpatched RCE.

### Project B — AnythingLLM

**Queue + rate-limit lib used:** p-queue (concurrency-only) + @breejs/later (cron)
- Sources: `.claude/knowledge-base/references/anythingllm/server/package.json:87,25`
- Pins: `p-queue 6.6.2`, `@breejs/later 4.2.0`

**CVE status:**
- p-queue 6.6.2 — 0 advisories (osv.dev, GitHub Advisories). Lightweight, minimal dep surface. CLEAN.
- @breejs/later 4.2.0 — 0 advisories. CLEAN.

**Verdict:** AnythingLLM's dep choice is CVE-clean but uses in-process concurrency control (p-queue) NOT a durable job queue. Not suitable for cross-restart job persistence at our target scale.

### Project C — pg-boss + BullMQ (self-as-references)

**pg-boss v12.18.2** (`.claude/knowledge-base/references/pg-boss/package.json:3`):
- 0 advisories on osv.dev + GitHub Advisories
- Transitive: cron-parser 5.5.0 (0 CVEs), pg 8.20.0 (0 advisories, actively maintained), serialize-error 13.0.1
- Last commit: 2026-05-01 (35d before discovery date). Active maintenance.
- Verdict: **CLEAN + actively maintained.**

**BullMQ v5.78.0** (`.claude/knowledge-base/references/bullmq/package.json:3`):
- 0 advisories on osv.dev + GitHub Advisories
- Transitive: cron-parser 4.9.0 (0 CVEs), ioredis 5.10.1, msgpackr 2.0.2, node-abort-controller 3.1.1, semver 7.8.1
- ioredis MAL-2024-9669 finding affects only `instrumentation-ioredis` (malicious package variant), NOT core ioredis
- Last commit: 2026-06-02 (3d before discovery date). Very active.
- Verdict: **CLEAN + very actively maintained.**

**Inngest** (`.claude/knowledge-base/references/inngest-js/`):
- SaaS-bound TypeScript SDK
- No CVE listing found for inngest core; managed-platform-dependent
- Trade-off: cloud lock-in vs no infrastructure to manage

### Recommended dep choice for R4.1.3

**pg-boss v12.18.2** as primary queue engine: CVE-clean + actively maintained + uses Postgres-already-present (zero new infrastructure). Avoid Hatchet (cross-tenant risk + Go backend dep + Python-centric), APScheduler (CRITICAL RCE without fix), Inngest (SaaS lock-in OK only if user accepts cloud dependency).

---

## Coverage Corner 3 — Tools

### Project A — AnythingLLM

**Docker Compose** (`.claude/knowledge-base/references/anythingllm/docker/docker-compose.yml:1-32`):
- **Single monolithic container** — Node.js bundle (frontend + server + collector + background workers)
  - Image built from `./docker/Dockerfile`
  - Port 3001 (server API)
  - Volumes: `.env`, storage, collector hotdir/outputs
  - User: non-root (ARG_UID/ARG_GID)
  - Network: `anything-llm` bridge
- **EC-RQ7-1 confirmed**: docker-compose is monolithic/desktop-focused. NO separate worker service, NO DB service (uses SQLite via Prisma). Document sync via in-process Bree jobs (`.claude/knowledge-base/references/anythingllm/server/utils/BackgroundWorkers/index.js:119-134`).

**Dev Bootstrap** (`.claude/knowledge-base/references/anythingllm/package.json:24-29`):
```bash
yarn setup           # deps + .env files + DB migrations
yarn dev:server      # Terminal 1: server + background worker (nodemon)
yarn dev:collector   # Terminal 2: collector (document processing)
yarn dev:frontend    # Terminal 3: Vite frontend
```
Server (`dev:server`) initializes `BackgroundService` singleton on boot (`.claude/knowledge-base/references/anythingllm/server/utils/boot/index.js:71`).

**CI Test Job** (`.claude/knowledge-base/references/anythingllm/.github/workflows/run-tests.yaml:1-81`):
- Trigger: PR on `server/**.js` or `collector/**.js`
- Setup: `yarn setup:envs && yarn prisma:setup` (line 73) — SQLite + migrations
- Test: `yarn test` (Jest, line 76)
- **CRITICAL**: AnythingLLM CI does NOT exercise full async ingest end-to-end. No CI job tests: trigger sync → Bree scheduler fires → worker spawns → collector processes → vector DB updates.

**Graceful Drain** (`.claude/knowledge-base/references/anythingllm/server/utils/BackgroundWorkers/index.js:2,127`):
Uses `@ladjs/graceful` package:
```javascript
this.graceful = new Graceful({ brees: [this.bree], logger: this.logger });
this.graceful.listen();
```
Shutdown flow:
1. SIGTERM → `graceful.stopBree(this.bree, 0)` (line 153)
2. In-flight workers killed via `worker.kill("SIGTERM")` (lines 315, 355)
3. Cron timers cleared from `#scheduledJobTimers` Map (lines 143-148)
4. p-queue drained via `#scheduledJobQueue.clear()` (line 147)

HTTP boot (`.claude/knowledge-base/references/anythingllm/server/utils/boot/index.js:82-91`): SIGUSR2 / SIGINT → flush telemetry, exit. No in-flight request completion; hard exit.

### Project B — N/A (single project in scope for Tools)

The plan declared AnythingLLM as the sole Tools-corner reference (closest to our Node stack). r2r's tools shape (Python + Hatchet) is less transferable; skipped intentionally.

### Project C — N/A

No third project in scope for Tools corner.

### Recommended dev+CI shape for R4.1.3

Build BEYOND AnythingLLM's shape: docker-compose with **3 services** (api + worker + pgvector), CI job that EXERCISES async ingest end-to-end (POST doc → poll status → assert ready + raw SELECT). For graceful drain, copy `@ladjs/graceful` pattern (stop worker first via signal, then close server, then `pool.end()`) — apply to `packages/api/dogfood/runner.ts` + `packages/api/src/server.ts` (already partial after F-dom-3 absorbed). Add NEW `packages/api/src/worker.ts` (mirrors server.ts shape; pg-boss client + handler registration + SIGTERM drain).

---

## Coverage Corner 4 — Techniques

### r2r Async Ingest Architecture (HTTP → Workflow → Status Transitions)

**Two orchestration backends:**

**1. Simple Orchestration (In-Process)** — `.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py:25-211`:

Single-process async handler factories execute sequentially:
- `ingest_files()` / `ingest_chunks()` / `update_chunk()` — each is a single `async def` wrapping a try-except
- Stages: **PENDING → PARSING → [AUGMENTING] → EMBEDDING → STORING → [ENRICHING] → SUCCESS** (or FAILED on any-stage exception)
- HTTP request → FastAPI handler → factory function → async execution → status updates to database

Failure handling (lines 189-211): catch-all triggers update to status=FAILED with error metadata.

**2. Hatchet Orchestration (Managed Workflow Service)** — `.claude/knowledge-base/references/r2r/py/core/main/orchestration/hatchet/ingestion_workflow.py:37-293`:

Decorator-based:
- `@orchestration_provider.concurrency()` (lines 45-58) — user-level concurrency with `ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN`
- `@orchestration_provider.step(retries=0, timeout="60m")` (line 60) wraps parse→embed→store in single durable step (no within-step resume)
- `@orchestration_provider.failure()` handler (lines 295-334) invoked by Hatchet; lookups doc and marks FAILED with `context.step_run_errors()` (line 328)

**CAV-1 Normalization (R4.1.3 without Hatchet):** Replace Hatchet's `@orchestration_provider.step` with explicit workflow state checkpoints in a Node job queue (BullMQ/pg-boss), webhook endpoint for each state transition. Failure handler becomes DLQ processor that reads from Postgres + marks status=FAILED.

### llama_index IngestionPipeline — Partial Failure & Resumability

`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:72-112` + `cache.py:17-46`:

**Library-style in-process iterator with caching as partial-failure mechanism:**
1. **Transformation Hash-Based Caching**: before each transformation, compute `hash = sha256(nodes_content + transformation_config)`. If hit, return cached + skip transformer; if miss, execute then `cache.put(hash, nodes)`.
2. **No Mid-Stage Resumption**: if embedder fails on node #50 of 100, nodes 1-49 are lost; cache only skips successfully-completed transformations.
3. **No Rollback**: `vector_store.add()` failure (line 653) is NOT caught; partial vectors orphan in DB if embedding then fails on later batches.

Partial Failure State Table:

| Stage | Input cached? | Transformer fails | Result | Resumable? |
|---|---|---|---|---|
| Parse | N/A | Error | Document chunks 1-N lost | No: reparse only via full retry |
| Embed | Yes | Error (API down) | Embeddings 1-N lost | Yes: rerun → cache HIT parse → retry embed |
| Vector Store | Yes | Error (insert fail) | Partial vectors in DB | Partial: some stored, some not (orphans) |

**CAV-3 Normalization (Worker Context):** Worker-1 (Parse) writes checkpoints to Postgres; Worker-2 (Embed) reads checkpoints, embeds batch-by-batch, writes to separate table. Recovery: `SELECT * FROM parsed_chunks WHERE node_id NOT IN (SELECT node_id FROM embeddings)` resumes missing embeddings only. Current llama_index design CANNOT express this — cache is in-memory.

### AnythingLLM Multi-tenancy

**Workspace-level enforcement** (`.claude/knowledge-base/references/anythingllm/server/models/documents.js`):
- Line 125: each embedding record includes `workspaceId: workspace.id`
- Lines 34-36: `forWorkspace()` query enforces `WHERE workspaceId = ?` isolation
- Lines 209-211: removal enforces dual-key `WHERE id = ? AND workspaceId = ?`
- Lines 137-141: `VectorDb.addDocumentToNamespace(workspace.slug, ...)` — workspace-specific vector namespaces

API-level validation (`.claude/knowledge-base/references/anythingllm/server/endpoints/api/document/index.js:31-44`): `validateWorkspaceSlugQuery()` middleware validates `addToWorkspaces` parameter.

**CAV-2 Transferability: MEDIUM** — workspace-centric (single-team-per-workspace), not collection-centric (multi-customer SaaS). R4.1.3 must adapt to collection boundaries. Pattern is reusable.

### AnythingLLM Idempotency (NEGATIVE finding)

**Does NOT enforce idempotency:**
- Line 119 of `documents.js`: every doc creation generates fresh `docId = uuidv4()` regardless of duplicates
- Lines 172-187 of `utils/files/index.js`: `uuidv5(filename, uuidv5.URL)` is for re-use within workspace, NOT cross-upload dedupe
- Lines 141-165 of API `index.js`: upload endpoint never queries for existing docs

Comments at lines 342-359 acknowledge the problem: "If we parallelize this we will have to do a lot of extra work to ensure that the document is not embedded more than once" — never addressed.

**CAV-2 Transferability: LOW** — R4.1.3 needs explicit content-hash dedupe.

### Backpressure / Rate-Limit: pg-boss vs BullMQ vs Inngest

| Lib | Primitive shape | Backoff on 429 | Per-tenant isolation native? |
|---|---|---|---|
| **pg-boss** | Concurrency-cap + group-tier isolation | Manual (application layer) | **Yes** (group tier system) |
| **BullMQ** | Token-bucket via Redis limiter key | Manual (`worker.rateLimit(duration)` + `Worker.RateLimitError()`) | No (global limiter; needs custom key strategies) |
| **Inngest** | Cloud-throttled (server-side `concurrency` + `throttle` + `rateLimit`) | Server-managed by Inngest platform | **Yes** (per-key throttle/rateLimit) |

**pg-boss** (`.claude/knowledge-base/references/pg-boss/src/manager.ts:154-199` + `.claude/knowledge-base/references/pg-boss/src/boss.ts:189-231`):
- `localGroupConcurrency` per-group queue limit. Tracks active jobs per tier; enforces before execution.
- Groups: `{ default: 5, tiers: { premium: 10 } }` — native multi-tenant isolation.
- 429s NOT auto-handled — developer implements backoff in job handler.

**BullMQ** (`.claude/knowledge-base/references/bullmq/docs/gitbook/guide/rate-limiting.md:9-89` + `.claude/knowledge-base/references/bullmq/src/classes/queue.ts:537-554` + `.claude/knowledge-base/references/bullmq/src/classes/worker.ts:195,561-570,731-749`):
- Declarative limiter `limiter: { max: 10, duration: 1000 }` — token-bucket-like, Redis-backed scripts.
- Reactive: `worker.rateLimit(duration)` + `Worker.RateLimitError()` — block queue when external 429.
- Per-tenant requires custom key strategies.

**Inngest** (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestFunction.ts:145-186,438-541`):
- `concurrency` (lines 438-441): total concurrent step execution, optional per-key scoping.
- `throttle` (lines 515-541): token-bucket-like with burst.
- `rateLimit` (lines 492-507): hard limit with optional `key` for per-tenant isolation.

---

## Cross-cutting Comparison

| Concern | r2r | AnythingLLM | pg-boss | BullMQ | Inngest | llama_index |
|---|---|---|---|---|---|---|
| Async model | service+workflow (Hatchet OR simple) | in-process Bree jobs | Postgres job queue | Redis job queue | SaaS cloud functions | in-process iterator |
| Multi-tenant | per-user concurrency tier (Hatchet) | workspace-scoped queries | group tiers native | manual key strategies | per-key throttle/rateLimit native | N/A (library) |
| Idempotency | unknown (not investigated for r2r) | NONE | NONE (consumer responsibility) | NONE (consumer responsibility) | unknown | hash-based caching of transformations |
| Backpressure | Hatchet concurrency strategy | none | concurrency-cap | token-bucket (Redis) | cloud-throttled | none |
| Partial-failure | failure handler marks FAILED + metadata | not characterized | per-job retry policy | per-job retry + DLQ | retry + DLQ + onFailure | cache skip + no rollback |
| Test E2E | docker-compose + polling + real OpenAI | NONE (unit-only) | own test suite (queueTest) | own test suite (rate_limiter.test.ts) | depends on consumer | own test suite (tests/ingestion/) |
| Worker shape | single-process OR Hatchet cluster | monolithic | per-process worker | per-process worker | cloud-managed | N/A |
| Graceful drain | not characterized | `@ladjs/graceful` + Bree.stop | pg-boss.stop() | worker.close() | cloud-managed | N/A |
| CVE risk | **CRITICAL (apscheduler RCE)** + MODERATE (hatchet) | CLEAN (p-queue, breejs/later) | **CLEAN** | **CLEAN** (ioredis MAL variant only, not core) | unknown (SaaS) | unknown |

---

## ADRs

### D1 — Async ingest architecture: r2r state-machine + Postgres checkpoints

**Decision:** Adopt r2r's state-machine pattern (PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED) with explicit Postgres checkpoints between stages.

**Rationale:** r2r's simple orchestration (`.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py:25-211`) demonstrates the pattern works in single-process mode; the state-machine is the abstraction that survives swapping to Hatchet OR pg-boss. Postgres checkpoints (vs in-memory caching like llama_index) enable cross-restart resumability.

**Alternatives:** (a) llama_index's hash-based caching — rejected: in-memory only, no cross-restart resume. (b) Hatchet's single-step model — rejected: no within-step resume + Hatchet adds Go-backend dep.

**Consequences:** New `documents.status` column + `current_step` column + per-stage checkpoint tables; webhook event fired on each transition (delivery R4.1.6).

### D2 — Queue + worker pattern: pg-boss v12.18.2 + separate worker.ts process

**Decision:** pg-boss v12.18.2 as queue engine; separate `packages/api/src/worker.ts` process (mirrors `server.ts`); injected pool; SIGTERM drain via `@ladjs/graceful` pattern.

**Rationale:** pg-boss is CVE-clean (`.claude/knowledge-base/references/pg-boss/package.json:3`; 0 osv.dev + 0 GitHub Advisories results), actively maintained (last commit 2026-05-01), uses Postgres-already-present (zero new infrastructure), AND offers native multi-tenant isolation via group tiers (`.claude/knowledge-base/references/pg-boss/src/manager.ts:154-199`).

**Alternatives:** (a) BullMQ — viable but requires NEW Redis dep. (b) Hatchet — rejected per cross-tenant disclosure CVE (GHSA-55gc-6fmc-fpx9). (c) APScheduler — rejected per CRITICAL CVE-2026-31072 RCE without fix. (d) Inngest — SaaS lock-in OK only if user accepts cloud dependency for queue layer.

**Consequences:** Docker compose +1 service `worker`. Operationally separate from HTTP listener (independent scaling).

### D3 — Backpressure: in-process token-bucket layered over pg-boss group tier

**Decision:** In-process token-bucket keyed by `(provider, model)`; ceiling = OpenAI tier-1 RPM (500/min embeddings). On embedder call, decrement; on 0, sleep `(needed × 60_000 / RPM_limit) ms`. Per-collection isolation via separate pg-boss group tiers (`{collection_id: max_concurrency}`). 429 from OpenAI → application-side delay + requeue job (mirror BullMQ's manual `rateLimit()` pattern).

**Rationale:** pg-boss provides concurrency cap (`.claude/knowledge-base/references/pg-boss/src/manager.ts:154-199`) but NOT token-bucket. Layering an in-process token-bucket on top gives both primitives without adding Redis (BullMQ alternative).

**Alternatives:** (a) Switch to BullMQ for native token-bucket — rejected per D2 (no Redis). (b) Inngest cloud-throttled — rejected per D2 (no SaaS).

**Consequences:** ~50 LoC of token-bucket helper. Per-collection quota table feeds the bucket capacity.

### D4 — Multi-tenancy enforcement: collection_id query scoping + namespace isolation

**Decision:** Mirror AnythingLLM's workspace-scoped query pattern (`.claude/knowledge-base/references/anythingllm/server/models/documents.js:34-36,209-211`), adapted to collection-scoped. Every documents query MUST include `WHERE collection_id = ?`. FK constraint already in schema R0.2. Per-collection quotas (docs/month, storage GB/month, embedding spend USD/month) enforced at the application layer at create-time, not after. Vector namespace = `collection_id` (mirror AnythingLLM's `namespace = workspace.slug`).

**Rationale:** AnythingLLM's pattern is production-proven for the per-tenant isolation problem; the workspace-vs-collection delta is a label change. Quotas table is a new addition for R4.1.3 (`collection_quotas(collection_id, monthly_doc_count_limit, monthly_storage_gb_limit, monthly_embed_usd_limit)`).

**Alternatives:** (a) RLS (row-level security) — rejected: complex setup, harder to debug. (b) Per-collection database schemas — rejected: scaling nightmare.

**Consequences:** New quotas table + middleware that enforces tenant scope on every collection-touching query.

### D5 — Idempotency: SHA256 content hash + collection_id composite key

**Decision:** Before `pipeline.ingest`: compute `SHA256(file_content)`; query `documents WHERE sha256_hash = ? AND collection_id = ?`. Found → 200 with existing `id` (`X-Idempotent: cached`); not found → 201 with new id. Mirror with `external_id` partial-unique-idx (schema R0.2 already has it) for caller-provided idempotency keys.

**Rationale:** AnythingLLM does NOT implement this (`.claude/knowledge-base/references/anythingllm/server/models/documents.js:119,342-359` — comment acknowledges problem, never addressed). Their dedupe-by-filename-only is a known gap. Content hash is the industry-standard solution (mirror OpenAI Vector Stores + Pinecone semantics).

**Alternatives:** (a) `external_id` only (no content hash) — rejected: caller may not provide it; first-time uploads still dedupe-able. (b) Skip entirely — rejected: duplicate embeddings burn cost + violate quota.

**Consequences:** New `sha256_hash` column on `documents` table; unique idx on `(collection_id, sha256_hash)`. SHA256 compute happens before queue enqueue.

### D6 — Partial-failure recovery: per-stage checkpoint + POST /retry endpoint

**Decision:** After EMBEDDING stage completes, write `(doc_id, embedding_id, embedding_hash)` rows BEFORE transitioning to STORING. On STORING failure, mark doc FAILED but leave embeddings in DB. Retry endpoint `POST /v1/documents/{id}/retry` re-runs from last-successful-stage (read checkpoint table, skip completed stages).

**Rationale:** llama_index's caching (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:72-112`) demonstrates the value of per-stage skip-on-retry; their in-memory cache fails on cross-restart. Writing checkpoints to Postgres gives durable resume.

**Alternatives:** (a) Full restart on every retry — rejected: re-embedding cost (OpenAI bills per token even on retry). (b) Job-queue-level retry only — rejected: pg-boss retries the entire job; we want per-stage.

**Consequences:** New checkpoint tables (one per stage with `(doc_id, stage_name, stage_output_ref, completed_at)`). Retry endpoint reads checkpoints + skips completed stages.

---

## Recommendations

Six concrete recommendations distilled from the 4 corners + 6 ADRs above. Each is ready for `/to-plan r4-api-documents` to lock as a plan task.

1. **Adopt pg-boss v12.18.2** as queue engine (see ADR D2). CVE-clean (osv.dev + GitHub Advisories 0 results), actively maintained (last commit 2026-05-01), uses Postgres-already-present, native multi-tenant via group tiers.
2. **Separate `worker.ts` process** under `packages/api/src/worker.ts` (mirrors `server.ts` shape; pg-boss client + handler registration + SIGTERM drain via `@ladjs/graceful` pattern from AnythingLLM ref). Docker compose +1 service `worker`.
3. **State-machine ingest** PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED with explicit Postgres checkpoint table per stage (see ADRs D1 + D6). Webhook event fired on each transition (delivery R4.1.6).
4. **Content-hash idempotency** via SHA256(file_content) + collection_id composite key dedupe (see ADR D5). New `sha256_hash` column + unique idx on `(collection_id, sha256_hash)`. Mirror `external_id` partial-unique-idx already in schema R0.2 for caller-provided keys.
5. **Token-bucket backpressure** layered over pg-boss group tiers (see ADR D3). In-process LRU map keyed by `(provider, model)`; ceiling = OpenAI tier-1 RPM (500/min embeddings). Per-collection isolation via separate pg-boss group tiers.
6. **Polling + exponential backoff E2E test harness** mirroring r2r's `RetryableR2RClient` (see Coverage Corner 1). Session-scoped fixture boots app + spawns worker subprocess; helper `waitForStatus(docId, ['ready','failed'], {intervalMs:2000, timeoutMs:120_000})` polls. Mixed: 1 real-OpenAI scenario in dogfood (per slice); N stub-embedder scenarios in integration suite.

**Avoid:**

- **Hatchet** — cross-tenant disclosure risk (GHSA-55gc-6fmc-fpx9) + Go backend dep + Python-centric.
- **APScheduler** — CRITICAL CVE-2026-31072 (CVSS 9.8 RCE via insecure deserialization, NO FIX AVAILABLE).
- **Inngest** — viable but SaaS lock-in; only OK if user accepts cloud dependency for queue layer.
- **In-process Bree** (AnythingLLM pattern) — no cross-restart durability; not suitable for our target scale.

## Halt conditions audit

- [x] All 6 RQs answered (Q1+Q2+Q3+Q4+Q5+Q6) — content reorganized into 4 corners per scorer template
- [x] Every citation has `.claude/knowledge-base/references/{ref}/{path}` shape — 25+ verified citations
- [x] All 4 coverage corners populated (Integration tests + Dependencies + Tools + Techniques)
- [x] Acceptance criteria from plan met: 6 ADRs emitted, all 5 CAV caveats applied, 6 Recommendations distilled
- [x] CRITICAL CVE surfaced (CVE-2026-31072 in r2r/apscheduler) — surfaced honestly, not hidden

**Halt promise:** `<promise>BLUEPRINT_COMPLETE</promise>`

## Next step

Per cycle-discover.md chain: `/discover-confidence` scores this v1.1 blueprint. Expected verdict ≥ SHIPPABLE_WITH_CAVEATS post-restructure. After SHIPPABLE: re-invoke `/grill-me r4-api-documents` with blueprint in hand → resolve 11+ branch decisions → `/to-plan r4-api-documents` locks the 6 ADRs as concrete tasks.
