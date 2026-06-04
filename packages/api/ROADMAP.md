# `@usetheo/rag-api` — Roadmap

> REST API server para `@usetheo/rag`. Hono + `@hono/zod-openapi`. Em construção como parte da Fase 4 (R4.1) do roadmap macro em [`../../CLAUDE.md`](../../CLAUDE.md).

**Status (2026-06-04):** Em construção. Workspace scaffold + `POST /v1/collections` (in-memory) committed em `develop`. Versão: `0.0.0-rc.0`.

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
- Gate atingido (parcial): `pnpm --filter @usetheo/rag-api smoke` → POST → 201 + `id: col_*`.
- Restante: contract tests cobrindo GET/PATCH/DELETE + 404 paths.
- Slug: `r4-api-collections-baseline`.

### R4.1.2 — Collections + Postgres

- Substitui in-memory `Map` por persistência via Drizzle contra `collections` table (R0.2 schema já existe).
- Pool injetado em `createApp({pool})` via DIP (espelha pattern do `@usetheo/memory/server/app.ts`).
- Gate proposto: integration test full CRUD via API → verifica row no Postgres (insert/select/update/delete).
- Bloqueador: nenhum (lib + schema prontos).
- Slug: `r4-api-collections-pg`.

### R4.1.3 — Documents

- POST raw + POST from_url (consome `pipeline.ingest`); GET com `status` polling 4-state; PATCH (raw/from_url/metadata); DELETE cascade chunks+embeddings.
- MVP: apenas `mode: 'fast'` (per EC-23 da lib); `hi_res`/`agentic_ocr` aceitos no schema mas DEFERRED.
- Gate proposto: POST sync mode=fast → 201 + `id: doc_*` + `status: 'ready'` em ≤5s para TXT/MD; `status: 'processing'` polling para PDF grande; DELETE remove cascata (verifica via SELECT em `chunks`+`embeddings`).
- Bloqueador: R4.1.2.
- Slug: `r4-api-documents`.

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

Cada slice declara dogfood gate no plan correspondente em `.claude/knowledge-base/plans/{slug}-plan.md`. Padrão proposto:

| Slug | Métrica do gate |
|---|---|
| `r4-api-collections-baseline` | `smoke_status_201_with_id == true` AND `crud_in_memory_passes == true` |
| `r4-api-collections-pg` | `crud_roundtrip_persisted_to_postgres == true` |
| `r4-api-documents` | `document_status_ready_within_5s_txt == true` AND `cascade_delete_verified == true` |
| `r4-api-retrievals` | `vector_top1_score > 0.7 on gold corpus` AND `latency_p95_ms < 500` |
| `r4-api-answers` | `answer_text_non_empty == true` AND `citations_count >= 1` |
| `r4-api-webhooks` | `delivered_within_5s_hmac_valid == true` AND `delivery_row_present == true` |
| `r4-api-chunks-elements` | `paginated_chunks_returned == true` AND `element_locations_present == true` |

## Cross-references

- Lib roadmap macro: [`../../CLAUDE.md`](../../CLAUDE.md) § Roadmap → Fase 4.
- Lib pipeline orchestrator: [`@usetheo/rag/pipeline`](../rag/src/pipeline/) (R1.5 Done).
- Schemas Zod (source of truth dos endpoints): [`@usetheo/rag/contract/*`](../rag/src/core/).
- DB schema: [`packages/rag/src/vectorstore/schema.ts`](../rag/src/vectorstore/schema.ts) (R0.2).
- Integration tests da lib (espelham os domínios desta API): [`packages/rag/tests/integration/`](../rag/tests/integration/).
- Stack de referência: [`@usetheo/memory/src/server/app.ts`](../../theo-memory/src/server/app.ts) (espelha createApp + DIP).
- Plano atual baseline (R4.1.1): [`../../.claude/knowledge-base/plans/r4-1-monorepo-api-plan.md`](../../.claude/knowledge-base/plans/r4-1-monorepo-api-plan.md).
