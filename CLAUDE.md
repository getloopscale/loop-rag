# CLAUDE.md — TheoRag

Contrato entre o Claude e o projeto **TheoRag / `@usetheo/rag`** — a infraestrutura de RAG (Retrieval-Augmented Generation) open-source do ecossistema [Theo](https://usetheo.dev). Leia este arquivo **e** o `CLAUDE.md` global (`/home/paulo/.claude/CLAUDE.md`) antes de editar qualquer coisa neste repositório.

Os princípios inquebráveis globais aplicam-se incondicionalmente. As regras específicas do TheoRag abaixo apenas adicionam contexto e travamentos locais — nunca relaxam o global.

---

## O que é este projeto

TheoRag é uma infraestrutura open-source para criar aplicações de IA que respondem com base em documentos próprios. Pipeline de 7 etapas: ingestão → processamento → chunking → embeddings → indexação → recuperação → resposta. Stack alinhada ao `@usetheo/memory` (TypeScript + Drizzle + Postgres + pgvector).

**Este repositório (`@usetheo/rag`) entrega apenas a lib pura** que executa o pipeline programaticamente. A "plataforma" descrita no PRD (API REST `POST /v1/*`, workers assíncronos, dashboard, SDK Python) vive em outros repositórios — não aqui.

### Hierarquia de autoridade

1. **Código** (quando existir) — realidade.
2. **[`PRD.md`](./PRD.md)** — visão de produto e requisitos. Vence sobre o README em conflito de produto.
3. **[`README.md`](./README.md)** — narrativa pública para consumidores.
4. **Este arquivo** — contrato de engenharia local. Vence sobre o PRD em decisões de engenharia (linguagem, deps, arquitetura) — porque o PRD foi explicitamente reconciliado com este contexto (ver nota em PRD §12.2). Se divergir, atualize no mesmo PR.

**Status atual (2026-06-04):** Fase 0 + R1.1 (Loaders) + R1.2 (Chunkers) + R1.3 (Embedders) + R1.4 + R1.4.x + R1.4.x.1 + R1.4.x.2 (Retrievers + hardening) + R1.5 (Pipeline orchestrator + LlmProvider DIP) + R1.5.x (review caveats cleanup) entregues. **Próximo: R2.1 Hybrid retrieval.**

- **Fase 0:** contract layer (`src/core/{8 modules}`), DB schema com HNSW (`src/vectorstore/`), 53 integration tests verdes contra `ankane/pgvector:v0.5.1`.
- **R1.1 Done:** `src/loaders/` com interface `Loader<TIn>` (subpath export `@usetheo/rag/loaders`) + 4 impls (`createTxtLoader`, `createUnpdfLoader`, `createRemarkMdLoader`, `createRehypeHtmlLoader`); dogfood gate `loaded_chunks_count = 4` (target `>= 4`). PR #1 mergeado; tag `v0.0.0-rc.1`; plano arquivado em `completed/`.
- **R1.2 Done:** `src/chunkers/` com interfaces `Chunker<TIn>` + `Tokenizer` (subpath `@usetheo/rag/chunkers`) + 3 factories (`createTiktokenTokenizer` WASM-backed, `createRecursiveCharacterChunker`, `createHeadingAwareChunker`); dogfood gate `chunks_within_token_budget = 1.0` (target `>= 0.99`). PR #2 mergeado; tag `v0.0.0-rc.2`; plano arquivado.
- **R1.3 Done (stub + openai; local DEFERRED):** `src/embedders/` com interface `Embedder` (subpath `@usetheo/rag/embedders`) + 2 factories MVP (`createStubEmbedder` promovido de R0.3; `createOpenAIEmbedder` com Matryoshka discrete dims + retry-with-jitter + precise tiktoken truncation); `openai ^4.77.0` → `^6.41.0`. `createLocalEmbedder` DEFERRED para R1.3.x (Blueprint EC-7 path c — schema `vector(1536)` vs Xenova all-MiniLM 384 dim mismatch). Dogfood gate `embeddings_determinism_and_separation = 1` (target `== 1`). **R1.5.x extension:** `Embedder` interface gains 2 readonly fields `provider: 'stub' | 'openai'` + `model: string` para R1.5 pipeline persistir provider identity em `embeddings.provider` + `embeddings.model` (F-arch-1 fix). PR #3 mergeado; tag `v0.0.0-rc.3`; plano arquivado.
- **R1.4 Done + R1.4.x hardening + R1.4.x.1 caveats + R1.4.x.2 HNSW test hardening:** `src/retrievers/` com `Retriever` interface (DIP) + `createVectorRetriever({pool, embedder})` em subpath `@usetheo/rag/retrievers`; pgvector cosine + HNSW index (`embeddings_vector_hnsw`); filter composer com nova API `composeFilter(filter, builder: ParamBuilder)` (R1.4.x.1 breaking change); SQL emit hardening (qualifier `c.metadata->>` + jsonb_typeof guard); `ensureHnswIndex(pool)` helper para drizzle-kit pgvector DDL gap. 4 dogfood gates: `retrievers_hardening_gates_passed = 8` (R1.4.x), `review_caveats_absorbed = 10` (R1.4.x.1), `hnsw_test_robustness_passed = 5` (R1.4.x.2). Tags `v0.0.0-rc.4` → `v0.0.0-rc.7`; planos arquivados em `completed/`.
- **R1.5 Done + R1.5.x review caveats cleanup:** `src/pipeline/` com `createAnswerPipeline({pool, loader, chunker, embedder, retriever, llmProvider}): Pipeline` factory em subpath `@usetheo/rag/pipeline` (3 métodos: `ingest`/`query`/`answer`); `src/llm-providers/` com `LlmProvider` interface (DIP) + 2 factories MVP (`createStubLlmProvider` zero-dep determinístico + `createOpenAILlmProvider` chat completions via `openai ^6.41.0`) em subpath `@usetheo/rag/llm-providers`. Marker-based citation extraction (`[shortId]` 7-8 char cuid2 suffix via regex `/\[([a-z0-9_]{7,8})\]/gi`). Dogfood gate `e2e_assertions_passing = 3` (target `== 3`). **`/review` R1.5 retornou NEEDS_FIXES** (1 CRITICAL F-arch-1 + 4 MAJOR); todos absorvidos em **R1.5.x** slice cirúrgico (9 commits, 11 tasks per ADR D6 atomicidade): F-arch-1 (schema honesty — Embedder interface bump + ingest threads identity), F-arch-2 (`IngestInput.collection_id` REQUIRED), F-arch-11 (`as never` casts dropped), F-dom-1 (ingest catch unwraps Loader/Chunker/Embedder errors), F-tests-1+2 (ADR-DEFER + R1.5 plan v1.1 → v1.2 amendment + re-attest). Dogfood gate `r1_5_review_caveats_absorbed = 5` (target `== 5`). 22 commits em `develop` aguardando `/review` R1.5.x + PR develop→main + tag `v0.0.0-rc.8`.

Próximas fases descritas em `## Roadmap macro` abaixo.

## Decisões travadas

Decisões já tomadas. Alterar qualquer linha exige update neste arquivo + entrada no `CHANGELOG.md`. Itens marcados `strategic` exigem revisão explícita com o dono do projeto.

### Identidade e licenciamento

| Item | Valor | Strategic? |
| --- | --- | --- |
| Pacote npm | `@usetheo/rag` | strategic |
| Nome de marketing | TheoRag | strategic |
| Diretório do repositório | `theo-rag-engine` | strategic |
| Licença | MIT (espelha exceção do `@usetheo/memory` ao Apache-2.0 do monorepo) | strategic |
| Posicionamento | Open-source RAG Infrastructure as a Service (ver PRD §5.1) | strategic |
| Shape deste repo | Lib pura — sem API HTTP, sem workers, sem dashboard, sem SDK de outras linguagens (esses ficam em outros repos) | strategic |
| Relação com `@usetheo/memory` | Totalmente independente — sem deps cruzadas, sem código compartilhado. Apenas espelha toolchain | strategic |

### Stack técnica

| Item | Valor | Strategic? |
| --- | --- | --- |
| Linguagem | TypeScript 5.4+, ESM, Node >=20 | strategic |
| Vectorstore | `pg` + `pgvector` via Drizzle ORM (sem `@supabase/supabase-js`) | strategic |
| Validation | Zod 3.25 | local |
| Variável de ambiente do Postgres | `THEORAG_PG_URI` | local |
| Toolchain | espelha o `@usetheo/memory` (Vitest 4, ESLint 9, typescript-eslint 8, Drizzle 0.45, `pg` 8) | local |
| Test layout | três configs Vitest: `contract` (default) / `integration` / `e2e` | local |
| Container de dev | `ankane/pgvector:v0.5.1` via `docker-compose.yaml` | local |
| Subpath exports atuais | `@usetheo/rag` (default) + 9 `@usetheo/rag/contract/*` (tipos R0.1) + `@usetheo/rag/loaders` (R1.1) + `@usetheo/rag/chunkers` (R1.2) + `@usetheo/rag/embedders` (R1.3; R1.5.x field-level extension `Embedder.provider` + `Embedder.model`) + `@usetheo/rag/retrievers` (R1.4) + `@usetheo/rag/llm-providers` (R1.5) + `@usetheo/rag/pipeline` (R1.5; R1.5.x field-level breaking change `IngestInput.collection_id` REQUIRED) | local |

### Componentes do pipeline

| Item | Valor | Strategic? |
| --- | --- | --- |
| PDF parser | `unpdf ~1.6.2` (strict pin; R1.1 Done — sem interface plugável no MVP, adiciona quando aparecer 2º caso) | local |
| Markdown parser | `remark ^15.0.1` + `remark-parse ^11.0.0` + `unified ^11.0.0` (R1.1 Done; mdast AST section-walk preserva `headingPath` como metadata) | local |
| HTML parser | `rehype ^13.0.2` + `rehype-parse ^9.0.0` (R1.1 Done; hast AST + strip de `<script>`/`<style>`/`<noscript>`/`<template>`). **Refuta cheerio** que era hipótese MVP — collective unifiedjs ganhou por arch consistency com remark (blueprint Q8) | local |
| TXT parser | stdlib `Buffer.toString('utf-8')` (R1.1 Done) | local |
| Loader output shape | `AsyncIterable<LoadedChunk>` com `{sourceUri, chunkIndex, pageNumber?, headingPath?}` por chunk (R1.1 ADR D2) | local |
| Loader error contract | `LoaderError` com `cause` + `context` preservados (fail-fast — R1.1 ADR D1) | local |
| Chunking | implementação própria (heading-aware/recursive). Sem dep `@langchain/textsplitters` no MVP. R1.2 Done: `Chunker<TIn>` + 2 factories (recursive + heading-aware) | local |
| Tokenizer | `tiktoken ^1.0.22` (WASM via @dqbd port; bundled inline; zero npm deps). R1.2 Done: `Tokenizer` DIP interface + `createTiktokenTokenizer` factory (cl100k_base default; model override resolves via `encoding_for_model`) | local |
| Embedders | Interface `Embedder` (DIP). R1.3 Done: `createStubEmbedder` (CI/testes; SHA-256 + L2 norm; arbitrary dim) + `createOpenAIEmbedder` (`openai ^6.41.0` in `optionalDependencies`; Matryoshka discrete dims `MODEL_TO_DIMENSIONS`; retry-with-jitter; precise tiktoken truncation). **R1.5.x extension (2026-06-04)**: interface gains 2 required readonly fields `provider: 'stub' \| 'openai'` + `model: string` — pipeline lê deps.embedder.provider/.model para persistir identity em `embeddings.provider` + `embeddings.model` (F-arch-1 fix). Quando `createLocalEmbedder` shippar (R1.3.x; Blueprint EC-7 — schema dim mismatch), o literal union estende para `'stub' \| 'openai' \| 'local'`. `createLocalEmbedder` quando shippar, adota `@huggingface/transformers ^4.2.0`, refuta legacy `@xenova/transformers@2.17.2`. | local |
| ID factory | `@paralleldrive/cuid2` + `IdSchema(prefix)` produzindo 24-char cuid2 + 2-4 char lowercase-alpha prefix (R0.1 D2 + D10 pin); prefixos `col_`, `doc_`, `chk_`, etc. per PRD | local |
| LLM providers (R1.5 answer API) | **R1.5 Done.** Interface `LlmProvider` (DIP) — pattern espelha R1.3 Embedders. R1.5 MVP shipped: 2 factories — `createStubLlmProvider` (CI/testes; echo + synthetic `[shortId]` markers) + `createOpenAILlmProvider` (production; chat completions via `openai ^6.41.0` em optionalDependencies). Subpath público `@usetheo/rag/llm-providers`. `createAnthropicLlmProvider` continua DEFERRED quando 2º consumer concreto aparecer (Rule 11 YAGNI). Refuta Vercel AI SDK como provider único — adoptamos interface própria por consistência arquitetural + para encapsular citations shape RAG-specific. | strategic |

### Adaptação do PRD para o contexto local

O PRD §12.2 prescreve FastAPI/Python/Celery. **Para este repositório**, vale a stack travada acima — TypeScript/Node/lib pura. O PRD continua autoritativo para a visão de produto; a materialização local vive aqui. Não é conflito: o PRD documenta requisitos agnósticos de stack; este arquivo trava a stack para a fatia `@usetheo/rag`.

## Roadmap macro

Cada item declara: **Domínio** (qual layer da arquitetura DIP toca), **Descrição** (1 frase), **Status** (Done / In progress / Planned / Decision pending / Other repo), **Entregável testável** (artefato concreto verificável), e **Dogfood gate** — uma métrica Goal SMART compatível com `/dogfood-validate` (formato: `metric_name {op} target_value` + comando para gerar evidência). O gate é o que prova que o item está realmente entregue, não apenas escrito.

> Dogfooding = "eat your own dog food". Cada item da lib deve ser exercitado por um teste/cenário que invoca a própria API que entrega. O `/dogfood-validate` skill (em `.claude/skills/dogfood-validate/`) automatiza: lê `validation_command`, compara métrica medida vs `target_value`, persiste evidência em `.claude/knowledge-base/dogfood/evidence/`.

### Fase 0 — Foundation

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R0.1 | Contract layer (Zod) | `core/contract` | **Done** | 8 módulos em `src/core/{_shared,collection,document,chunk,retrieval,webhook,element,answer}/` + 9 subpath exports em `package.json`. **Gate:** `contract_tests_passing >= 134` via `npm test` |
| R0.2 | DB schema (Drizzle + pgvector + HNSW) | `vectorstore` | **Done** | `src/vectorstore/schema.ts` com 6 tables + HNSW cosine + CHECK source_type/source_uri + 4 unique partial indexes. **Gate:** `tables_count == 6 AND hnsw_index_present == true` via `psql -c "\dt"` + `pg_indexes` |
| R0.3 | Integration test harness | `tests/integration` | **Done** | `tests/integration/_helpers/{db,env,factories,stub-embedder}.ts` + 8 suites. **Gate:** `integration_tests_passing >= 32` via `npm run test:integration` (atual: 53) |

### Fase 1 — Pipeline core (lib)

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R1.1 | Loaders (PDF + MD + TXT + HTML) | `loaders` | **Done (2026-06-02)** | `Loader<TIn>` interface + 4 impls (`createUnpdfLoader` para PDF, `createRemarkMdLoader` para MD via remark/unified, `createTxtLoader` raw stdlib, `createRehypeHtmlLoader` para HTML via rehype/unified) em `src/loaders/`. Subpath export `@usetheo/rag/loaders`. **Gate atingido:** `loaded_chunks_count = 4` (target `>= 4`) via `bash scripts/dogfood-loaded-chunks.sh`. PR #1 mergeado; tag `v0.0.0-rc.1`; plano arquivado em `completed/`. |
| R1.2 | Chunkers (recursive + heading-aware) | `chunkers` | **Done (2026-06-03)** | `Chunker<TIn>` + `Tokenizer` interfaces + 3 factories (`createTiktokenTokenizer`, `createRecursiveCharacterChunker` separator hierarchy `['\n\n','\n',' ','']` + sliding-window overlap, `createHeadingAwareChunker` consome `LoadedChunk.meta.headingPath` direct). Subpath `@usetheo/rag/chunkers`. **Gate atingido:** `chunks_within_token_budget = 1.0` (target `>= 0.99`) via `bash scripts/dogfood-chunks-within-token-budget.sh`. PR #2 mergeado; tag `v0.0.0-rc.2`; plano arquivado. |
| R1.3 | Embedders (stub + openai; local DEFERRED) | `embedders` | **Done (2026-06-03)** | `Embedder` interface (DIP) + 2 factories em `src/embedders/` (`createStubEmbedder` SHA-256-seeded + L2-norm; `createOpenAIEmbedder` com Matryoshka discrete dims + retry-with-jitter + precise tiktoken truncation). Subpath `@usetheo/rag/embedders`. `openai ^4.77.0` → `^6.41.0`. **Gate atingido:** `embeddings_determinism_and_separation = 1` (target `== 1`) via `bash scripts/dogfood-embeddings.sh`. `createLocalEmbedder` DEFERRED a R1.3.x. Aguardando `/review` + merge para tag `v0.0.0-rc.3`. |
| R1.4 | Vector retrieval (cosine via pgvector) | `retrievers` | **Done (2026-06-02 → 2026-06-03)** | `Retriever` interface (DIP) + `createVectorRetriever({pool, embedder})` em `src/retrievers/`. Subpath `@usetheo/rag/retrievers`. HNSW cosine index + `composeFilter(filter, builder: ParamBuilder)` API + SQL emit hardening. **Gates atingidos:** `retrievers_hardening_gates_passed = 8` (R1.4.x), `review_caveats_absorbed = 10` (R1.4.x.1), `hnsw_test_robustness_passed = 5` (R1.4.x.2). Tags `v0.0.0-rc.4` → `v0.0.0-rc.7`; planos arquivados em `completed/`. |
| R1.5 | Pipeline orchestrator (ingest + query + answer) | `pipeline` + `llm-providers` | **Done (2026-06-04)** | `src/pipeline/{ingest,query,answer,index,_internal}.ts` compondo loader → chunker → embedder → vectorstore → retriever → llm-provider via `createAnswerPipeline()` factory. Plus `src/llm-providers/` com `LlmProvider` interface (DIP) + `createStubLlmProvider` (CI/testes determinístico) + `createOpenAILlmProvider` (production via `openai ^6.41.0`). Subpaths públicos `@usetheo/rag/pipeline` + `@usetheo/rag/llm-providers`. Marker-based citation extraction (cuid2 7-8 char suffix). **Gate atingido:** `e2e_assertions_passing = 3` (target `== 3`) via `bash scripts/dogfood-pipeline-e2e.sh` BEHAVIORAL deterministic 3/3 runs. `/review` retornou NEEDS_FIXES → caveats absorvidos em R1.5.x abaixo. |
| R1.5.x | Review caveats cleanup (1 CRITICAL + 4 MAJOR) | `pipeline` + `embedders` | **Done (2026-06-04)** | Slice cirúrgico absorvendo `/review r1-5` findings: F-arch-1 CRITICAL (Embedder interface bump com `provider`+`model` readonly fields + ingest threads identity into `embeddings.provider/model` INSERT — schema honesty), F-arch-2 (`IngestInput.collection_id` REQUIRED, drop default sentinel), F-arch-11 (`as never` casts dropped, honest `Loader<unknown>` widening), F-dom-1 (catch unwraps Loader/Chunker/Embedder errors per Rule 8 parity), F-tests-1+2 (ADR-DEFER 2 integration test files + R1.5 plan v1.1 → v1.2 amendment + re-attest). **Gate atingido:** `r1_5_review_caveats_absorbed = 5` (target `== 5`) via `bash scripts/dogfood-r1-5-review-caveats.sh`. 11 tasks em 9 commits per ADR D6 atomicidade. Aguardando `/review` R1.5.x + PR develop→main + tag `v0.0.0-rc.8`. |

### Fase 2 — Quality + observability

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R2.1 | Hybrid retrieval (vector + keyword RRF) | `retrievers` | Planned (schema accepts) | `HybridRetriever` + Postgres `tsvector` FTS + RRF combine em `src/retrievers/hybrid.ts`. **Gate:** rodar 20 queries com termos técnicos raros contra corpus fixo (`tests/integration/retrievers/fixtures/rare-terms.json`); `hybrid_recall_at_5 - vector_recall_at_5 > 0.05` (5 pontos de recall@5 a mais que vector-only). Threshold mais rigoroso que boolean — força o ganho ser mensurável |
| R2.2 | Reranking (Cohere/Voyage + local cross-encoder) | `rerankers` | Planned (schema accepts `rerank=true`) | `Reranker` interface + Cohere/Voyage API providers + local cross-encoder via `@xenova/transformers`. **Gate:** `rerank=true` reordena top-K; `top-1_rerank_score > top-1_original_score` em ≥ 80% das queries |
| R2.3 | Evaluation harness | `evaluation` | Planned | `src/evaluation/` com `recall@k`, `precision@k`, `faithfulness`, `MRR`, `NDCG`. **Gate:** dataset de evaluation gold → `recall_at_5 >= 0.80` + `precision_at_5 >= 0.60` |
| R2.4 | Observability (OpenTelemetry) | `observability` | Planned | `src/observability/trace.ts` com OTel spans em ingest/retrieval/answer + structured logs. **Gate:** UMA invocação de pipeline E2E (ingest + query + answer) produz `traced_spans_per_pipeline_invocation >= 7` (1 span por etapa do pipeline RAG: loader, chunker, embedder, vectorstore.write, retriever, llm_generate, answer_post) — todos exportáveis para Langfuse/Phoenix com `parent_span_id` aninhado |

### Fase 3 — Generation + events

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R3.1 | Answer API hardening (additional providers + production-grade) | `pipeline/answers` + `llm-providers` | Planned (R1.5 ships baseline 2026-06-04) | R1.5 ships baseline `answer()` + `createStubLlmProvider` + `createOpenAILlmProvider`. R3.1 adds: `createAnthropicLlmProvider` (when 2nd consumer concrete), production-grade prompt templates, streaming hooks for R3.3, observability spans (R2.4 deps). **Gate:** multi-provider parity — same prompt yields semantically equivalent answer across OpenAI + Anthropic; latency < 5s p95 |
| R3.2 | Webhook delivery (HMAC + retry) | `webhooks` | Planned (contract done) | `src/webhooks/delivery.ts` + DLQ via `webhook_deliveries` table. **Gate:** registrar endpoint + disparar `document.created` → endpoint recebe payload assinado em ≤5s; `delivered_at IS NOT NULL` |
| R3.3 | Streaming answers (SSE) | `pipeline/answers` | Planned | `Answer` schema já aceita `stream: true`; impl SSE em `src/pipeline/stream.ts`. **Gate:** `stream=true` produz fluxo real (não 1-shot disfarçado): `delta_events_count > 1 AND done_event_present == true AND first_delta_arrives_before_done == true` — todas as 3 asserções no mesmo test garantem streaming genuíno |

### Fase 4 — Platform (outros repositórios)

> Itens fora do `@usetheo/rag` (lib pura). Listados aqui para mapa global; entregue em repos separados.

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R4.1 | REST API server | `@usetheo/rag-api` (outro repo) | Decision pending (Hono) | Servidor expondo `POST /v1/collections`, `POST /v1/documents`, `POST /v1/retrievals`, `POST /v1/answers` (PRD §14). **Gate:** `curl POST /v1/collections` retorna 201 com `id: col_*` |
| R4.2 | SDK TypeScript | `@usetheo/rag-sdk` (outro repo) | Planned (depende de R4.1) | Cliente TS contra a REST API. **Gate:** exemplo `client.collections.create()` + `client.documents.createFromUrl()` + `client.retrievals.search()` funciona contra API local |
| R4.3 | SDK Python | `theorag` (outro repo) | Planned | Cliente Python paridade com TS. **Gate:** `pytest examples/` passa contra API local |
| R4.4 | Dashboard | `@usetheo/rag-dashboard` (outro repo, Next.js ou Angular) | Decision pending | UI para coleções, documentos, retrieval playground, evaluation runs (PRD §16). **Gate:** E2E Playwright: upload PDF + query no playground devolve chunks com source link |
| R4.5 | Cloud runtime (TheoCloud RAG) | `theocloud-rag` (outro repo) | **Decision pending** (pergunta em aberto #7) | Versão gerenciada multi-tenant com billing/quotas. **Gate:** signup → instância provisionada em ≤60s; `provisioned_instances_count >= 1` |

### Como o dogfood é exercitado

1. **Toda fase tem um plan** em `.claude/knowledge-base/plans/{slug}-plan.md` com seção `## Dogfood Evolution` (formato em `core/skills/dogfood-validate/SKILL.md`).
2. **Fluxo do cycle-plan:** `/to-plan` → `/edge-case-plan` → `/deps-audit` → `/plan-confidence` → `/implement` → `/dogfood-validate` → `/review`. O dogfood gate é o gate slice-level entre `/implement` e `/review`.
3. **Evidência** persistida em `.claude/knowledge-base/dogfood/evidence/{slug}.{json,txt}` por `validation_command` declarado no plan. `/dogfood-validate` lê, compara medido vs target, emite verdict PASS/FAIL/COMMAND_ERROR/NO_CONTRACT.
4. **R0.* já têm evidência implícita** — os 53 integration tests cobrem o gate. Para os próximos itens, `Dogfood Evolution` será preenchido no plan do slice.

## Perguntas em aberto

Itens que ainda NÃO foram decididos e cuja resposta vai moldar arquitetura, narrativa ou superfície pública. Não invente respostas — surface a pergunta ao dono antes de assumir.

1. **Voice and tone.** Aspiracional (estilo TheoKit) ou técnico-direto? README atual está em PT-BR, narrativo. Manter? Migrar para inglês? — sem decisão.
2. ~~**Subpaths futuros.** Pattern estabelecido em R0.1 (`./contract/*`) e R1.1 (`./loaders`).~~ **RESOLVIDA 2026-06-03** — confirmado por uso em R1.2 (`./chunkers`) e R1.3 (`./embedders`); cada domain dir vira UM subpath público; sub-módulos internos não são exportados. R1.4+ seguirá o mesmo. Pattern materializado em "Decisões travadas → Subpath exports atuais".
4. **Retrieval híbrido (PRD §RF-011).** Vetorial via pgvector já travado. Para keyword search (`POST /retrievals` com `strategy: "keyword"|"hybrid"`): FTS nativo do Postgres? `pg_trgm`? Implementação custom? Como combinar scores no híbrido (RRF? weighted sum)? — **bloqueia R2.1**.
5. **Reranker (PRD §RF-012).** Provider e modelo? Cohere/Voyage via API? Cross-encoder local via `@xenova/transformers`? Como expor — interface plugável ou hard-coded? — **bloqueia R2.2**.
<!-- #6 resolved 2026-06-04 — moved to "Perguntas resolvidas" below -->
7. **Cloud runtime.** PRD §20.2-20.4 descreve TheoCloud Developer/Pro/Enterprise. Esse runtime gerenciado existe no roadmap deste repo (espelhando `@usetheo/memory/cloud`) ou fica fora? — não confirmado pelo dono.
9. **Storage de arquivos.** PRD prescreve S3-compatible (MinIO/R2/S3). Como lib pura, isso fica fora deste repo? Ou expõe interface `BlobStore` para o consumidor injetar? — R1.1 mostrou que `Buffer` + ESM `file://` resolvem o MVP sem `BlobStore`; revisitar se 2º consumer pedir abstração.

Cada item resolvido vira uma linha em "Decisões travadas" + entrada no `CHANGELOG.md` + (quando estratégico) ADR sob `.claude/knowledge-base/adrs/` (estrutura ainda não criada).

### Perguntas resolvidas (histórico)

- **#2 Subpaths futuros** — RESOLVIDA 2026-06-03 via uso em R1.2 + R1.3. Pattern: cada domain dir → UM subpath público. Materializado em "Decisões travadas → Subpath exports atuais".
- **#3 Loaders além de PDF** — RESOLVIDA 2026-06-02 via R1.1. Adoptado libs maduras: `remark` para MD, `rehype` para HTML, raw stdlib para TXT (CSV/DOCX/JSON/URL ficam para depois — YAGNI). Sem interface plugável no MVP (ADR D1 do R1.1 — interface única `Loader<TIn>` não-ABC). Materializado em "Decisões travadas → Componentes do pipeline".
- **#8 IDs de domínio** — RESOLVIDA IMPLÍCITA em R0.1 (commit `a191a83`). Adoptado `@paralleldrive/cuid2` + `IdSchema(prefix)` runtime guard. Prefixos `col_`/`doc_`/`chk_`/etc. seguem o PRD. Materializado em "Decisões travadas → Componentes do pipeline → ID factory".
- **#6 LLM provider para answer API** — RESOLVIDA 2026-06-04 (pré R1.5 / `/auto-plan` blocker resolution). Decisões: (a) R1.5 INCLUI `generateAnswer()` end-to-end (não defere para R3.1); (b) provider default = `createOpenAILlmProvider` (reutiliza `openai ^6.41.0` já em optionalDependencies); (c) interface `LlmProvider` (DIP) obrigatória — pattern espelha R1.3 Embedders, com `createStubLlmProvider` para CI/testes determinísticos. Rejeitou: (i) Vercel AI SDK como provider único (consistência arquitetural + citations RAG-specific); (ii) OpenAI hardcoded (viola Rule 13.5 DIP). `createAnthropicLlmProvider` DEFERRED a R1.5.x quando 2º consumer concreto aparecer (Rule 11 YAGNI). Materializado em "Decisões travadas → Componentes do pipeline → LLM providers" + abre caminho para `/auto-plan R1.5 Pipeline orchestrator (ingest + query + answer)`.

## Relação com outros pilares

Verifique a integração real antes de afirmar que existe. Hoje, **nenhuma integração entre TheoRag e outros pilares está implementada.**

| Pilar | Projeto | Integração atual |
| --- | --- | --- |
| Managed memory | [`@usetheo/memory`](../theo-memory) | Stack mãe — TheoRag espelha toolchain, layout e convenções. **Totalmente independente** em runtime (decisão travada) — sem deps, sem código compartilhado. |
| Framework | TheoKit | Sem integração planejada/registrada. |
| Harness | `@usetheo/sdk` | Sem integração planejada/registrada. |
| Apex (runtime) | TheoCloud | Sem definição confirmada de runtime gerenciado para TheoRag (ver pergunta em aberto #7). |

## Princípios inquebráveis (do global)

Aplicação literal do `/home/paulo/.claude/CLAUDE.md`. Pontos em que TheoRag exige atenção redobrada:

1. **Regra de 95%.** Especialmente sobre as perguntas em aberto acima — não infera voice, loaders ou retrieval híbrido sem confirmar.
2. **Completude de task.** Não comece feature nova antes da anterior estar 100% (botões, formulários, integrações reais — não mocks).
3. **Honestidade extrema.** Documentação não pode prometer o que o código não entrega. README atual lista 7 etapas do pipeline; nenhuma está implementada hoje — manter a sinalização honesta até o código existir. PRD descreve plataforma completa; este repo entrega só a lib — não esconda essa fronteira.
4. **Git.** Trabalho direto em `develop`. Nunca em `main`. Sem `checkout` / `revert` / `reset --hard` / `push --force`.
5. **Não reinvente.** `pg`, `pgvector`, Drizzle, Zod, Vitest, `unpdf`, `tiktoken`, `@xenova/transformers` (legacy — superseded by `@huggingface/transformers` per R1.3 ADR D6), `openai` — todos validados. Para BM25/keyword, reranker, IDs, pesquisar libs maduras antes de implementar do zero (§9 do global).
6. **Testes.** Pirâmide: muitos contract, alguns integration contra pgvector real, poucos e2e. TDD: bug fix começa por teste de regressão.
7. **Error handling.** Fail-fast. Nada de `catch (e) {}`. Erros de domínio tipados (`InvalidEmbeddingDim`, `ChunkTooLarge`, etc. — quando surgirem).
8. **CHANGELOG.** Toda mudança visível ao consumidor vai pro `[Unreleased]` antes do PR mergear. Decisões travadas neste arquivo são `Changed` visíveis ao consumidor.
9. **Sem emojis** em código, README, CHANGELOG, CLAUDE.md, PRD.md (a menos que o dono peça explicitamente).

## Quando este arquivo está errado

O código (quando existir) é autoritativo sobre tudo. Em conflito de produto, [`PRD.md`](./PRD.md) vence sobre o README. Em conflito de engenharia local, **este arquivo vence** sobre o PRD — porque o PRD foi explicitamente reconciliado com este contexto. Se algo divergir, atualize no mesmo PR com a razão de uma linha no commit.

**Itens travados** (tabelas "Decisões travadas" com `Strategic?` = `strategic`) exigem revisão explícita com o dono antes de alterar. Surface o conflito; não edite silenciosamente.
