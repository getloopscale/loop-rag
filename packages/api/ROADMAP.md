# `looprag-api` — Roadmap

> REST API server for `looprag`. Hono + `@hono/zod-openapi`. Being built as part of Phase 4 (R4.1) of the repo macro roadmap (the root `CLAUDE.md` was removed from version control).

**Status (2026-06-20, `v0.0.0-rc.28`):** Full RAG core + auth/tenancy cross-cutting + architecture-audit hardening, shipped to `main`. Consolidated state (rc where each one was cut):
- **R4.1.1** Collections in-memory baseline **DONE** (rc.9);
- **R4.1.2** Collections + Postgres (DIP via `createApp({pool})`) **DONE** (rc.10);
- **R4.1.3** Documents async ingest (6 endpoints + pg-boss + state-machine + SHA256 idempotency) **DONE** (rc.11);
- **`r4-api-worker-pipeline-wiring`** (real pipeline) **DONE** (rc.12);
- **R4.1.4** Retrievals (vector MVP + 7-op filter + DI seam) **DONE** (rc.13);
- **R4.1.5** Answers (full RAG via `pipeline.answer` + `createApp({llmProvider})`) **DONE** (rc.14);
- **R4.1.6** Webhooks (HMAC-SHA256 + retry/backoff + DLQ + delivery audit) **DONE** (rc.15);
- **`r4-api-auth-baseline`** (Bearer `AuthVerifier` middleware) **DONE** (rc.17);
- **`r4-api-openapi-public`** (`GET /v1/openapi.json` 3.1) **DONE** (rc.29: 36 operations in the spec, all 8 domains registered via `createRoute`+`registerPath` (register-only, ADR D1/0004) + `bearerAuth` scheme; healthz auth-exempt);
- **`r4-api-rate-limiting`** (sliding-window in-memory + 429/Retry-After) **DONE** (rc.19);
- **`r4-api-workspace-isolation`** (`workspaces`/`api_keys`, `workspace_id` scoping, IDOR closed) **DONE** (rc.26);
- **`r4-api-workspace-members`** (members + roles owner/admin/member, `requireRole`, endpoints api_keys/members) **DONE** (rc.26);
- **`r5-api-server-structure-reorg`** (reorg behavior-preserving: M1/M2/L1/L2/L3 from the audit) **DONE** (rc.27);
- **`r6-api-webhook-outbox`** (idempotent reconciler; closes the H1 crash window) **DONE** (rc.27);
- test/dev-tooling hygiene (integration suite 44/44, migration journal `idx:2`, lint covering `tests/`) **DONE** (rc.28);
- **R4.1.7 chunks** (`GET /v1/documents/{id}/chunks` + `/v1/chunks/{id}`) **DONE** (included in the spec in rc.18).

`looprag-api` version (`packages/api/package.json`): `0.0.0-rc.0` (not versioned per package; follows the macro tag). Latest git tag: **`v0.0.0-rc.29`**. **Next candidates (not shipped, see § Active backlog):** **R4.1.7 elements** (next eligible, no blocker), `r4-api-error-handling` (global `app.onError`, Rule-of-3 reached), `r4-api-observability` (OTel, blocked by R2.4), `r4-api-worker-horizontal-scale`. See [release record rc.29](../../.claude/knowledge-base/releases/v0.0.0-rc.29-release.md).

## Principles

- **One endpoint per Zod contract.** Every REST route reuses the library schema (`looprag-contract`) as source of truth for request/response. No parallel types.
- **Auto-generated OpenAPI.** `@hono/zod-openapi` produces `/openapi.json` automatically. **Current state (2026-06-20, rc.29)**: `GET /v1/openapi.json` (OpenAPI 3.1) documents **all 36 `/v1` operations**. The 8 domains (collections / documents / documents-content / retrievals / answers / webhooks / api_keys / members) were registered via `createRoute(...)` + `app.openAPIRegistry.registerPath(...)` (**register-only**, ADR D1/0004: handlers remain `app.get/post`, zero behaviour change. `app.openapi` is not used because it would mount request validators that would break the bespoke 422s). `bearerAuth` security scheme declared; protected routes set `security`; `healthz` + `openapi.json` auth-exempt. Slice `r4-api-openapi-public` **COMPLETE (rc.29)**.
- **Slices by domain, not by endpoint.** One slice delivers ALL endpoints of ONE domain (CRUD + related webhooks), instead of sprinkling a POST here and a GET there. Reduces orphans and forces a revisit of the domain.
- **Pipeline reuse.** `/documents` POST consumes `looprag/pipeline.ingest`; `/retrievals` POST consumes `pipeline.query`; `/answers` POST consumes `pipeline.answer`. Zero re-implementation.
- **DIP at the integrations.** Postgres pool, embedder and LLM provider are injected into `createApp(options)`, not hard-coded. Stub providers for CI/test.

## Map: Domain → Endpoints → Schemas → Tables

Each row corresponds to a Zod contract directory in [`packages/contract/src/`](../contract/src/) and to the matching integration test in [`packages/core/tests/integration/`](../core/tests/integration/).

| Domain (lib) | Planned REST endpoints | DB tables | Pipeline consumed | Contract schemas reused |
|---|---|---|---|---|
| `collection` | POST `/v1/collections` · GET (list+by_id) · PATCH · DELETE | `collections` | — | `Collection`, `CreateCollectionParams` |
| `document` | POST `/v1/documents` (raw + from_url) · GET (list+by_id, status polling) · PATCH (raw/from_url/metadata) · DELETE (cascade) | `documents`, `chunks`, `embeddings` | `pipeline.ingest` | `Document`, `CreateDocumentRawParams`, `CreateDocumentFromUrlParams`, `UpdateDocument*`, `PatchDocumentMetadataParams`, `DocumentStatus` (4-state: pending/processing/ready/failed), `Mode` (TextualMode + VideoMode + MediaModeParam) |
| `chunk` | GET `/v1/documents/{id}/chunks` (paginated) · GET `/v1/chunks/{id}` | `chunks` | — | `Chunk`, `ChunkMetadata` |
| `retrieval` | POST `/v1/retrievals` (`strategy: vector\|keyword\|hybrid`: **all 3 shipped** rc.32 via a dispatching retriever; `r4-api-hybrid-retrieval`) | `chunks`, `embeddings` | `pipeline.query` (vector/keyword/hybrid) | `RetrieveParams`, `RetrievalResponse`, `RetrievalStrategy`, `MetadataFilter`, `ScoredChunk` |
| `answer` | POST `/v1/answers` (sync) + **POST `/v1/answers/stream` (SSE, shipped rc.33, `r4-api-answers-streaming`)** | none | `pipeline.answer` + `pipeline.answerStream` | `Answer`, `Citation`, `CreateAnswerParams`, `AnswerDelta` |
| `element` | GET `/v1/documents/{id}/elements` or nested in chunks | (FK in `chunks`) | none | `Element`, `Location` |
| `webhook` | POST/GET/DELETE `/v1/webhook_endpoints` · GET `/v1/webhook_deliveries` (audit) | `webhook_endpoints`, `webhook_deliveries` | Listener pattern in `pipeline.ingest` + documents/collections lifecycle | `Endpoint`, `Payload`, `EventType` (8: `document.created/status_changed/deleted`, `collection.created/updated/deleted/limit_exceeded`, `reserved`) |

**Internal components** (`loaders`, `chunkers`, `embedders`, `retrievers`, `llm-providers`, `pipeline`) do NOT become direct endpoints. They are consumed through the endpoints above.

## Slicing by domain

Each slice below is a future invocation of `/auto-plan {slug}`. Slugs are prefixed with `r4-api-` to tell them apart from the other pieces of macro Phase 4 (R4.2 TS SDK, R4.3 Python SDK, etc).

### R4.1.1 — Collections (in-memory baseline) · **DONE**

- Endpoints: POST `/v1/collections` (done) + close-out commit `8ec7e68` GET (list + by_id) + PATCH + DELETE + 404 paths. Contract tests 4 → 14 (4 POST + 2 GET list + 2 GET by_id + 3 PATCH + 3 DELETE).
- Persistence: in-memory `Map<string, Collection>` (replaced by Postgres in R4.1.2).
- Gate met: `pnpm --filter looprag-api dogfood-run` → `DOGFOOD_PASS` + scenario `s001-collection-crud` (8 sub-cases real HTTP, full CRUD).
- Slug: `r4-api-collections-baseline`. Shipped without a formal `/auto-plan` (commits `8fcb0c5..f784ee8` + `4bcad22`/`8ec7e68`); decision recorded in the R4.1.1 note of CHANGELOG `[Unreleased]`.

### R4.1.2 — Collections + Postgres — **Done (2026-06-05)**

- Replaced the in-memory `Map` with `PostgresCollectionsRepository` via Drizzle against the `collections` table (schema R0.2 reused).
- Optional pool injected into `createApp({pool})` via DIP; in-memory fallback preserved (contract tests rc.9 baseline 14/14 GREEN without a DB).
- `packages/api/src/server.ts` (prod entry) reads `LOOPRAG_PG_URI`, creates the Pool, injects it + the SIGTERM handler calls `pool.end()`. EC-3 absorbed (closed the data-loss-in-prod risk).
- Gate met: (a) `pnpm --filter looprag-api test:integration` → 10/10 GREEN against real pgvector (8 mirror contract + 1 persistence_roundtrip via raw SELECT + 1 EC-2 synthetic-name invariant); (b) `SLICE_SLUG=r4-api-collections-pg pnpm --filter looprag-api dogfood-run` → DOGFOOD_PASS with 9/9 sub-cases passed (evidence in `.claude/knowledge-base/dogfood/evidence/2026-06-05-162523-r4-api-collections-pg/`); (c) bare `pnpm dogfood-run` → DOGFOOD_PASS (rc.9 backward compat preserved, sub-case 9 skipped-as-passed when the env gate is off).
- Slug: `r4-api-collections-pg`. Plan attested SHA `0daeca65...60604b`, verdict SHIPPABLE 98.0. Commits: 52c4107 (deps + subpath) · ba70df8 (PostgresRepo + async interface) · 6d771da (createApp pool + server.ts EC-3) · c6d1dab (vitest.integration config + helpers) · bf259c3 (10 integration scenarios) · 4f03a40 (dogfood sub-case 9) · 2a523c6 (runner pool injection).

### R4.1.3 — Documents (DONE 2026-06-06; worker pipeline closure via `r4-api-worker-pipeline-wiring` DONE 2026-06-07)

- **Status**: DONE (2026-06-06) — async ingest path shipped at thousands-of-users scale. Initial slice cut shipped a placeholder `executeStage` gated by `LOOPRAG_ALLOW_PLACEHOLDER_WORKER=1` (fail-closed boot). The real `pipeline.ingest` worker composition was delivered by follow-up slice **`r4-api-worker-pipeline-wiring`** (DONE 2026-06-07 — see block below); placeholder gate removed in rc.12.
- **6 endpoints shipped**: POST `/v1/documents/raw` + POST `/v1/documents/url` (with EC-1 SSRF guard via `assertPublicUrl` BEFORE fetch) + GET `/v1/documents` (?collection_id= filter) + GET `/v1/documents/:id` + PATCH `/v1/documents/:id` + DELETE `/v1/documents/:id` (EC-3 status='deleting' transition + cascade). POST `/v1/documents/:id/retry` deferred → backlog `r4-api-documents-retry-endpoint`.
- **MVP**: only `mode: 'fast'` (per EC-23 of the lib); `hi_res`/`agentic_ocr` schema validation deferred → backlog `r4-api-documents-mode-validation`.
- **Gate met**: (a) `SLICE_SLUG=r4-api-documents LOOPRAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter looprag-api dogfood-run` → **DOGFOOD_PASS** (score_cap 100, 2 scenarios, 0 regressions); s002 ships 4 sub-cases including `persistence_roundtrip_pg` via independent `pg.Client` raw SELECT; (b) `pnpm --filter looprag-api test:integration` → **24/24 GREEN** (15 collections-pg + 9 documents-pg); EC-2 race scenario proves concurrent POST x5 same content → all return same id + exactly 1 Postgres row via partial unique idx `documents_collection_sha256_unique`; (c) `pnpm --filter looprag-api test` → **103/103 contract** PASS.
- **EC absorptions**: EC-1 SSRF, EC-2 race recovery (real Postgres + Drizzle .cause unwrap), EC-3 DELETE coordination via 5-state machine + worker self-abort.
- **Architectural notes**: pg-boss ^10.4.2 (Node-20-compatible; v11+ deferred → backlog `r4-api-pg-boss-major-bump`); in-tree `graceful-drain.ts` replacing `@ladjs/graceful` per Rule 9 exception (c); single-worker MVP cap (`docker-compose.yaml` worker `replicas: 1` per EC-4) — multi-worker scale-out → backlog `r4-api-worker-horizontal-scale` (Postgres-backed `rate_buckets` SELECT FOR UPDATE).
- **Slug**: `r4-api-documents`. Plan v1.3 (after 3 revisions: v1.0→v1.1 absorbed 5 MUST FIX edge cases; v1.1→v1.2 swapped @ladjs/graceful for in-tree drain; v1.2→v1.3 pg-boss pin bump after Node-engine ERR_PNPM_UNSUPPORTED_ENGINE at halt-loop iter 2). Plan-confidence verdict SHIPPABLE_WITH_CAVEATS 86.8.
- **Deferred backlogs surfaced** (8 total — track in backlog grid below or future ROADMAP cycles): `r4-api-documents-retry-endpoint`, `r4-api-documents-delete-cancel-optimization`, `r4-api-documents-mode-validation`, `r4-api-worker-pipeline-wiring`, `r4-api-sha256-backfill`, `r4-api-pg-boss-major-bump`, `r4-api-parsing-retry-once-only`, `r4-api-dogfood-worker-subprocess`.

### R4.1.3-followup — `r4-api-worker-pipeline-wiring` (READY_TO_MERGE 2026-06-07)

- **Status**: READY_TO_MERGE (2026-06-07 pass-3): first slice that delivers the production-ready story for async document ingest. Replaces the placeholder `executeStage` in `packages/api/src/worker.ts` with a real `looprag` composition via 4 stage closures (`parseStage` / `chunkStage` / `embedStage` / `storeStage`) atomically extracted to `looprag/pipeline`.
- **Lib changes**: 4 stage closures extracted (`parseStage`, `chunkStage`, `embedStage`, `storeStage`); `ingestImpl` rewritten as a thin orchestrator (input-boundary guards EC-3/EC-4/EC-10); `IngestInput.doc_id` NOW REQUIRED (Q7, BREAKING controlled: the only in-tree consumer is `e2e.test.ts`).
- **API changes**: `worker.ts` switch routes to lib stage closures via `worker-stage-executor.ts` (NEW composition root); AbortController + `setInterval(500)` status poll (F-inf-5 re-entrancy guard); F-inf-2 catch lane with pending→failed transition (including state-machine extension); F-inf-4 env-knob fail-fast validation; F-dom-pipe-NEW-1 empty-content + whitespace 422 rejection before enqueue; EMBEDDINGS_DIM parity guard; LOOPRAG_ALLOW_PLACEHOLDER_WORKER env gate REMOVED.
- **Gate met (Goal v1.2 renegotiated per Option B)**: integration-test level closure: `packages/rag/tests/integration/pipeline/store-stage.integration.test.ts` (4 tests, ON CONFLICT idempotency + EC-3 + EC-8) + `packages/api/tests/integration/worker-pipeline-abort.integration.test.ts` (slow-embedder + mid-flight DELETE proves AbortController chain) GREEN against real pgvector. **DOGFOOD-level closure deferred** to backlog `r4-api-dogfood-worker-subprocess` (runner injects a fake queue, closure requires a subprocess spawn).
- **Cumulative absorption (4 review passes)**: 7 BLOCKER + 14 HIGH + 7 MEDIUM resolved in code + ~50 LOW/INFO documented + 4 new backlog entries (`r4-api-dogfood-worker-subprocess`, `r4-api-worker-handler-boot-split`, `r4-api-worker-pipeline-ctx-typed-envelopes`, `r4-api-embedder-swap-matryoshka`). Edge-case coverage 6/11 → **11/11 (100%)**. Test surface +6 unit files / +6 unit tests + 3 todos / +1 api-integration file / +2 api-integration tests.
- **Slug**: `r4-api-worker-pipeline-wiring`. Plan evolved v1.0 → v1.5 (5 amendments documented inline). Reviews: `r4-api-worker-pipeline-wiring-review-2026-06-06.md` (NEEDS_FIXES 73 findings) → pass-1 (NEEDS_FIXES 46) → pass-2 (NEEDS_FIXES 25) → pass-3 (**READY_TO_MERGE 18**, 0 critical). Key commits: fbd178b (v1.2 BLOCKER) · e4dcd72 (v1.3 HIGH) · 78f5eb4 (MEDIUM triage) · 3aee6c6 (v1.4 re-review) · 9f50ad2 (v1.5 state-machine + whitespace).

### R4.1.4 — Retrievals · **DONE (2026-06-07)**

- POST `/v1/retrievals` with `strategy: 'vector'|'keyword'|'hybrid'`, `top_k`, `filter` (MetadataFilter JSONB), `collection_id`.
- **keyword + hybrid shipped (rc.32, `r4-api-hybrid-retrieval`)**: a dispatching retriever (`providers/retriever-selection.ts`) routes to the lib's vector/keyword(FTS)/hybrid(RRF) retrievers; 501 gate removed. Scores are per strategy (cosine / ts_rank / RRF).
- **reranking shipped (rc.34, `r4-api-reranking`)**: `rerank=true` reorders by cross-encoder (R2.2) in `/v1/retrievals`, `/v1/answers` and `/v1/answers/stream`; `selectReranker` (stub default, `LOOPRAG_RERANKER=local` opt-in); `rerank_score` populated, `RerankerError`→503/`event:error`.
- SMART Goal gate **MET** (integration-test): `packages/api/tests/integration/retrievals-pg.integration.test.ts`. 5 chunks seeded via `pipeline.ingest` + POST retrieval with an identical query → `results.length === 5` AND `results[0].score > 0.7` AND `results[0].text === seededQuery` (EC-6: stub embedder + identical text ⇒ cosine = 1.0).
- Sub-gate `latency_p95 < 500ms` + real corpus DEFERRED to s003 dogfood (placeholder `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/` declares the slot; scenario.ts ships in a follow-up).
- 7 ADRs absorbed (D1 flat body / D2 top_k 5..50 / D3 7-op filter MVP / D4 reuse `createVectorRetriever` zero SQL reimpl / D5 ZERO net-new deps / D6 `createApp({embedder, retriever, collectionsRepository})` DI seam / D7 integration test pattern designed not borrowed). 5 MUST-FIX absorbed (EC-1 empty `$in` throw; EC-2 whitespace query → 400; EC-3 embedder failure recovery; EC-4 empty `collection_id` → 422; EC-5 `$and` depth cap).
- Slug: `r4-api-retrievals`. Plan: `.claude/knowledge-base/plans/r4-api-retrievals-plan.md` (SHIPPABLE 91.2).

### R4.1.5 — Answers · **DONE (2026-06-07)**

- POST `/v1/answers` (full RAG; `pipeline.answer`). Non-streaming.
- LLM provider injected into `createApp({llmProvider})`: default OpenAI via env, stub for CI. DI seam helper `_internal/llm-provider-selection.ts` (≤30 LoC) mirrors rc.13 `_internal/embedder-selection.ts` (ADR D6). Worker does NOT consume it (D7 asymmetry: ingest path-only).
- **SSE streaming shipped (rc.33, `r4-api-answers-streaming`)**: `POST /v1/answers/stream` bridges `pipeline.answerStream` → `streamSSE` (events `delta`*→`citations`→`done`; error after open as `event: error`; abort→AbortSignal; `X-Accel-Buffering: no`). Sync endpoint untouched.
- SMART Goal gate **MET** (integration-test): `packages/api/tests/integration/answers-pg.integration.test.ts`: 5 chunks seeded via `pipeline.ingest` + stub LlmProvider injects top-1 `[shortId]` marker → `body.answer` non-empty AND `body.citations.length >= 1` AND `body.citations[0].chunk_id === body.retrieved_chunks[0].id`. EC-1 prompt-format pin absorbed (silent-flakiness guard against lib prompt drift).
- Sub-gate `latency_p95 < 500ms` + real-OpenAI smoke DEFERRED to s004 dogfood (placeholder `packages/api/dogfood/scenarios/s004-answer-with-citations/` declares the slot; scenario.ts ships in a follow-up).
- 7 ADRs absorbed (D1 flat single-Zod body / D2 reuse `pipeline.answer` zero RAG reimpl / D3 error classification mirrors rc.13 + LlmProviderError + PipelineError / D4 reuse lib `AnswerSchema` + `CitationSchema` / D5 integration test stub LLM + real pgvector / D6 `selectLlmProvider` _internal extraction / D7 worker asymmetry). 1 MUST-FIX absorbed (EC-1 stub-LLM prompt-format pin).
- Slug: `r4-api-answers`. Plan: `.claude/knowledge-base/plans/r4-api-answers-plan.md` v1.2 (SHIPPABLE_WITH_CAVEATS 70).

### R4.1.6 — Webhooks · **DONE (rc.15)** · hardened rc.27 (r6 outbox reconciler)

- POST/GET/PATCH/DELETE `/v1/webhook_endpoints`; GET `/v1/webhook_deliveries` (read-only audit).
- Delivery system: background worker (`boss.work('webhook_delivery', ...)`) signing the payload with HMAC-SHA256 (`x-loopscale-webhook-signature: t=<unix>&s=<hex>`, ADR D1); exponential retry via pg-boss `retryBackoff: true, retryLimit: 5, retryDelay: 2, expireInSeconds: 60`; first-class DLQ via `deadLetter: 'webhook_delivery_dlq'` (ADR D2).
- Events fired from collections handlers (POST/PATCH/DELETE → `collection.created/.updated/.deleted`) + document ingest worker status transitions (`document.status_changed` via extended `WebhookDeliveryWriter`, ADR D7).
- SMART gate: `packages/api/tests/integration/webhooks-document-created.integration.test.ts` (`describe.todo`: skeleton committed; body lands when `LOOPRAG_PG_URI` + pg-boss available in test env).
- EC-1 (SSRF) DOCUMENTED as a Drawback: SSRF guard reuses `url-safety.ts` pattern at delivery time (follow-up slice). EC-2 (DLQ queue creation) ABSORBED at boot. EC-3 (`timingSafeEqual` length guard) ABSORBED. EC-4 (`document.deleted`) reserved-but-not-emitted for v1.
- Zero new runtime deps (ADR D4: `node:crypto.createHmac` + Node 20 native `fetch`).
- Slug: `r4-api-webhooks`. Plan: `.claude/knowledge-base/plans/r4-api-webhooks-plan.md` v1.1.
- **28 test files / 279 tests (+73 from this slice) + 315 rag tests GREEN. Typecheck + lint clean.**

### R4.1.7 — Chunks + Elements (read-only) · **DONE (chunks rc.18; elements rc.30)**

- **DONE**: GET `/v1/documents/{id}/chunks` (paginated) + GET `/v1/chunks/{id}`: `packages/api/src/server/handlers/chunks.ts`, registered in `app.ts`, with `createRoute` in `/v1/openapi.json` (rc.18).
- **DONE (rc.30)**: GET `/v1/documents/{doc_id}/elements` (cursor-paginated) + GET `/v1/elements/{id}`: native pipeline that extracts structured elements (title/text/code/table/figure) with `char_index` (text) or `bbox` (PDF) location. `ElementExtractor` (DIP) + 4 native extractors (mdast/hast/text/unpdf), `elements` table (migration 0006) + `ElementsRepository`, extraction at the document creation boundary (best-effort), read-only API mirroring chunks. Zero external services (`remark-gfm` is a native parser). PDF bbox proven in isolation; bbox-via-ingest deferred (unpdf worker conflict, backlog `r4-api-elements-pdf-bbox-ingest-unpdf-worker`). Slug: `r4-api-elements`.
- Blocker: R4.1.3 (satisfied).

### R4.1.8 — Multi-tenancy + RBAC · **DONE (rc.26)**

It was not in the original slicing; it emerged as a prerequisite for public exposure (resolves A1 + A2). Two slices:

- **`r4-api-workspace-isolation`** (rc.26): `workspaces` + `api_keys` tables (key stored as SHA-256 hash), `workspace_id` column in `collections`/`documents`/`webhook_endpoints`, collection name unique per workspace. Auth resolves a `Principal { workspaceId }`; legacy `LOOPRAG_API_KEY` → `default` workspace. Cross-workspace access by ID → **404 (IDOR closed, OWASP A01)**. Removed the `LOOPRAG_ACK_NO_AUTH` boot guard.
- **`r4-api-workspace-members`** (rc.26): `users` + `workspace_users` tables (role `owner`/`admin`/`member`), `api_keys.user_id`. `Principal` carries `{ workspaceId, userId, role }`; `requireRole(min)` middleware → `403 insufficient_role`. Endpoints gated at `admin`+: `POST/GET/DELETE /v1/api_keys`, `GET/POST/PATCH/DELETE /v1/members` (invariant: a workspace always keeps ≥ 1 owner). RAG endpoints remain open to any member.

### Architecture-audit follow-ups · **DONE (rc.27)**

Architecture audit (`architect-output/codebase-architect-report.md`, 87/100, KEEP), all points resolved:

- **`r5-api-server-structure-reorg`** (rc.27): behavior-preserving reorg. Dissolves `lib/` + `_internal/` into folders by responsibility (`webhooks/ providers/ queue/ ingest/ persistence/ shared/`), consolidates middleware, extracts `worker-types.ts` (madge 0 cycles), adds the `CheckpointsRepository` port. Resolves M1/M2/L1/L2/L3.
- **`r6-api-webhook-outbox`** (rc.27): idempotent reconciler that recovers orphaned deliveries (`enqueued_at` column + partial index, `FOR UPDATE SKIP LOCKED`, `singletonKey`). Closes the H1 crash window.
- **I1** (`pg-errors` duplication): deliberately deferred via ADR 0003 (YAGNI/Rule-of-3; DIP-forced).

## Cross-cutting (parallel to the domain slices)

These slices do not belong to a domain; they live horizontally. Descriptive slugs.

| Slice | Scope | State |
|---|---|---|
| `r4-api-dogfood-run` | `cycle-dogfood-run` + golden rule + `/dogfood-run` skill + runner + ADR 0002 | ✅ **DONE (rc.9)** |
| `r4-api-auth-baseline` | Bearer `AuthVerifier` middleware (`LOOPRAG_API_KEY`), DIP in `createApp` | ✅ **DONE (rc.17)**; extended by workspace-isolation (rc.26) |
| `r4-api-openapi-public` | Publish OpenAPI 3.1 at `GET /v1/openapi.json` + migrate endpoints | ✅ **DONE (rc.29)**: 36 operations in the spec (8 domains via `createRoute`+`registerPath`, register-only ADR D1/0004) + `bearerAuth` scheme; healthz auth-exempt |
| `r4-api-rate-limiting` | Rate limit per key (sliding-window in-memory, `LOOPRAG_RATE_LIMIT_RPM`, 429 + Retry-After) | ✅ **DONE (rc.19)** |
| `r4-api-observability` | OTel tracing per request + structured logs + request id | ✅ **DONE (rc.31)**: boundary API: `x-request-id` + OTel span (`SpanKind.SERVER`, `http.route` = template) + structured JSON log, registered outermost on `*`. R2.4 lib spans (≥7/invocation) are still pending as a **nesting boundary** under the boundary span (LIB completeness gate, not an API one) |
| `r4-api-deploy` | Dockerfile prod + CI release pipeline + healthz 2-tier | 🟡 **PARTIAL**: `packages/api/Dockerfile` exists; release pipeline via `/release` (manual); 2-tier healthz pending |
| `r4-api-ci-workspaces` | GitHub Actions: pnpm cache + matrix per package + integration job with pgvector | 🟡 **PARTIAL**: `.github/workflows/security-sast.yml` exists; test/integration matrix pending |
| `r4-api-error-handling` | Global `app.onError` for Postgres classes (23505→409, 23503→422, 40001/40P01→503) | ✅ **DONE (rc.31)**: `app.onError` global in the composition root (`23505→409`, `23503→422`, `40001`/`40P01→503`+`Retry-After`); complements the per-handler catches, preserves HTTPException + default 500 |
| `r4-api-worker-horizontal-scale` | Postgres-backed `rate_buckets` + SELECT FOR UPDATE (multi-worker) | ⏸️ **DEFERRED** (measure-first; only when sustained throughput proves the single worker insufficient) |

## Suggested sequence (dependencies)

```
R4.1.1 collections in-memory (DONE)
       │
       ▼
R4.1.2 collections + Postgres ──┬──► r4-api-ci-workspaces (parallel)
       │ (DONE rc.10)            │
       ▼                         │
R4.1.3 documents async ──────────┼──► R4.1.6 webhooks
       │ (DONE rc.11; placeholder│
       │  executeStage shipped   │
       │  w/ fail-closed gate)   │
       ▼                         │
r4-api-worker-pipeline-wiring    │
       │ (R4.1.3-followup,       │
       │  READY_TO_MERGE 2026-06-07
       │  — real pipeline.ingest;│
       │  removes placeholder)   │
       ▼                         │
R4.1.4 retrievals (vector MVP)   │
       │ ◄── first consumer      │
       │     of the real corpus  │
       ▼                         │
R4.1.5 answers (non-streaming) ──┘
       │
       ▼
r4-api-openapi-public  +  r4-api-auth-baseline  +  r4-api-deploy  (parallel)
       │
       ▼
R4.1.7 chunks/elements (read-only)
       │
       ▼
r4-api-observability  +  r4-api-rate-limiting  (tail)
```

**State (rc.29):** the whole linear chain above (collections → documents → worker → retrievals → answers → openapi/auth/rate-limit/deploy → R4.1.7 chunks) is **shipped** (rc.9 to rc.29), plus the multi-tenancy/RBAC layer (rc.26), the audit hardening (rc.27) and the complete public OpenAPI contract (rc.29). Remaining: R4.1.7 **elements** (next eligible), `r4-api-error-handling`, `r4-api-observability` (tail).

R2.1 (hybrid retrieval in the lib) **shipped**; `strategy: 'keyword'|'hybrid'` exposed on the endpoint via `r4-api-hybrid-retrieval` (rc.32), 501 removed. R3.3 (SSE streaming in the lib) **shipped**; streaming exposed via `POST /v1/answers/stream` (`r4-api-answers-streaming`, rc.33).

## API-specific open questions

Distinct from the open questions in CLAUDE.md (which are about the lib).

| # | Topic | Impact | State |
|---|---|---|---|
| A1 | Auth backend: simple API key vs OAuth2/OIDC vs JWT | `r4-api-auth-baseline` | ✅ **RESOLVED (rc.17/26)**: Bearer API key (SHA-256 hash), `Principal { workspaceId, userId, role }`. OAuth2/OIDC out of scope for now. |
| A2 | Multi-tenancy: header `X-Tenant-Id`? Row-level isolation per tenant? | R4.1.8 | ✅ **RESOLVED (rc.26)**: row-level isolation by `workspace_id` (derived from the API key, not from a header), with members + RBAC. |
| A3 | Rate-limiting backend: in-memory token bucket vs Redis vs Postgres | `r4-api-rate-limiting` | ✅ **RESOLVED (rc.19)**: sliding-window in-memory (MVP). Distributed backend (Postgres `rate_buckets`) deferred to `r4-api-worker-horizontal-scale`. |
| A4 | Versioning: `/v1/*` paths (current) vs content-negotiation | future breaking changes | path adopted for simplicity |
| A5 | File storage for POST documents raw upload: S3-compatible vs filesystem | R4.1.3 mode=hi_res | waiting on CLAUDE.md #9 |
| A6 | Deployment target: generic container + helm? cloud-run? LoopScaleCloud? | `r4-api-deploy` | waiting on CLAUDE.md #7 |
| A7 | OpenAPI docs viewer: Scalar vs Swagger UI vs Stoplight? | `r4-api-openapi-public` | no decision |

## Gates per slice (summary)

Each slice declares its dogfood gate in the matching plan at `.claude/knowledge-base/plans/{slug}-plan.md`. After `r4-api-dogfood-run`, the canonical gate is `DOGFOOD_PASS` via a dedicated scenario in `packages/api/dogfood/scenarios/sN-{slug}/scenario.ts`.

| Slug | Gate metric | Dogfood run? | Evidence |
|---|---|---|---|
| `r4-api-collections-baseline` | `DOGFOOD_PASS` via scenario `s001-collection-crud` (POST 4 sub-cases). GET/PATCH/DELETE pending (they will be added as extra sub-cases in s001 OR as s001b-collection-read-update-delete) | ✓ Yes (POST sub-cases via v0.0.0-rc.9: 4/4 passed; GET/PATCH/DELETE pending) | [`v0.0.0-rc.9-release.md`](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md) · runtime: `.claude/knowledge-base/dogfood/evidence/2026-06-05-*-*/run.{json,md}` (gitignored) |
| `r4-api-collections-pg` | `DOGFOOD_PASS` via `s001-collection-crud` (same scenario, now against Postgres) AND `crud_roundtrip_persisted_to_postgres == true` | ✓ Yes (DOGFOOD_PASS 9/9; integration 10/10 against real pgvector; persistence_roundtrip via raw SELECT) | `.claude/knowledge-base/dogfood/evidence/2026-06-05-162523-r4-api-collections-pg/run.{json,md}` (gitignored) |
| `r4-api-documents` | `DOGFOOD_PASS` via `s002-document-ingest-async` AND `document_status_ready_within_5s_txt == true` AND `cascade_delete_verified == true` | ✓ Yes (DOGFOOD_PASS, 2 scenarios, s002 4 sub-cases incl. `persistence_roundtrip_pg` via raw SELECT) | rc.11 release record |
| `r4-api-worker-pipeline-wiring` | Goal renegotiated v1.2 → integration-test level: `store-stage.integration.test.ts` (4 tests against real pgvector) + `worker-pipeline-abort.integration.test.ts` (slow-embedder + mid-flight DELETE proves AbortController chain) GREEN. DOGFOOD-level closure (`worker_pipeline_full_loop_observed == true` + `openai_cost_usd > 0`) **deferred** to backlog `r4-api-dogfood-worker-subprocess` (fake queue injection by runner). | ✓ Yes (integration-level: `pnpm --filter looprag test:integration` 32 files / 235 + 4 skipped; `pnpm --filter looprag-api test:integration` 5 files / 29 GREEN against real pgvector) | Pass-3 /review report `r4-api-worker-pipeline-wiring-review-2026-06-07-pass3.md`: verdict READY_TO_MERGE (0 BLOCKER / 0 HIGH / 0 MEDIUM / 2 LOW / 16 INFO) |
| `r4-api-retrievals` | Integration-level SMART Goal **MET** (`retrievals-pg.integration.test.ts`: `results.length === 5` + `results[0].score > 0.7` + identical-text match via stub embedder cosine = 1.0). DOGFOOD-level (`s003-vector-retrieval-top1` + `latency_p95_ms < 500`) deferred (placeholder present; scenario.ts in a follow-up). | ✓ Yes (integration-level: 2 tests Goal + EC-7 concurrent against real pgvector; `pnpm --filter looprag-api test:integration` 6 files / 31 GREEN) | Plan: `r4-api-retrievals-plan.md` (SHIPPABLE 91.2). Integration evidence: `packages/api/tests/integration/retrievals-pg.integration.test.ts`. Dogfood placeholder: `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/`. |
| `r4-api-answers` | Integration-level SMART Goal **MET** (`answers-pg.integration.test.ts`: `body.status === 'completed'` + `body.citations.length >= 1` + `body.citations[0].chunk_id === body.retrieved_chunks[0].id` via stub LlmProvider injecting top-1 [shortId] marker + EC-1 prompt-format pin absorbed). DOGFOOD-level (`s004-answer-with-citations` real-OpenAI smoke + `latency_p95 < 500ms` + real corpus from POST /v1/documents/raw) deferred to a follow-up (placeholder present; scenario.ts in `r4-api-dogfood-answer-with-citations`). | ✓ Yes (integration-level: 2 tests Goal + EC-7 concurrent against real pgvector; `pnpm --filter looprag-api test:integration` 7 files / 33 GREEN) | Plan: `r4-api-answers-plan.md` v1.2 (SHIPPABLE_WITH_CAVEATS 70; attestation `5eb54183...`). Integration evidence: `packages/api/tests/integration/answers-pg.integration.test.ts`. Dogfood placeholder: `packages/api/dogfood/scenarios/s004-answer-with-citations/`. |
| `r4-api-webhooks` | HMAC + DLQ + delivery audit; integration `webhooks-document-created.integration.test.ts` GREEN; r6 adds `webhooks-outbox.integration.test.ts` (crash-window) | ✓ Yes (rc.15; integration 44/44 with r6) | rc.15 + rc.27 release records |
| `r4-api-chunks-elements` (chunks) | `GET /v1/documents/{id}/chunks` + `/v1/chunks/{id}` in the spec + contract tests | ✓ chunks shipped (rc.18) | `chunks.ts` + `/v1/openapi.json` |
| `r4-api-elements` (pending) | `DOGFOOD_PASS` via `s007-...` AND `element_locations_present == true` | ✗ No (next eligible slice) | none |

**Convention for future scenarios:** each domain slice adds ONE folder `packages/api/dogfood/scenarios/sN-{slug}/` (lexicographic ordering via `globby` per `runner.ts:90`). After the slice merges, `pnpm --filter looprag-api dogfood-run` exercises ALL accumulated scenarios in sequence (automatic regression per `regression.ts`, same-`slice_invoked_from` comparison only via EC-3).

**Threshold to move the dogfood manifest Status from `planned` → `running`** (per `.claude/rules/dogfood-golden-rule.md § 2`): ≥ 3 consecutive R4.1.x slices with green dogfood. **Met since rc.11.** State (2026-06-20, rc.28): all baseline domains + auth/tenancy/RBAC + webhooks (with the r6 reconciler) shipped; integration suite 44/44 GREEN. Even so, `v1.0.0` is still NOT defensible without **real production use + sustained metrics** (per `dogfood-golden-rule.md § 1`). The manifest stays `planned`/`running` according to real evidence, not according to finished features. Do not claim `production-ready` without it (Unbreakable Rule 3 + `public-copy.md § 3`).

## Cross-references

- Lib macro roadmap: `CLAUDE.md` § Roadmap → Phase 4 (removed from version control).
- Lib pipeline orchestrator: [`looprag/pipeline`](../core/src/domain/pipeline/) (R1.5 Done).
- Zod schemas (source of truth for the endpoints): [`looprag-contract`](../contract/src/).
- DB schema: [`packages/core/src/infrastructure/db/schema.ts`](../core/src/infrastructure/db/schema.ts) (R0.2).
- Lib integration tests (mirror the domains of this API): [`packages/core/tests/integration/`](../core/tests/integration/).
- Reference stack: [`loopmem` `packages/api/src/server/app.ts`](../../../loopmem/packages/api/src/server/app.ts) (mirrors createApp + DIP).
- `/dogfood-run` skill (runner of real REST E2E scenarios): [`.claude/skills/dogfood-run/SKILL.md`](../../.claude/skills/dogfood-run/SKILL.md).
- `cycle-dogfood-run` cycle SoT: [`.claude/rules/cycle-dogfood-run.md`](../../.claude/rules/cycle-dogfood-run.md).
- `dogfood-run-golden-rule` (WARN-only invariant LOCKED): [`.claude/rules/dogfood-run-golden-rule.md`](../../.claude/rules/dogfood-run-golden-rule.md).
- Dogfood manifest (anchor `rag-api-rest-e2e`, status `planned`): [`.claude/knowledge-base/dogfood/manifest.md`](../../.claude/knowledge-base/dogfood/manifest.md).
- ADR 0002: `/code-quality` gate inside `run_validation.py`: ``docs/adrs/0002-cq-gate-in-validate.md`` *(removed from version control)*.
- Release record v0.0.0-rc.9 (cut after cycle-dogfood-run shipped): [`.claude/knowledge-base/releases/v0.0.0-rc.9-release.md`](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md).
- Most recent formal plan: ``dogfood-run-plan.md`` *(removed from version control)*. R4.1.1 baseline (POST `/v1/collections`) shipped without a formal `/auto-plan`, recorded in commits `8fcb0c5..f784ee8` (T1.1, T1.2, T2.1, T3.x).
