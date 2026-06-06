# `@usetheo/rag-api` — Roadmap

> REST API server para `@usetheo/rag`. Hono + `@hono/zod-openapi`. Em construção como parte da Fase 4 (R4.1) do roadmap macro em [`../../CLAUDE.md`](../../CLAUDE.md).

**Status (2026-06-05):** Em construção. Workspace scaffold + `POST/GET/PATCH/DELETE /v1/collections` (in-memory baseline R4.1.1) + **R4.1.2 Postgres-backed persistence done** (DIP swap via `createApp({pool})`; integration suite 10/10; dogfood 9/9 contra real pgvector) em `develop`. Versão `@usetheo/rag-api` (`packages/api/package.json`): `0.0.0-rc.0`. Versão do projeto / lib (tag git): `v0.0.0-rc.9` — cortou após shipar `cycle-dogfood-run` (rule + golden rule + skill + runner + scenario `s001-collection-crud` + `check_dogfood_run()` em `run_validation.py`); próximo corte virá após `/review` de R4.1.2 em `develop`. Ver [release record](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md).

## Princípios

- **Um endpoint por contrato Zod.** Toda rota REST reusa o schema da lib (`@usetheo/rag/contract/*`) como source of truth para request/response. Sem definir tipos paralelos.
- **OpenAPI auto-gerado.** `@hono/zod-openapi` produz `/openapi.json` automaticamente. Sem doc drift.
- **Fatias por domínio, não por endpoint.** Uma fatia entrega TODOS os endpoints de UM domínio (CRUD + webhooks relacionados), em vez de salpicar POST aqui, GET ali. Reduz orphans + force-revisita do domínio.
- **Pipeline reuse.** `/documents` POST consome `@usetheo/rag/pipeline.ingest`; `/retrievals` POST consome `pipeline.query`; `/answers` POST consome `pipeline.answer`. Zero re-implementação.
- **DIP nas integrações.** Pool Postgres, embedder, LLM provider são injetados em `createApp(options)`, não hard-coded. Stub providers para CI/teste.

## Mapa Domínio → Endpoints → Schemas → Tables

Cada linha corresponde a um diretório de contract Zod em [`packages/rag/src/core/`](../rag/src/core/) e ao integration test correspondente em [`packages/rag/tests/integration/`](../rag/tests/integration/).

| Domínio (lib) | Endpoints REST planejados | DB tables | Pipeline consumed | Contract schemas reused |
|---|---|---|---|---|
| `collection` | POST `/v1/collections` · GET (list+by_id) · PATCH · DELETE | `collections` | — | `Collection`, `CreateCollectionParams` |
| `document` | POST `/v1/documents` (raw + from_url) · GET (list+by_id, status polling) · PATCH (raw/from_url/metadata) · DELETE (cascade) | `documents`, `chunks`, `embeddings` | `pipeline.ingest` | `Document`, `CreateDocumentRawParams`, `CreateDocumentFromUrlParams`, `UpdateDocument*`, `PatchDocumentMetadataParams`, `DocumentStatus` (4-state: pending/processing/ready/failed), `Mode` (TextualMode + VideoMode + MediaModeParam) |
| `chunk` | GET `/v1/documents/{id}/chunks` (paginated) · GET `/v1/chunks/{id}` | `chunks` | — | `Chunk`, `ChunkMetadata` |
| `retrieval` | POST `/v1/retrievals` (`strategy: vector\|keyword\|hybrid` — vector MVP; keyword/hybrid retornam 501 enquanto R2.1 não shippar) | `chunks`, `embeddings` | `pipeline.query` (vector) | `RetrieveParams`, `RetrievalResponse`, `RetrievalStrategy`, `MetadataFilter`, `ScoredChunk` |
| `answer` | POST `/v1/answers` (non-streaming MVP; streaming SSE adiado para R3.3) | — | `pipeline.answer` | `Answer`, `Citation`, `CreateAnswerParams` |
| `element` | GET `/v1/documents/{id}/elements` ou nested em chunks | (FK em `chunks`) | — | `Element`, `Location` |
| `webhook` | POST/GET/DELETE `/v1/webhook_endpoints` · GET `/v1/webhook_deliveries` (audit) | `webhook_endpoints`, `webhook_deliveries` | Listener pattern em `pipeline.ingest` + lifecycle de documents/collections | `Endpoint`, `Payload`, `EventType` (8: `document.created/status_changed/deleted`, `collection.created/updated/deleted/limit_exceeded`, `reserved`) |

**Componentes internos** (`loaders`, `chunkers`, `embedders`, `retrievers`, `llm-providers`, `pipeline`) NÃO viram endpoints diretos — são consumidos via os endpoints acima.

## Slicing por domínio

Cada fatia abaixo é uma futura invocação de `/auto-plan {slug}`. Slugs prefixados com `r4-api-` para distinguir das outras peças da Fase 4 macro (R4.2 SDK TS, R4.3 SDK Python, etc).

### R4.1.1 — Collections (in-memory baseline) · **em progresso**

- Endpoints: POST `/v1/collections` (done), GET (list + by_id), PATCH, DELETE.
- Persistência: in-memory `Map<string, Collection>`.
- Gate atingido (parcial): `pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS` + scenario `s001-collection-crud` (4 sub-cases real HTTP, exercita POST `/v1/collections` 4 formas). `pnpm --filter @usetheo/rag-api smoke` (legacy single-shot) mantido como fallback. Evidência runtime persistida em `.claude/knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/run.{json,md}` (gitignored per `audit-trail-rotation.md`).
- Restante: contract tests cobrindo GET/PATCH/DELETE + 404 paths.
- Slug: `r4-api-collections-baseline`.

### R4.1.2 — Collections + Postgres — **Done (2026-06-05)**

- Substituiu in-memory `Map` por `PostgresCollectionsRepository` via Drizzle contra `collections` table (schema R0.2 reusado).
- Pool opcional injetado em `createApp({pool})` via DIP; fallback in-memory preservado (contract tests rc.9 baseline 14/14 GREEN sem DB).
- `packages/api/src/server.ts` (prod entry) lê `THEORAG_PG_URI`, cria Pool, injeta + SIGTERM handler chama `pool.end()` — EC-3 absorvido (fechou risco data-loss-em-prod).
- Gate atingido: (a) `pnpm --filter @usetheo/rag-api test:integration` → 10/10 GREEN contra real pgvector (8 mirror contract + 1 persistence_roundtrip via raw SELECT + 1 EC-2 synthetic-name invariant); (b) `SLICE_SLUG=r4-api-collections-pg pnpm --filter @usetheo/rag-api dogfood-run` → DOGFOOD_PASS com 9/9 sub-cases passed (evidence em `.claude/knowledge-base/dogfood/evidence/2026-06-05-162523-r4-api-collections-pg/`); (c) bare `pnpm dogfood-run` → DOGFOOD_PASS (rc.9 backward compat preserved — sub-case 9 skipped-as-passed quando env-gate off).
- Slug: `r4-api-collections-pg`. Plan attested SHA `0daeca65...60604b`, verdict SHIPPABLE 98.0. Commits: 52c4107 (deps + subpath) · ba70df8 (PostgresRepo + async interface) · 6d771da (createApp pool + server.ts EC-3) · c6d1dab (vitest.integration config + helpers) · bf259c3 (10 integration scenarios) · 4f03a40 (dogfood sub-case 9) · 2a523c6 (runner pool injection).

### R4.1.3 — Documents (DONE 2026-06-06)

- **Status**: DONE (2026-06-06) — async ingest path shipped at thousands-of-users scale; pipeline.ingest worker composition deferred to backlog `r4-api-worker-pipeline-wiring`.
- **6 endpoints shipped**: POST `/v1/documents/raw` + POST `/v1/documents/url` (com EC-1 SSRF guard via `assertPublicUrl` BEFORE fetch) + GET `/v1/documents` (?collection_id= filter) + GET `/v1/documents/:id` + PATCH `/v1/documents/:id` + DELETE `/v1/documents/:id` (EC-3 status='deleting' transition + cascade). POST `/v1/documents/:id/retry` deferred → backlog `r4-api-documents-retry-endpoint`.
- **MVP**: apenas `mode: 'fast'` (per EC-23 da lib); `hi_res`/`agentic_ocr` schema validation deferred → backlog `r4-api-documents-mode-validation`.
- **Gate atingido**: (a) `SLICE_SLUG=r4-api-documents THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` → **DOGFOOD_PASS** (score_cap 100, 2 scenarios, 0 regressions); s002 ships 4 sub-cases including `persistence_roundtrip_pg` via independent `pg.Client` raw SELECT; (b) `pnpm --filter @usetheo/rag-api test:integration` → **24/24 GREEN** (15 collections-pg + 9 documents-pg); EC-2 race scenario proves concurrent POST x5 same content → all return same id + exactly 1 Postgres row via partial unique idx `documents_collection_sha256_unique`; (c) `pnpm --filter @usetheo/rag-api test` → **103/103 contract** PASS.
- **EC absorptions**: EC-1 SSRF, EC-2 race recovery (real Postgres + Drizzle .cause unwrap), EC-3 DELETE coordination via 5-state machine + worker self-abort.
- **Architectural notes**: pg-boss ^10.4.2 (Node-20-compatible; v11+ deferred → backlog `r4-api-pg-boss-major-bump`); in-tree `graceful-drain.ts` replacing `@ladjs/graceful` per Rule 9 exception (c); single-worker MVP cap (`docker-compose.yaml` worker `replicas: 1` per EC-4) — multi-worker scale-out → backlog `r4-api-worker-horizontal-scale` (Postgres-backed `rate_buckets` SELECT FOR UPDATE).
- **Slug**: `r4-api-documents`. Plan v1.3 (after 3 revisions: v1.0→v1.1 absorbed 5 MUST FIX edge cases; v1.1→v1.2 swapped @ladjs/graceful for in-tree drain; v1.2→v1.3 pg-boss pin bump after Node-engine ERR_PNPM_UNSUPPORTED_ENGINE at halt-loop iter 2). Plan-confidence verdict SHIPPABLE_WITH_CAVEATS 86.8.
- **Deferred backlogs surfaced** (8 total — track in backlog grid below or future ROADMAP cycles): `r4-api-documents-retry-endpoint`, `r4-api-documents-delete-cancel-optimization`, `r4-api-documents-mode-validation`, `r4-api-worker-pipeline-wiring`, `r4-api-sha256-backfill`, `r4-api-pg-boss-major-bump`, `r4-api-parsing-retry-once-only`, `r4-api-dogfood-worker-subprocess`.

### R4.1.4 — Retrievals

- POST `/v1/retrievals` com `strategy: 'vector'` (MVP), `top_k`, `filter` (MetadataFilter JSONB), `collection_id`.
- Schema aceita `keyword`/`hybrid` mas retorna 501 enquanto R2.1 não shippar (CLAUDE.md pergunta #4).
- Gate proposto: corpus 100 chunks ingested + POST retrieval com query semântica → `response.results[0].score > 0.7` + 5 itens; latency p95 < 500ms.
- Bloqueador: R4.1.3.
- Slug: `r4-api-retrievals`.

### R4.1.5 — Answers

- POST `/v1/answers` (full RAG; `pipeline.answer`). Non-streaming.
- LLM provider injetado em `createApp({llmProvider})` — default OpenAI via env, stub para CI.
- Streaming SSE DEFERRED para R4.1.5.x (depende de R3.3 na lib).
- Gate proposto: POST question → 200 + `answer.text` não-vazio + `answer.citations[]` non-empty referenciando chunks reais via short-id markers (`[shortId]`).
- Bloqueador: R4.1.4 + decisão de provider default no deployment.
- Slug: `r4-api-answers`.

### R4.1.6 — Webhooks

- POST/GET/DELETE `/v1/webhook_endpoints`; GET `/v1/webhook_deliveries` (read-only audit).
- Delivery system: background worker assinando payload com HMAC; retry exponential; DLQ via `webhook_deliveries.delivered_at IS NULL`.
- Eventos disparados de `pipeline.ingest` + lifecycle de documents/collections (listener pattern).
- Gate proposto: registrar endpoint → criar document → endpoint recebe `document.created` em ≤5s com HMAC válido; `delivered_at IS NOT NULL`.
- Bloqueador: R4.1.3 (eventos `document.*`) + R4.1.2 (eventos `collection.*`).
- Slug: `r4-api-webhooks`.

### R4.1.7 — Chunks + Elements (read-only)

- GET `/v1/documents/{id}/chunks` (paginated); GET `/v1/chunks/{id}`; GET `/v1/documents/{id}/elements` (figures/tables/sections com coords).
- Gate proposto: documento fixture com elements estruturados → GET retorna chunks com `element_id` + GET element devolve location coords.
- Bloqueador: R4.1.3.
- Slug: `r4-api-chunks-elements`.

## Cross-cutting (paralelo às fatias por domínio)

Estas fatias não pertencem a um domínio; vivem horizontalmente. Slugs descritivos.

| Slice | Escopo | Bloqueador | Quando rodar |
|---|---|---|---|
| `r4-api-auth-baseline` | API key middleware + `AuthVerifier` injetado em `createApp` (espelha `@usetheo/memory/server/app.ts`) | Decisão A1 abaixo | Antes de exposição pública; depois de R4.1.5 |
| `r4-api-openapi-public` | Publicar OpenAPI spec auto-gerado em `/openapi.json` + docs site (Stoplight/Swagger UI/Scalar) | R4.1.5 (todos endpoints baseline) | Após R4.1.5 |
| `r4-api-observability` | OTel tracing per request + structured logs + request id | R2.4 (lib spans) | Após R2.4 |
| `r4-api-rate-limiting` | Rate limit por API key + multi-tenant quotas | `r4-api-auth-baseline` | Após auth |
| `r4-api-deploy` | Dockerfile prod + CI release pipeline + healthz 2-tier (warming-up + DB probe) | — | Paralelo a qualquer fatia de domínio |
| `r4-api-ci-workspaces` | GitHub Actions: cache pnpm + matrix per package + integration job com pgvector service | — | Logo após R4.1.2 |
| `r4-api-dogfood-run` | `cycle-dogfood-run` SoT + golden rule (WARN-only LOCKED § 4) + `/dogfood-run` skill + runner em `packages/api/dogfood/runner.ts` + scenario `s001-collection-crud` + `check_dogfood_run()` wired ANTES de `check_code_quality()` em `run_validation.py` + ADR 0002 (`cq-gate-in-validate`) materializado | — | **Done v0.0.0-rc.9 (2026-06-05)** — base de cycle para todas as fatias de domínio abaixo |
| `r4-api-error-handling` | Handler-side typed-error mapping + global `app.onError` para classes Postgres (23505 unique → 409 Conflict; 23503 FK → 422; 40001/40P01 serialization → 503 Retry-After). Inclui H3 LSP divergence em-memory vs Postgres (in-memory aceita duplicates name; PG 23505 vira 500 atual sem mapping) — fix elimina divergence. | R4.1.2 (Postgres collections é first consumer) | Após R4.1.3 documents (segundo consumer; aplica Rule of 3) |
| `r4-api-worker-horizontal-scale` | Replace in-process token-bucket (R4.1.3 ADR D5 single-worker MVP) with Postgres-backed `rate_buckets(provider, model, tokens, last_refill)` table + SELECT FOR UPDATE on bucket row. Enables `docker compose deploy.replicas: N` for worker service without breaking OpenAI rate-limit math. Includes integration test that runs 3 worker replicas in parallel + asserts collective embedding RPM ≤ tier-1 ceiling. | R4.1.3 (single-worker MVP shipped first; r4-api-worker-horizontal-scale only triggers when sustained throughput proves single-worker insufficient — measure first, scale second). | After R4.1.3 measures actual sustained throughput; ship when demand justifies multi-worker complexity budget. Per EC-4 absorbed in R4.1.3 plan v1.1. |

## Sequência sugerida (dependências)

```
R4.1.1 collections in-memory (em progresso)
       │
       ▼
R4.1.2 collections + Postgres ──┬──► r4-api-ci-workspaces (paralelo)
       │                         │
       ▼                         │
R4.1.3 documents ────────────────┼──► R4.1.6 webhooks
       │                         │
       ▼                         │
R4.1.4 retrievals (vector MVP)   │
       │                         │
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

R2.1 (hybrid retrieval na lib) destrava `strategy: 'keyword'|'hybrid'` no R4.1.4 — sem R2.1, endpoint retorna 501. R3.3 (streaming SSE na lib) destrava streaming no R4.1.5.

## Open questions específicas da API

Distintas das perguntas em aberto do CLAUDE.md (que são sobre a lib).

| # | Tema | Impacto | Estado |
|---|---|---|---|
| A1 | Auth backend: API key simples vs OAuth2/OIDC vs JWT | `r4-api-auth-baseline` | sem decisão |
| A2 | Multi-tenancy: header `X-Tenant-Id`? Row-level isolation por tenant? | R4.1.6 (delivery por tenant) | sem decisão |
| A3 | Rate-limiting backend: in-memory token bucket vs Redis vs Postgres | `r4-api-rate-limiting` | sem decisão |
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
| `r4-api-documents` | `DOGFOOD_PASS` via `s002-document-ingest-ready` (NEW) AND `document_status_ready_within_5s_txt == true` AND `cascade_delete_verified == true` | ✗ Não (slice futuro — R4.1.3; primeiro scenario com OpenAI real → `openai_cost_usd > 0`) | — |
| `r4-api-retrievals` | `DOGFOOD_PASS` via `s003-vector-retrieval-top1` (NEW) AND `vector_top1_score > 0.7 on gold corpus` AND `latency_p95_ms < 500` | ✗ Não (slice futuro — R4.1.4) | — |
| `r4-api-answers` | `DOGFOOD_PASS` via `s004-answer-with-citations` (NEW) AND `answer_text_non_empty == true` AND `citations_count >= 1` | ✗ Não (slice futuro — R4.1.5) | — |
| `r4-api-webhooks` | `DOGFOOD_PASS` via `s006-webhook-document-created` (NEW) AND `delivered_within_5s_hmac_valid == true` AND `delivery_row_present == true` | ✗ Não (slice futuro — R4.1.6) | — |
| `r4-api-chunks-elements` | `DOGFOOD_PASS` via `s007-chunks-elements-read` (NEW) AND `paginated_chunks_returned == true` AND `element_locations_present == true` | ✗ Não (slice futuro — R4.1.7) | — |

**Convention para futuros scenarios:** cada slice de domínio adiciona UMA pasta `packages/api/dogfood/scenarios/sN-{slug}/` (lexicographic ordering via `globby` per `runner.ts:90`). Após o slice mergear, `pnpm --filter @usetheo/rag-api dogfood-run` exercita TODOS os scenarios acumulados em sequência (regressão automática per `regression.ts` — comparação same-`slice_invoked_from` only via EC-3).

**Threshold para mover dogfood manifest Status de `planned` → `running`** (per `.claude/rules/dogfood-golden-rule.md § 2` + `.claude/knowledge-base/dogfood/manifest.md`): ≥ 3 R4.1.x slices consecutivos com green dogfood evidence. R4.1.1 (este slice em progresso) conta como 0.5 (POST done, restante pendente). Próximos: R4.1.2, R4.1.3, R4.1.4 → atinge threshold; só então `v1.0.0` é defensável.

## Cross-references

- Lib roadmap macro: [`../../CLAUDE.md`](../../CLAUDE.md) § Roadmap → Fase 4.
- Lib pipeline orchestrator: [`@usetheo/rag/pipeline`](../rag/src/pipeline/) (R1.5 Done).
- Schemas Zod (source of truth dos endpoints): [`@usetheo/rag/contract/*`](../rag/src/core/).
- DB schema: [`packages/rag/src/vectorstore/schema.ts`](../rag/src/vectorstore/schema.ts) (R0.2).
- Integration tests da lib (espelham os domínios desta API): [`packages/rag/tests/integration/`](../rag/tests/integration/).
- Stack de referência: [`@usetheo/memory/src/server/app.ts`](../../theo-memory/src/server/app.ts) (espelha createApp + DIP).
- `/dogfood-run` skill (executor de cenários REST E2E reais): [`.claude/skills/dogfood-run/SKILL.md`](../../.claude/skills/dogfood-run/SKILL.md).
- `cycle-dogfood-run` cycle SoT: [`.claude/rules/cycle-dogfood-run.md`](../../.claude/rules/cycle-dogfood-run.md).
- `dogfood-run-golden-rule` (WARN-only invariant LOCKED): [`.claude/rules/dogfood-run-golden-rule.md`](../../.claude/rules/dogfood-run-golden-rule.md).
- Dogfood manifest (anchor `rag-api-rest-e2e`, status `planned`): [`.claude/knowledge-base/dogfood/manifest.md`](../../.claude/knowledge-base/dogfood/manifest.md).
- ADR 0002 — gate de `/code-quality` dentro de `run_validation.py`: [`.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md`](../../.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md).
- Release record v0.0.0-rc.9 (cortou após ship do cycle-dogfood-run): [`.claude/knowledge-base/releases/v0.0.0-rc.9-release.md`](../../.claude/knowledge-base/releases/v0.0.0-rc.9-release.md).
- Plano formal mais recente: [`dogfood-run-plan.md`](../../.claude/knowledge-base/plans/dogfood-run-plan.md). R4.1.1 baseline (POST `/v1/collections`) shipped sem `/auto-plan` formal — registrado nos commits `8fcb0c5..f784ee8` (T1.1, T1.2, T2.1, T3.x).
