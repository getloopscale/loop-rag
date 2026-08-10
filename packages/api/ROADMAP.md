# `@usetheo/rag-api` — Roadmap

> REST API server para `@usetheo/rag`. Hono + `@hono/zod-openapi`. Em construção como parte da Fase 4 (R4.1) do roadmap macro do repo (o `CLAUDE.md` da raiz foi retirado do versionamento).

**Status (2026-06-20, `v0.0.0-rc.28`):** Núcleo RAG completo + cross-cutting de auth/tenancy + hardening da auditoria de arquitetura, shippado em `main`. Estado consolidado (rc onde cada um cortou):
- **R4.1.1** Collections in-memory baseline **DONE** (rc.9);
- **R4.1.2** Collections + Postgres (DIP via `createApp({pool})`) **DONE** (rc.10);
- **R4.1.3** Documents async ingest (6 endpoints + pg-boss + state-machine + SHA256 idempotency) **DONE** (rc.11);
- **`r4-api-worker-pipeline-wiring`** (pipeline real) **DONE** (rc.12);
- **R4.1.4** Retrievals (vector MVP + 7-op filter + DI seam) **DONE** (rc.13);
- **R4.1.5** Answers (full RAG via `pipeline.answer` + `createApp({llmProvider})`) **DONE** (rc.14);
- **R4.1.6** Webhooks (HMAC-SHA256 + retry/backoff + DLQ + delivery audit) **DONE** (rc.15);
- **`r4-api-auth-baseline`** (Bearer `AuthVerifier` middleware) **DONE** (rc.17);
- **`r4-api-openapi-public`** (`GET /v1/openapi.json` 3.1) **DONE** (rc.29 — 36 operações no spec: todos os 8 domínios registrados via `createRoute`+`registerPath` (register-only, ADR D1/0004) + esquema `bearerAuth`; healthz auth-exempt);
- **`r4-api-rate-limiting`** (sliding-window in-memory + 429/Retry-After) **DONE** (rc.19);
- **`r4-api-workspace-isolation`** (`workspaces`/`api_keys`, `workspace_id` scoping, IDOR fechado) **DONE** (rc.26);
- **`r4-api-workspace-members`** (membros + papéis owner/admin/member, `requireRole`, endpoints api_keys/members) **DONE** (rc.26);
- **`r5-api-server-structure-reorg`** (reorg behavior-preserving — M1/M2/L1/L2/L3 da auditoria) **DONE** (rc.27);
- **`r6-api-webhook-outbox`** (reconciler idempotente; fecha a janela de crash H1) **DONE** (rc.27);
- test/dev-tooling hygiene (suíte de integração 44/44, migration journal `idx:2`, lint cobrindo `tests/`) **DONE** (rc.28);
- **R4.1.7 chunks** (`GET /v1/documents/{id}/chunks` + `/v1/chunks/{id}`) **DONE** (incluídos no spec em rc.18).

Versão `@usetheo/rag-api` (`packages/api/package.json`): `0.0.0-rc.0` (não versionada por-package; segue a tag macro). Tag git mais recente: **`v0.0.0-rc.29`**. **Próximos candidatos (não-shippados, ver § Backlog ativo):** **R4.1.7 elements** (próximo elegível, sem bloqueador), `r4-api-error-handling` (global `app.onError`, Rule-of-3 atingida), `r4-api-observability` (OTel, bloqueado por R2.4), `r4-api-worker-horizontal-scale`. Ver [release record rc.29](../../.claude/knowledge-base/releases/v0.0.0-rc.29-release.md).

## Princípios

- **Um endpoint por contrato Zod.** Toda rota REST reusa o schema da lib (`@usetheo/rag/contract/*`) como source of truth para request/response. Sem definir tipos paralelos.
- **OpenAPI auto-gerado.** `@hono/zod-openapi` produz `/openapi.json` automaticamente. **Estado atual (2026-06-20, rc.29)**: `GET /v1/openapi.json` (OpenAPI 3.1) documenta **todas as 36 operações `/v1`** — os 8 domínios (collections / documents / documents-content / retrievals / answers / webhooks / api_keys / members) foram registrados via `createRoute(...)` + `app.openAPIRegistry.registerPath(...)` (**register-only**, ADR D1/0004: handlers permanecem `app.get/post`, zero mudança de comportamento — `app.openapi` não é usado pois montaria validadores de request que quebrariam os 422 bespoke). Esquema de segurança `bearerAuth` declarado; rotas protegidas marcam `security`; `healthz` + `openapi.json` auth-exempt. Slice `r4-api-openapi-public` **COMPLETO (rc.29)**.
- **Fatias por domínio, não por endpoint.** Uma fatia entrega TODOS os endpoints de UM domínio (CRUD + webhooks relacionados), em vez de salpicar POST aqui, GET ali. Reduz orphans + force-revisita do domínio.
- **Pipeline reuse.** `/documents` POST consome `@usetheo/rag/pipeline.ingest`; `/retrievals` POST consome `pipeline.query`; `/answers` POST consome `pipeline.answer`. Zero re-implementação.
- **DIP nas integrações.** Pool Postgres, embedder, LLM provider são injetados em `createApp(options)`, não hard-coded. Stub providers para CI/teste.

## Mapa Domínio → Endpoints → Schemas → Tables

Cada linha corresponde a um diretório de contract Zod em [`packages/core/src/contract/`](../core/src/contract/) e ao integration test correspondente em [`packages/core/tests/integration/`](../core/tests/integration/).

| Domínio (lib) | Endpoints REST planejados | DB tables | Pipeline consumed | Contract schemas reused |
|---|---|---|---|---|
| `collection` | POST `/v1/collections` · GET (list+by_id) · PATCH · DELETE | `collections` | — | `Collection`, `CreateCollectionParams` |
| `document` | POST `/v1/documents` (raw + from_url) · GET (list+by_id, status polling) · PATCH (raw/from_url/metadata) · DELETE (cascade) | `documents`, `chunks`, `embeddings` | `pipeline.ingest` | `Document`, `CreateDocumentRawParams`, `CreateDocumentFromUrlParams`, `UpdateDocument*`, `PatchDocumentMetadataParams`, `DocumentStatus` (4-state: pending/processing/ready/failed), `Mode` (TextualMode + VideoMode + MediaModeParam) |
| `chunk` | GET `/v1/documents/{id}/chunks` (paginated) · GET `/v1/chunks/{id}` | `chunks` | — | `Chunk`, `ChunkMetadata` |
| `retrieval` | POST `/v1/retrievals` (`strategy: vector\|keyword\|hybrid` — **todas as 3 shippadas** rc.32 via retriever despachante; `r4-api-hybrid-retrieval`) | `chunks`, `embeddings` | `pipeline.query` (vector/keyword/hybrid) | `RetrieveParams`, `RetrievalResponse`, `RetrievalStrategy`, `MetadataFilter`, `ScoredChunk` |
| `answer` | POST `/v1/answers` (sync) + **POST `/v1/answers/stream` (SSE, shippado rc.33, `r4-api-answers-streaming`)** | — | `pipeline.answer` + `pipeline.answerStream` | `Answer`, `Citation`, `CreateAnswerParams`, `AnswerDelta` |
| `element` | GET `/v1/documents/{id}/elements` ou nested em chunks | (FK em `chunks`) | — | `Element`, `Location` |
| `webhook` | POST/GET/DELETE `/v1/webhook_endpoints` · GET `/v1/webhook_deliveries` (audit) | `webhook_endpoints`, `webhook_deliveries` | Listener pattern em `pipeline.ingest` + lifecycle de documents/collections | `Endpoint`, `Payload`, `EventType` (8: `document.created/status_changed/deleted`, `collection.created/updated/deleted/limit_exceeded`, `reserved`) |

**Componentes internos** (`loaders`, `chunkers`, `embedders`, `retrievers`, `llm-providers`, `pipeline`) NÃO viram endpoints diretos — são consumidos via os endpoints acima.

## Slicing por domínio

Cada fatia abaixo é uma futura invocação de `/auto-plan {slug}`. Slugs prefixados com `r4-api-` para distinguir das outras peças da Fase 4 macro (R4.2 SDK TS, R4.3 SDK Python, etc).

### R4.1.1 — Collections (in-memory baseline) · **DONE**

- Endpoints: POST `/v1/collections` (done) + close-out commit `8ec7e68` GET (list + by_id) + PATCH + DELETE + 404 paths. Contract tests 4 → 14 (4 POST + 2 GET list + 2 GET by_id + 3 PATCH + 3 DELETE).
- Persistência: in-memory `Map<string, Collection>` (substituída por Postgres em R4.1.2).
- Gate atingido: `pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS` + scenario `s001-collection-crud` (8 sub-cases real HTTP, full CRUD).
- Slug: `r4-api-collections-baseline`. Shipped sem `/auto-plan` formal (commits `8fcb0c5..f784ee8` + `4bcad22`/`8ec7e68`); decisão registrada na nota R4.1.1 do CHANGELOG `[Unreleased]`.

### R4.1.2 — Collections + Postgres — **Done (2026-06-05)**

- Substituiu in-memory `Map` por `PostgresCollectionsRepository` via Drizzle contra `collections` table (schema R0.2 reusado).
- Pool opcional injetado em `createApp({pool})` via DIP; fallback in-memory preservado (contract tests rc.9 baseline 14/14 GREEN sem DB).
- `packages/api/src/server.ts` (prod entry) lê `THEORAG_PG_URI`, cria Pool, injeta + SIGTERM handler chama `pool.end()` — EC-3 absorvido (fechou risco data-loss-em-prod).
- Gate atingido: (a) `pnpm --filter @usetheo/rag-api test:integration` → 10/10 GREEN contra real pgvector (8 mirror contract + 1 persistence_roundtrip via raw SELECT + 1 EC-2 synthetic-name invariant); (b) `SLICE_SLUG=r4-api-collections-pg pnpm --filter @usetheo/rag-api dogfood-run` → DOGFOOD_PASS com 9/9 sub-cases passed (evidence em `.claude/knowledge-base/dogfood/evidence/2026-06-05-162523-r4-api-collections-pg/`); (c) bare `pnpm dogfood-run` → DOGFOOD_PASS (rc.9 backward compat preserved — sub-case 9 skipped-as-passed quando env-gate off).
- Slug: `r4-api-collections-pg`. Plan attested SHA `0daeca65...60604b`, verdict SHIPPABLE 98.0. Commits: 52c4107 (deps + subpath) · ba70df8 (PostgresRepo + async interface) · 6d771da (createApp pool + server.ts EC-3) · c6d1dab (vitest.integration config + helpers) · bf259c3 (10 integration scenarios) · 4f03a40 (dogfood sub-case 9) · 2a523c6 (runner pool injection).

### R4.1.3 — Documents (DONE 2026-06-06; worker pipeline closure via `r4-api-worker-pipeline-wiring` DONE 2026-06-07)

- **Status**: DONE (2026-06-06) — async ingest path shipped at thousands-of-users scale. Initial slice cut shipped a placeholder `executeStage` gated by `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` (fail-closed boot). The real `pipeline.ingest` worker composition was delivered by follow-up slice **`r4-api-worker-pipeline-wiring`** (DONE 2026-06-07 — see block below); placeholder gate removed in rc.12.
- **6 endpoints shipped**: POST `/v1/documents/raw` + POST `/v1/documents/url` (com EC-1 SSRF guard via `assertPublicUrl` BEFORE fetch) + GET `/v1/documents` (?collection_id= filter) + GET `/v1/documents/:id` + PATCH `/v1/documents/:id` + DELETE `/v1/documents/:id` (EC-3 status='deleting' transition + cascade). POST `/v1/documents/:id/retry` deferred → backlog `r4-api-documents-retry-endpoint`.
- **MVP**: apenas `mode: 'fast'` (per EC-23 da lib); `hi_res`/`agentic_ocr` schema validation deferred → backlog `r4-api-documents-mode-validation`.
- **Gate atingido**: (a) `SLICE_SLUG=r4-api-documents THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` → **DOGFOOD_PASS** (score_cap 100, 2 scenarios, 0 regressions); s002 ships 4 sub-cases including `persistence_roundtrip_pg` via independent `pg.Client` raw SELECT; (b) `pnpm --filter @usetheo/rag-api test:integration` → **24/24 GREEN** (15 collections-pg + 9 documents-pg); EC-2 race scenario proves concurrent POST x5 same content → all return same id + exactly 1 Postgres row via partial unique idx `documents_collection_sha256_unique`; (c) `pnpm --filter @usetheo/rag-api test` → **103/103 contract** PASS.
- **EC absorptions**: EC-1 SSRF, EC-2 race recovery (real Postgres + Drizzle .cause unwrap), EC-3 DELETE coordination via 5-state machine + worker self-abort.
- **Architectural notes**: pg-boss ^10.4.2 (Node-20-compatible; v11+ deferred → backlog `r4-api-pg-boss-major-bump`); in-tree `graceful-drain.ts` replacing `@ladjs/graceful` per Rule 9 exception (c); single-worker MVP cap (`docker-compose.yaml` worker `replicas: 1` per EC-4) — multi-worker scale-out → backlog `r4-api-worker-horizontal-scale` (Postgres-backed `rate_buckets` SELECT FOR UPDATE).
- **Slug**: `r4-api-documents`. Plan v1.3 (after 3 revisions: v1.0→v1.1 absorbed 5 MUST FIX edge cases; v1.1→v1.2 swapped @ladjs/graceful for in-tree drain; v1.2→v1.3 pg-boss pin bump after Node-engine ERR_PNPM_UNSUPPORTED_ENGINE at halt-loop iter 2). Plan-confidence verdict SHIPPABLE_WITH_CAVEATS 86.8.
- **Deferred backlogs surfaced** (8 total — track in backlog grid below or future ROADMAP cycles): `r4-api-documents-retry-endpoint`, `r4-api-documents-delete-cancel-optimization`, `r4-api-documents-mode-validation`, `r4-api-worker-pipeline-wiring`, `r4-api-sha256-backfill`, `r4-api-pg-boss-major-bump`, `r4-api-parsing-retry-once-only`, `r4-api-dogfood-worker-subprocess`.

### R4.1.3-followup — `r4-api-worker-pipeline-wiring` (READY_TO_MERGE 2026-06-07)

- **Status**: READY_TO_MERGE (2026-06-07 pass-3) — primeira fatia que delivera a production-ready story para async document ingest. Substitui o placeholder `executeStage` em `packages/api/src/worker.ts` por composição real `@usetheo/rag` via 4 stage closures (`parseStage` / `chunkStage` / `embedStage` / `storeStage`) extraídas atomicamente para `@usetheo/rag/pipeline`.
- **Lib mudanças**: 4 stage closures extraídas (`parseStage`, `chunkStage`, `embedStage`, `storeStage`); `ingestImpl` rewritten como thin orchestrator (input-boundary guards EC-3/EC-4/EC-10); `IngestInput.doc_id` AGORA REQUIRED (Q7, BREAKING controlled — único consumer in-tree é `e2e.test.ts`).
- **API mudanças**: `worker.ts` switch routes to lib stage closures via `worker-stage-executor.ts` (NEW composition root); AbortController + `setInterval(500)` status poll (F-inf-5 re-entrancy guard); F-inf-2 catch lane com pending→failed transition (incluindo state-machine extension); F-inf-4 env-knob fail-fast validation; F-dom-pipe-NEW-1 empty-content + whitespace 422 rejection antes do enqueue; EMBEDDINGS_DIM parity guard; THEORAG_ALLOW_PLACEHOLDER_WORKER env gate REMOVED.
- **Gate atingido (Goal v1.2 renegotiated per Option B)**: integration-test level closure — `packages/rag/tests/integration/pipeline/store-stage.integration.test.ts` (4 tests, ON CONFLICT idempotency + EC-3 + EC-8) + `packages/api/tests/integration/worker-pipeline-abort.integration.test.ts` (slow-embedder + mid-flight DELETE proves AbortController chain) GREEN contra real pgvector. **DOGFOOD-level closure deferred** to backlog `r4-api-dogfood-worker-subprocess` (runner injeta fake queue — closure requer subprocess spawn).
- **Cumulative absorption (4 review passes)**: 7 BLOCKER + 14 HIGH + 7 MEDIUM resolved in code + ~50 LOW/INFO documented + 4 new backlog entries (`r4-api-dogfood-worker-subprocess`, `r4-api-worker-handler-boot-split`, `r4-api-worker-pipeline-ctx-typed-envelopes`, `r4-api-embedder-swap-matryoshka`). Edge-case coverage 6/11 → **11/11 (100%)**. Test surface +6 unit files / +6 unit tests + 3 todos / +1 api-integration file / +2 api-integration tests.
- **Slug**: `r4-api-worker-pipeline-wiring`. Plan evoluiu v1.0 → v1.5 (5 amendments documented inline). Reviews: `r4-api-worker-pipeline-wiring-review-2026-06-06.md` (NEEDS_FIXES 73 findings) → pass-1 (NEEDS_FIXES 46) → pass-2 (NEEDS_FIXES 25) → pass-3 (**READY_TO_MERGE 18**, 0 critical). Commits chave: fbd178b (v1.2 BLOCKER) · e4dcd72 (v1.3 HIGH) · 78f5eb4 (MEDIUM triage) · 3aee6c6 (v1.4 re-review) · 9f50ad2 (v1.5 state-machine + whitespace).

### R4.1.4 — Retrievals · **DONE (2026-06-07)**

- POST `/v1/retrievals` com `strategy: 'vector'|'keyword'|'hybrid'`, `top_k`, `filter` (MetadataFilter JSONB), `collection_id`.
- **keyword + hybrid shippados (rc.32, `r4-api-hybrid-retrieval`)** — retriever despachante (`providers/retriever-selection.ts`) roteia para os retrievers vector/keyword(FTS)/hybrid(RRF) da lib; gate 501 removido. Scores são por-estratégia (cosseno / ts_rank / RRF).
- **reranking shippado (rc.34, `r4-api-reranking`)** — `rerank=true` reordena por cross-encoder (R2.2) em `/v1/retrievals`, `/v1/answers` e `/v1/answers/stream`; `selectReranker` (stub default, `THEORAG_RERANKER=local` opt-in); `rerank_score` populado, `RerankerError`→503/`event:error`.
- Gate Goal SMART **ATINGIDO** (integration-test): `packages/api/tests/integration/retrievals-pg.integration.test.ts` — 5 chunks seeded via `pipeline.ingest` + POST retrieval com query idêntica → `results.length === 5` AND `results[0].score > 0.7` AND `results[0].text === seededQuery` (EC-6: stub embedder + identical text ⇒ cosine = 1.0).
- Sub-gate `latency_p95 < 500ms` + corpus real DEFERIDOS para s003 dogfood (placeholder `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/` declara o slot; scenario.ts ship em follow-up).
- 7 ADRs absorvidos (D1 flat body / D2 top_k 5..50 / D3 7-op filter MVP / D4 reuse `createVectorRetriever` zero SQL reimpl / D5 ZERO net-new deps / D6 `createApp({embedder, retriever, collectionsRepository})` DI seam / D7 integration test pattern designed not borrowed). 5 MUST-FIX absorvidos (EC-1 empty `$in` throw; EC-2 whitespace query → 400; EC-3 embedder failure recovery; EC-4 empty `collection_id` → 422; EC-5 `$and` depth cap).
- Slug: `r4-api-retrievals`. Plan: `.claude/knowledge-base/plans/r4-api-retrievals-plan.md` (SHIPPABLE 91.2).

### R4.1.5 — Answers · **DONE (2026-06-07)**

- POST `/v1/answers` (full RAG; `pipeline.answer`). Non-streaming.
- LLM provider injetado em `createApp({llmProvider})` — default OpenAI via env, stub para CI. DI seam helper `_internal/llm-provider-selection.ts` (≤30 LoC) mirrors rc.13 `_internal/embedder-selection.ts` (ADR D6). Worker NÃO consome (D7 asymmetry — ingest path-only).
- **Streaming SSE shippado (rc.33, `r4-api-answers-streaming`)**: `POST /v1/answers/stream` faz a ponte `pipeline.answerStream` → `streamSSE` (eventos `delta`*→`citations`→`done`; erro pós-abertura como `event: error`; abort→AbortSignal; `X-Accel-Buffering: no`). Endpoint sync intacto.
- Gate Goal SMART **ATINGIDO** (integration-test): `packages/api/tests/integration/answers-pg.integration.test.ts` — 5 chunks seeded via `pipeline.ingest` + stub LlmProvider injects top-1 `[shortId]` marker → `body.answer` non-empty AND `body.citations.length >= 1` AND `body.citations[0].chunk_id === body.retrieved_chunks[0].id`. EC-1 prompt-format pin absorbed (silent-flakiness guard against lib prompt drift).
- Sub-gate `latency_p95 < 500ms` + real-OpenAI smoke DEFERIDOS para s004 dogfood (placeholder `packages/api/dogfood/scenarios/s004-answer-with-citations/` declara o slot; scenario.ts ship em follow-up).
- 7 ADRs absorvidos (D1 flat single-Zod body / D2 reuse `pipeline.answer` zero RAG reimpl / D3 error classification mirrors rc.13 + LlmProviderError + PipelineError / D4 reuse lib `AnswerSchema` + `CitationSchema` / D5 integration test stub LLM + real pgvector / D6 `selectLlmProvider` _internal extraction / D7 worker asymmetry). 1 MUST-FIX absorbed (EC-1 stub-LLM prompt-format pin).
- Slug: `r4-api-answers`. Plan: `.claude/knowledge-base/plans/r4-api-answers-plan.md` v1.2 (SHIPPABLE_WITH_CAVEATS 70).

### R4.1.6 — Webhooks · **DONE (rc.15)** · hardened rc.27 (r6 outbox reconciler)

- POST/GET/PATCH/DELETE `/v1/webhook_endpoints`; GET `/v1/webhook_deliveries` (read-only audit).
- Delivery system: background worker (`boss.work('webhook_delivery', ...)`) assinando payload com HMAC-SHA256 (`x-theo-webhook-signature: t=<unix>&s=<hex>`, ADR D1); retry exponential via pg-boss `retryBackoff: true, retryLimit: 5, retryDelay: 2, expireInSeconds: 60`; DLQ first-class via `deadLetter: 'webhook_delivery_dlq'` (ADR D2).
- Eventos disparados de collections handlers (POST/PATCH/DELETE → `collection.created/.updated/.deleted`) + document ingest worker status transitions (`document.status_changed` via extended `WebhookDeliveryWriter`, ADR D7).
- Gate SMART: `packages/api/tests/integration/webhooks-document-created.integration.test.ts` (`describe.todo` — skeleton committed; body lands when `THEORAG_PG_URI` + pg-boss available in test env).
- EC-1 (SSRF) DOCUMENTED como Drawback — SSRF guard reuses `url-safety.ts` pattern at delivery time (follow-up slice). EC-2 (DLQ queue creation) ABSORBED at boot. EC-3 (`timingSafeEqual` length guard) ABSORBED. EC-4 (`document.deleted`) reserved-but-not-emitted for v1.
- Zero new runtime deps (ADR D4: `node:crypto.createHmac` + Node 20 native `fetch`).
- Slug: `r4-api-webhooks`. Plan: `.claude/knowledge-base/plans/r4-api-webhooks-plan.md` v1.1.
- **28 test files / 279 tests (+73 from this slice) + 315 rag tests GREEN. Typecheck + lint clean.**

### R4.1.7 — Chunks + Elements (read-only) · **DONE (chunks rc.18; elements rc.30)**

- **DONE**: GET `/v1/documents/{id}/chunks` (paginated) + GET `/v1/chunks/{id}` — `packages/api/src/server/handlers/chunks.ts`, registrado em `app.ts`, com `createRoute` no `/v1/openapi.json` (rc.18).
- **DONE (rc.30)**: GET `/v1/documents/{doc_id}/elements` (paginado por cursor) + GET `/v1/elements/{id}` — pipeline nativo de extração de elements estruturados (title/text/code/table/figure) com localização `char_index` (texto) ou `bbox` (PDF). `ElementExtractor` (DIP) + 4 extractors nativos (mdast/hast/text/unpdf), tabela `elements` (migration 0006) + `ElementsRepository`, extração no boundary de criação do documento (best-effort), API read-only espelhando chunks. Zero serviço externo (`remark-gfm` é parser nativo). bbox de PDF provado isoladamente; bbox-via-ingest deferido (conflito de worker unpdf — backlog `r4-api-elements-pdf-bbox-ingest-unpdf-worker`). Slug: `r4-api-elements`.
- Bloqueador: R4.1.3 (satisfeito).

### R4.1.8 — Multi-tenancy + RBAC · **DONE (rc.26)**

Não estava no slicing original; emergiu como pré-requisito de exposição pública (resolve A1 + A2). Dois slices:

- **`r4-api-workspace-isolation`** (rc.26): tabelas `workspaces` + `api_keys` (chave guardada como hash SHA-256), coluna `workspace_id` em `collections`/`documents`/`webhook_endpoints`, nome de coleção único por-workspace. Auth resolve um `Principal { workspaceId }`; `THEORAG_API_KEY` legada → workspace `default`. Acesso cross-workspace por ID → **404 (IDOR fechado, OWASP A01)**. Removido o guard de boot `THEORAG_ACK_NO_AUTH`.
- **`r4-api-workspace-members`** (rc.26): tabelas `users` + `workspace_users` (papel `owner`/`admin`/`member`), `api_keys.user_id`. `Principal` carrega `{ workspaceId, userId, role }`; middleware `requireRole(min)` → `403 insufficient_role`. Endpoints gated a `admin`+: `POST/GET/DELETE /v1/api_keys`, `GET/POST/PATCH/DELETE /v1/members` (invariante: workspace sempre mantém ≥ 1 owner). RAG endpoints permanecem abertos a qualquer membro.

### Architecture-audit follow-ups · **DONE (rc.27)**

Auditoria de arquitetura (`architect-output/codebase-architect-report.md`, 87/100, KEEP) — todos os pontos resolvidos:

- **`r5-api-server-structure-reorg`** (rc.27): reorg behavior-preserving — dissolve `lib/` + `_internal/` em pastas por responsabilidade (`webhooks/ providers/ queue/ ingest/ persistence/ shared/`), consolida middleware, extrai `worker-types.ts` (madge 0 ciclos), adiciona port `CheckpointsRepository`. Resolve M1/M2/L1/L2/L3.
- **`r6-api-webhook-outbox`** (rc.27): reconciler idempotente que recupera entregas órfãs (coluna `enqueued_at` + índice parcial, `FOR UPDATE SKIP LOCKED`, `singletonKey`). Fecha a janela de crash H1.
- **I1** (duplicação `pg-errors`): deferido deliberadamente via ADR 0003 (YAGNI/Rule-of-3; DIP-forçado).

## Cross-cutting (paralelo às fatias por domínio)

Estas fatias não pertencem a um domínio; vivem horizontalmente. Slugs descritivos.

| Slice | Escopo | Estado |
|---|---|---|
| `r4-api-dogfood-run` | `cycle-dogfood-run` + golden rule + `/dogfood-run` skill + runner + ADR 0002 | ✅ **DONE (rc.9)** |
| `r4-api-auth-baseline` | Bearer `AuthVerifier` middleware (`THEORAG_API_KEY`), DIP em `createApp` | ✅ **DONE (rc.17)**; estendido por workspace-isolation (rc.26) |
| `r4-api-openapi-public` | Publicar OpenAPI 3.1 em `GET /v1/openapi.json` + migrar endpoints | ✅ **DONE (rc.29)** — 36 operações no spec (8 domínios via `createRoute`+`registerPath`, register-only ADR D1/0004) + esquema `bearerAuth`; healthz auth-exempt |
| `r4-api-rate-limiting` | Rate limit por chave (sliding-window in-memory, `THEORAG_RATE_LIMIT_RPM`, 429 + Retry-After) | ✅ **DONE (rc.19)** |
| `r4-api-observability` | OTel tracing per request + structured logs + request id | ✅ **DONE (rc.31)** — boundary API: `x-request-id` + span OTel (`SpanKind.SERVER`, `http.route` = template) + log estruturado JSON, registrado outermost em `*`. R2.4 lib spans (≥7/invocação) seguem pendentes como **nesting boundary** sob o span de boundary (gate de completude da LIB, não da API) |
| `r4-api-deploy` | Dockerfile prod + CI release pipeline + healthz 2-tier | 🟡 **PARCIAL** — `packages/api/Dockerfile` existe; release pipeline via `/release` (manual); healthz 2-tier pendente |
| `r4-api-ci-workspaces` | GitHub Actions: cache pnpm + matrix per package + integration job com pgvector | 🟡 **PARCIAL** — `.github/workflows/security-sast.yml` existe; matrix de testes/integração pendente |
| `r4-api-error-handling` | Global `app.onError` p/ classes Postgres (23505→409, 23503→422, 40001/40P01→503) | ✅ **DONE (rc.31)** — `app.onError` global no composition root (`23505→409`, `23503→422`, `40001`/`40P01→503`+`Retry-After`); complementa os catches por-handler, preserva HTTPException + 500 padrão |
| `r4-api-worker-horizontal-scale` | Postgres-backed `rate_buckets` + SELECT FOR UPDATE (multi-worker) | ⏸️ **DEFERIDO** (measure-first; só quando throughput sustentado provar insuficiência do single-worker) |

## Sequência sugerida (dependências)

```
R4.1.1 collections in-memory (DONE)
       │
       ▼
R4.1.2 collections + Postgres ──┬──► r4-api-ci-workspaces (paralelo)
       │ (DONE rc.10)            │
       ▼                         │
R4.1.3 documents async ──────────┼──► R4.1.6 webhooks
       │ (DONE rc.11; placeholder│
       │  executeStage shipped   │
       │  com fail-closed gate)  │
       ▼                         │
r4-api-worker-pipeline-wiring    │
       │ (R4.1.3-followup,       │
       │  READY_TO_MERGE 2026-06-07
       │  — real pipeline.ingest;│
       │  removes placeholder)   │
       ▼                         │
R4.1.4 retrievals (vector MVP)   │
       │ ◄── primeiro consumer   │
       │     do corpus real      │
       ▼                         │
R4.1.5 answers (non-streaming) ──┘
       │
       ▼
r4-api-openapi-public  +  r4-api-auth-baseline  +  r4-api-deploy  (paralelo)
       │
       ▼
R4.1.7 chunks/elements (read-only)
       │
       ▼
r4-api-observability  +  r4-api-rate-limiting  (tail)
```

**Estado (rc.29):** toda a cadeia linear acima — collections → documents → worker → retrievals → answers → openapi/auth/rate-limit/deploy → R4.1.7 chunks — está **shippada** (rc.9–rc.29), mais a camada de multi-tenancy/RBAC (rc.26), a hardening da auditoria (rc.27) e o contrato OpenAPI público completo (rc.29). Remanescentes: R4.1.7 **elements** (próximo elegível), `r4-api-error-handling`, `r4-api-observability` (tail).

R2.1 (hybrid retrieval na lib) **shippado**; `strategy: 'keyword'|'hybrid'` exposto no endpoint via `r4-api-hybrid-retrieval` (rc.32) — 501 removido. R3.3 (streaming SSE na lib) **shippado**; streaming exposto via `POST /v1/answers/stream` (`r4-api-answers-streaming`, rc.33).

## Open questions específicas da API

Distintas das perguntas em aberto do CLAUDE.md (que são sobre a lib).

| # | Tema | Impacto | Estado |
|---|---|---|---|
| A1 | Auth backend: API key simples vs OAuth2/OIDC vs JWT | `r4-api-auth-baseline` | ✅ **RESOLVIDO (rc.17/26)** — API key Bearer (hash SHA-256), `Principal { workspaceId, userId, role }`. OAuth2/OIDC fora de escopo por ora. |
| A2 | Multi-tenancy: header `X-Tenant-Id`? Row-level isolation por tenant? | R4.1.8 | ✅ **RESOLVIDO (rc.26)** — row-level isolation por `workspace_id` (derivado da API key, não de header), com membros + RBAC. |
| A3 | Rate-limiting backend: in-memory token bucket vs Redis vs Postgres | `r4-api-rate-limiting` | ✅ **RESOLVIDO (rc.19)** — sliding-window in-memory (MVP). Backend distribuído (Postgres `rate_buckets`) deferido a `r4-api-worker-horizontal-scale`. |
| A4 | Versionamento: paths `/v1/*` (atual) vs content-negotiation | breaking changes futuras | path adotado por simplicidade |
| A5 | Storage de arquivos para POST documents raw upload: S3-compatible vs filesystem | R4.1.3 mode=hi_res | espera CLAUDE.md #9 |
| A6 | Deployment target: container genérico + helm? cloud-run? TheoCloud? | `r4-api-deploy` | espera CLAUDE.md #7 |
| A7 | OpenAPI docs viewer: Scalar vs Swagger UI vs Stoplight? | `r4-api-openapi-public` | sem decisão |

## Gates por fatia (resumo)

Cada slice declara dogfood gate no plan correspondente em `.claude/knowledge-base/plans/{slug}-plan.md`. Pós `r4-api-dogfood-run`, o gate canônico é `DOGFOOD_PASS` via scenario dedicado em `packages/api/dogfood/scenarios/sN-{slug}/scenario.ts`.

| Slug | Métrica do gate | Dogfood executado? | Evidência |
|---|---|---|---|
| `r4-api-collections-baseline` | `DOGFOOD_PASS` via scenario `s001-collection-crud` (POST 4 sub-cases). GET/PATCH/DELETE pendentes (entrarão como sub-cases adicionais em s001 OU como s001b-collection-read-update-delete) | ✓ Sim (POST sub-cases via v0.0.0-rc.9 — 4/4 passed; GET/PATCH/DELETE pendentes) | [`v0.0.0-rc.9-release.md`](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md) · runtime: `.claude/knowledge-base/dogfood/evidence/2026-06-05-*-*/run.{json,md}` (gitignored) |
| `r4-api-collections-pg` | `DOGFOOD_PASS` via `s001-collection-crud` (mesmo scenario, agora contra Postgres) AND `crud_roundtrip_persisted_to_postgres == true` | ✓ Sim (DOGFOOD_PASS 9/9; integration 10/10 contra real pgvector; persistence_roundtrip via raw SELECT) | `.claude/knowledge-base/dogfood/evidence/2026-06-05-162523-r4-api-collections-pg/run.{json,md}` (gitignored) |
| `r4-api-documents` | `DOGFOOD_PASS` via `s002-document-ingest-async` AND `document_status_ready_within_5s_txt == true` AND `cascade_delete_verified == true` | ✓ Sim (DOGFOOD_PASS, 2 scenarios, s002 4 sub-cases incl. `persistence_roundtrip_pg` via raw SELECT) | rc.11 release record |
| `r4-api-worker-pipeline-wiring` | Goal renegotiated v1.2 → integration-test level: `store-stage.integration.test.ts` (4 tests against real pgvector) + `worker-pipeline-abort.integration.test.ts` (slow-embedder + mid-flight DELETE proves AbortController chain) GREEN. DOGFOOD-level closure (`worker_pipeline_full_loop_observed == true` + `openai_cost_usd > 0`) **deferred** to backlog `r4-api-dogfood-worker-subprocess` (fake queue injection by runner). | ✓ Sim (integration-level — `pnpm --filter @usetheo/rag test:integration` 32 files / 235 + 4 skipped; `pnpm --filter @usetheo/rag-api test:integration` 5 files / 29 GREEN contra real pgvector) | Pass-3 /review report `r4-api-worker-pipeline-wiring-review-2026-06-07-pass3.md` — verdict READY_TO_MERGE (0 BLOCKER / 0 HIGH / 0 MEDIUM / 2 LOW / 16 INFO) |
| `r4-api-retrievals` | Integration-level Goal SMART **ATINGIDO** (`retrievals-pg.integration.test.ts`: `results.length === 5` + `results[0].score > 0.7` + identical-text match via stub embedder cosine = 1.0). DOGFOOD-level (`s003-vector-retrieval-top1` + `latency_p95_ms < 500`) deferido (placeholder presente; scenario.ts em follow-up). | ✓ Sim (integration-level — 2 tests Goal + EC-7 concurrent contra real pgvector; `pnpm --filter @usetheo/rag-api test:integration` 6 files / 31 GREEN) | Plano: `r4-api-retrievals-plan.md` (SHIPPABLE 91.2). Integration evidência: `packages/api/tests/integration/retrievals-pg.integration.test.ts`. Dogfood placeholder: `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/`. |
| `r4-api-answers` | Integration-level Goal SMART **ATINGIDO** (`answers-pg.integration.test.ts`: `body.status === 'completed'` + `body.citations.length >= 1` + `body.citations[0].chunk_id === body.retrieved_chunks[0].id` via stub LlmProvider injecting top-1 [shortId] marker + EC-1 prompt-format pin absorbed). DOGFOOD-level (`s004-answer-with-citations` real-OpenAI smoke + `latency_p95 < 500ms` + real corpus from POST /v1/documents/raw) deferido a follow-up (placeholder presente; scenario.ts em `r4-api-dogfood-answer-with-citations`). | ✓ Sim (integration-level — 2 tests Goal + EC-7 concurrent contra real pgvector; `pnpm --filter @usetheo/rag-api test:integration` 7 files / 33 GREEN) | Plano: `r4-api-answers-plan.md` v1.2 (SHIPPABLE_WITH_CAVEATS 70; attestation `5eb54183...`). Integration evidência: `packages/api/tests/integration/answers-pg.integration.test.ts`. Dogfood placeholder: `packages/api/dogfood/scenarios/s004-answer-with-citations/`. |
| `r4-api-webhooks` | HMAC + DLQ + delivery audit; integração `webhooks-document-created.integration.test.ts` GREEN; r6 adiciona `webhooks-outbox.integration.test.ts` (crash-window) | ✓ Sim (rc.15; integração 44/44 com r6) | rc.15 + rc.27 release records |
| `r4-api-chunks-elements` (chunks) | `GET /v1/documents/{id}/chunks` + `/v1/chunks/{id}` no spec + contract tests | ✓ chunks shippado (rc.18) | `chunks.ts` + `/v1/openapi.json` |
| `r4-api-elements` (pendente) | `DOGFOOD_PASS` via `s007-...` AND `element_locations_present == true` | ✗ Não (próximo slice elegível) | — |

**Convention para futuros scenarios:** cada slice de domínio adiciona UMA pasta `packages/api/dogfood/scenarios/sN-{slug}/` (lexicographic ordering via `globby` per `runner.ts:90`). Após o slice mergear, `pnpm --filter @usetheo/rag-api dogfood-run` exercita TODOS os scenarios acumulados em sequência (regressão automática per `regression.ts` — comparação same-`slice_invoked_from` only via EC-3).

**Threshold para mover dogfood manifest Status de `planned` → `running`** (per `.claude/rules/dogfood-golden-rule.md § 2`): ≥ 3 R4.1.x slices consecutivos com green dogfood. **Atingido desde rc.11.** Estado (2026-06-20, rc.28): todos os domínios baseline + auth/tenancy/RBAC + webhooks (com reconciler r6) shippados; suíte de integração 44/44 GREEN. Ainda assim, `v1.0.0` continua NÃO defensável sem **uso real em produção + métricas sustentadas** (per `dogfood-golden-rule.md § 1`) — o manifest segue `planned`/`running` conforme evidência real, não conforme features prontas. Não fazer claim `production-ready` sem isso (Inquebrável Rule 3 + `public-copy.md § 3`).

## Cross-references

- Lib roadmap macro: `CLAUDE.md` § Roadmap → Fase 4 (retirado do versionamento).
- Lib pipeline orchestrator: [`@usetheo/rag/pipeline`](../core/src/domain/pipeline/) (R1.5 Done).
- Schemas Zod (source of truth dos endpoints): [`@usetheo/rag/contract/*`](../core/src/contract/).
- DB schema: [`packages/core/src/infrastructure/db/schema.ts`](../core/src/infrastructure/db/schema.ts) (R0.2).
- Integration tests da lib (espelham os domínios desta API): [`packages/core/tests/integration/`](../core/tests/integration/).
- Stack de referência: [`@usetheo/memory` `packages/api/src/server/app.ts`](../../../theo-memory/packages/api/src/server/app.ts) (espelha createApp + DIP).
- `/dogfood-run` skill (executor de cenários REST E2E reais): [`.claude/skills/dogfood-run/SKILL.md`](../../.claude/skills/dogfood-run/SKILL.md).
- `cycle-dogfood-run` cycle SoT: [`.claude/rules/cycle-dogfood-run.md`](../../.claude/rules/cycle-dogfood-run.md).
- `dogfood-run-golden-rule` (WARN-only invariant LOCKED): [`.claude/rules/dogfood-run-golden-rule.md`](../../.claude/rules/dogfood-run-golden-rule.md).
- Dogfood manifest (anchor `rag-api-rest-e2e`, status `planned`): [`.claude/knowledge-base/dogfood/manifest.md`](../../.claude/knowledge-base/dogfood/manifest.md).
- ADR 0002 — gate de `/code-quality` dentro de `run_validation.py`: ``.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md`` *(removido do versionamento)*.
- Release record v0.0.0-rc.9 (cortou após ship do cycle-dogfood-run): [`.claude/knowledge-base/releases/v0.0.0-rc.9-release.md`](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md).
- Plano formal mais recente: ``dogfood-run-plan.md`` *(removido do versionamento)*. R4.1.1 baseline (POST `/v1/collections`) shipped sem `/auto-plan` formal — registrado nos commits `8fcb0c5..f784ee8` (T1.1, T1.2, T2.1, T3.x).
