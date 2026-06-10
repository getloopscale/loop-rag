# Roadmap: Ragie API Parity

> Mapeamento completo dos 30 endpoints que Ragie tem e LoopScaleRag não. Organizado em milestones incrementais por prioridade e dependência. Cada milestone é uma fatia `auto-plan`-able.

**Baseline (2026-06-10):** LoopScaleRag tem 25 endpoints. Ragie tem 55. Gap = 30.

---

## M1 — Document Content Endpoints (3 endpoints) — Quick Wins

**Dependência:** nenhuma. Reusa infra existente.
**Esforço estimado:** 1 sessão.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 1 | `GET` | `/v1/documents/:id/content` | Processed text content | Retorna `metadata.raw_content` do documento |
| 2 | `GET` | `/v1/documents/:id/summary` | LLM-generated summary | Chama `pipeline.answer("Summarize: " + raw_content)` com prompt específico |
| 3 | `PUT` | `/v1/documents/:id/file` | Replace file (multipart) | Reusa `file-to-text.ts` + pattern do PUT raw (EC-1/EC-2/EC-3 já absorvidos) |

**Gate:** 3 novos endpoints + 6+ tests GREEN.

---

## M2 — Chunk Content + Elements (4 endpoints)

**Dependência:** M1 (content endpoint pattern). Elements requer `elements` DB table (deferred em ADR D2 do r4-api-chunks plan).
**Esforço estimado:** 1-2 sessões.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 4 | `GET` | `/v1/documents/:id/chunks/:chunk_id` | Chunk within doc context | Filter `chunks` by `document_id` + `chunk_id` |
| 5 | `GET` | `/v1/documents/:id/chunks/:chunk_id/content` | Stream chunk content | Retorna `chunk.text` como stream ou plain text |
| 6 | `GET` | `/v1/documents/:id/elements` | List elements for doc | Requer `elements` table + ElementsRepository |
| 7 | `GET` | `/v1/elements/:id` | Get element by ID | Idem |

**Decisão necessária:** Criar `elements` table (atualmente deferred — ADR D2 em `r4-api-chunks-elements-plan.md`). Schema: `{id, document_id, chunk_id, type, text, metadata, index, created_at}`.

**Gate:** 4 novos endpoints + `elements` table + 8+ tests GREEN.

---

## M3 — Responses (Agentic Deep-Search) (2 endpoints)

**Dependência:** M1. Requer pipeline + LLM provider. Conceito similar ao nosso `POST /v1/answers` mas com agent loop.
**Esforço estimado:** 2 sessões.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 8 | `POST` | `/v1/responses` | Agentic deep-search response | Async job: multi-step retrieval + reasoning loop. Enfileira via pg-boss, retorna `response_id` + status `in_progress` |
| 9 | `GET` | `/v1/responses/:id` | Poll response status | Lê `responses` table: `{id, status, input, output, created_at}` |

**Diferença do nosso `/v1/answers`:** Responses é async + agentic (multi-hop reasoning), Answers é sync + single-hop. Ambos coexistem.

**Decisão necessária:** Schema `responses` table. Status: `in_progress → completed → failed`.

**Gate:** 2 novos endpoints + `responses` table + agent loop + 6+ tests GREEN.

---

## M4 — Partitions (6 endpoints)

**Dependência:** nenhuma direta. Conceito análogo às nossas Collections mas com resource limits.
**Esforço estimado:** 1-2 sessões.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 10 | `GET` | `/v1/partitions` | List partitions | CRUD sobre `partitions` table |
| 11 | `POST` | `/v1/partitions` | Create partition | `{name, description, limits}` |
| 12 | `GET` | `/v1/partitions/:id` | Get partition + usage stats | Join com counts de documents/chunks |
| 13 | `PATCH` | `/v1/partitions/:id` | Update partition | Metadata + description |
| 14 | `DELETE` | `/v1/partitions/:id` | Delete partition + cascade | Cascade docs + chunks + embeddings |
| 15 | `PUT` | `/v1/partitions/:id/limits` | Set resource limits | `{pages_hosted_limit_monthly, ...}` |

**Decisão necessária:** Partitions vs Collections — coexistem? Partitions são multi-tenant isolation (data boundaries), Collections são agrupamento lógico (dentro de um tenant). Ragie não tem Collections.

**Opção recomendada:** Partitions = tenant isolation layer ACIMA de Collections. Um Partition contém N Collections. Documents pertencem a 1 Collection dentro de 1 Partition.

**Gate:** 6 novos endpoints + `partitions` table + limits enforcement + 10+ tests GREEN.

---

## M5 — Instructions & Entities (8 endpoints)

**Dependência:** M2 (elements table). Instructions requer LLM extraction pipeline.
**Esforço estimado:** 2-3 sessões.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 16 | `GET` | `/v1/instructions` | List instructions | CRUD sobre `instructions` table |
| 17 | `POST` | `/v1/instructions` | Create extraction instruction | `{name, prompt, entity_schema, scope, active}` |
| 18 | `PATCH` | `/v1/instructions/:id` | Update instruction | Partial update |
| 19 | `DELETE` | `/v1/instructions/:id` | Delete instruction + entities | Cascade |
| 20 | `GET` | `/v1/instructions/:id/entities` | List extracted entities | Join `entities` table |
| 21 | `GET` | `/v1/instructions/:id/entity-extraction-logs` | Extraction logs | Audit trail |
| 22 | `GET` | `/v1/documents/:id/entities` | Entities for a document | Filter by doc_id |

**Componentes necessários:**
- `instructions` table: `{id, name, prompt, entity_schema, scope, active, filter, created_at}`
- `entities` table: `{id, instruction_id, document_id, chunk_id, data, created_at}`
- `entity_extraction_logs` table: `{id, instruction_id, document_id, status, error, created_at}`
- LLM extraction worker (pg-boss job) que processa docs contra instructions ativas
- Webhook event `entity.extracted`

**Gate:** 7 novos endpoints (PUT deprecated) + 3 tables + extraction worker + 12+ tests GREEN.

---

## M6 — Connections (11 endpoints)

**Dependência:** M4 (partitions para partition_strategy). Requer OAuth flow + provider adapters.
**Esforço estimado:** 4-6 sessões (mais complexo — cada provider é um adapter).

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 23 | `POST` | `/v1/connection` | Create non-OAuth connection | S3, FTP, etc. |
| 24 | `GET` | `/v1/connections` | List connections | CRUD |
| 25 | `POST` | `/v1/connections/oauth` | OAuth redirect URL | OAuth 2.0 flow |
| 26 | `GET` | `/v1/connections/source-type` | Available connector types | Static registry |
| 27 | `GET` | `/v1/connections/:id` | Get connection | |
| 28 | `PUT` | `/v1/connections/:id` | Update connection | |
| 29 | `PUT` | `/v1/connections/:id/enabled` | Enable/disable sync | |
| 30 | `GET` | `/v1/connections/:id/stats` | Sync stats | |
| 31 | `PUT` | `/v1/connections/:id/limit` | Set sync limits | |
| 32 | `POST` | `/v1/connections/:id/delete` | Schedule deletion | |
| 33 | `POST` | `/v1/connections/:id/sync` | Trigger sync | |

**Componentes necessários:**
- `connections` table: `{id, name, source_type, config, status, enabled, partition_id, created_at}`
- `connection_syncs` table: `{id, connection_id, status, started_at, finished_at, docs_synced}`
- OAuth 2.0 flow (authorization_code grant)
- Provider adapters: Google Drive, Notion, Confluence, Slack, Salesforce, etc.
- Sync worker (pg-boss recurring job)
- 4 webhook events: `connection.sync_started/progress/finished`, `connection.limit_exceeded`

**Gate:** 11 novos endpoints + sync worker + ≥1 provider adapter (Google Drive) + 15+ tests GREEN.

---

## M7 — Authenticators (4 endpoints)

**Dependência:** M6 (connections). White-label OAuth credential management.
**Esforço estimado:** 1 sessão.

| # | Método | Path | Descrição | Como implementar |
|---|---|---|---|---|
| 34 | `POST` | `/v1/authenticators` | Create OAuth credentials | `{provider, name, client_id, client_secret}` |
| 35 | `GET` | `/v1/authenticators` | List authenticators | CRUD |
| 36 | `POST` | `/v1/authenticators/:id/connection` | Create connection via authenticator | Bridge to M6 |
| 37 | `DELETE` | `/v1/authenticators/:id` | Delete authenticator | Cascade check |

**Componentes necessários:**
- `authenticators` table: `{id, provider, name, client_id, client_secret_hash, domain, created_at}`
- Encryption at rest para `client_secret`

**Gate:** 4 novos endpoints + encrypted storage + 6+ tests GREEN.

---

## M8 — Webhook Events Expansion (6 new event types)

**Dependência:** M4 (partitions), M6 (connections). Expandir de 3 para 9 event types.
**Esforço estimado:** 1 sessão.

| # | Evento | Trigger |
|---|---|---|
| 1 | `document.deleted` | DELETE document (atualmente reservado, não emitido) |
| 2 | `entity.extracted` | Instruction extracts entities from a document |
| 3 | `connection.sync_started` | Connection sync begins |
| 4 | `connection.sync_progress` | Sync in progress (periodic) |
| 5 | `connection.sync_finished` | Sync completed |
| 6 | `connection.limit_exceeded` | Connection hits sync limit |

**Gate:** 6 novos event types + delivery via existing webhook infra + 6+ tests GREEN.

---

## Resumo do Roadmap

| Milestone | Endpoints | Esforço | Dependência | Valor |
|---|---|---|---|---|
| **M1** Document content | 3 | 1 sessão | — | Quick wins; UX parity |
| **M2** Chunks + Elements | 4 | 1-2 sessões | M1 | Structured data access |
| **M3** Responses (agentic) | 2 | 2 sessões | M1 | Deep-search differentiator |
| **M4** Partitions | 6 | 1-2 sessões | — | Multi-tenant isolation |
| **M5** Instructions/Entities | 8 | 2-3 sessões | M2 | Structured extraction |
| **M6** Connections | 11 | 4-6 sessões | M4 | Third-party integrations |
| **M7** Authenticators | 4 | 1 sessão | M6 | White-label OAuth |
| **M8** Webhook events | 6 events | 1 sessão | M4, M6 | Event completeness |

**Total: 38 new endpoints/events across 8 milestones.**
**After completion: 25 + 30 = 55 endpoints — full Ragie parity + LoopScaleRag exclusives (answers, streaming SSE, local reranking, hybrid RRF, retry, collections).**

---

## Priorização recomendada

```
M1 (quick wins) → M2 (elements) → M4 (partitions) → M3 (responses) → M5 (entities) → M6 (connections) → M7 (authenticators) → M8 (events)
```

M1-M2 são quick wins imediatos. M4 é foundation para multi-tenant. M3 é diferenciador competitivo. M5-M8 são enterprise features que podem esperar pelo feedback de early adopters.
