# CLAUDE.md — TheoRag

Contrato local entre o Claude e o projeto **TheoRag** — infraestrutura de RAG open-source do ecossistema [Theo](https://usetheo.dev). Leia este arquivo + o global (`/home/paulo/.claude/CLAUDE.md`) antes de editar. As regras locais adicionam contexto; nunca relaxam o global.

## O que é

TheoRag entrega um pipeline programático de RAG (loader → chunker → embedder → vectorstore → retriever → LLM → answer com citations) em TypeScript, ancorado em Postgres + pgvector. Monorepo pnpm:

- **`@usetheo/rag`** (lib pura, `packages/rag/`) — pipeline completo end-to-end.
- **`@usetheo/rag-api`** (REST server, `packages/api/`) — em construção (R4.1).

Outras peças (workers assíncronos, dashboard, SDK Python, cloud runtime gerenciado) vivem em outros repositórios ou estão em definição.

### Hierarquia de autoridade

1. **Código** — realidade.
2. **[`README.md`](./README.md)** — narrativa pública.
3. **Este arquivo** — engenharia local. Itens `strategic` exigem aprovação do dono antes de alterar; o resto entra via PR + entrada no `CHANGELOG.md`.

**Status (2026-06-10):** `@usetheo/rag` Fase 0 + Fase 1 + R2.1/R2.2 + R3.2/R3.3 Done (tag `v0.0.0-rc.23`). `@usetheo/rag-api` — **7 domain slices + 4 cross-cutting + M1 content DONE** (auth, openapi, rate-limiting, file-upload, content/summary/file-replace); 28 endpoints; tag corrente `v0.0.0-rc.23`. 681 testes. **Ragie parity roadmap:** M1 Done; M2-M8 planned (27 endpoints remaining). **Próximo na lib:** R2.3 Eval harness, R2.4 Observability, R3.1 Anthropic provider.

> **IMPORTANTE — Roadmap da REST API tem arquivo próprio.** Para qualquer trabalho em `packages/api/` (endpoints, slicing por domínio, gates, perguntas em aberto específicas da API), **a fonte de verdade é [`packages/api/ROADMAP.md`](./packages/api/ROADMAP.md)**, não este arquivo. Aqui só existe a linha-resumo na tabela Fase 4 abaixo. Mapeia 7 domínios (collections, documents, chunks, retrievals, answers, elements, webhooks) → endpoints REST → schemas Zod reutilizados, + 6 fatias cross-cutting (auth, openapi-public, observability, rate-limiting, deploy, ci-workspaces), + 7 perguntas em aberto A1-A7 distintas das #1/#4/#5/#7/#9 da lib.

## Decisões travadas

### Stack e identidade

| Item | Valor | Strategic? |
|---|---|---|
| Pacotes npm | `@usetheo/rag` + `@usetheo/rag-api` | strategic |
| Marketing / repositório | TheoRag / `theo-rag-engine` | strategic |
| Licença | MIT (espelha exceção do `@usetheo/memory` ao Apache-2.0 do monorepo Theo) | strategic |
| Posicionamento | Open-source RAG Infrastructure as a Service | strategic |
| Linguagem | TypeScript 5.4+, ESM, Node >=20 | strategic |
| Workspace manager | pnpm 10+ workspaces (`packages/*`); sem Turborepo até ≥4 pacotes (YAGNI) | strategic |
| Vectorstore | `pg` + `pgvector` via Drizzle ORM (sem `@supabase/supabase-js`) | strategic |
| REST framework | Hono + `@hono/zod-openapi` (mesmo stack do `@usetheo/memory`) | strategic |
| Relação com `@usetheo/memory` | Espelha toolchain; runtime totalmente independente (sem deps cruzadas) | strategic |
| Validation / IDs | Zod 3.25; `@paralleldrive/cuid2` + `IdSchema(prefix)` (`col_`/`doc_`/`chk_`/etc., convenção Theo) | local |
| Test layout | Vitest 4 com 3 configs (`contract` default / `integration` / `e2e`) | local |
| Container de dev | `ankane/pgvector:v0.5.1` via `docker-compose.yaml` | local |
| Postgres URI | env `THEORAG_PG_URI` | local |

### Componentes do pipeline + subpath exports

Detalhes de implementação vivem em `packages/rag/src/` + planos em `.claude/knowledge-base/plans/completed/`. Pattern: cada domain dir → UM subpath público; sub-módulos internos privados.

| Subpath | Lib/decisão | Versão R |
|---|---|---|
| `./contract/*` | 8 módulos Zod (collection/document/chunk/retrieval/element/answer/webhook/_shared) | R0.1 |
| `./loaders` | `Loader<TIn>` + 4 impls: `unpdf` (PDF), `remark`+`unified` (MD), `rehype`+`unified` (HTML; refuta cheerio por consistência), stdlib (TXT). Output `AsyncIterable<LoadedChunk>`; erros `LoaderError` com `cause` preservado. | R1.1 |
| `./chunkers` | `Chunker<TIn>` + `Tokenizer` DIP; recursive + heading-aware. Tokenizer `tiktoken` WASM (cl100k_base + model override). Refuta `@langchain/textsplitters`. | R1.2 |
| `./embedders` | `Embedder` DIP (com `provider`+`model` readonly per R1.5.x). Impls: `createStubEmbedder` (CI) + `createOpenAIEmbedder` (`openai ^6.41.0` em `optionalDependencies`). `createLocalEmbedder` DEFERRED (R1.3.x — Blueprint EC-7: dim mismatch; quando shippar, adota `@huggingface/transformers` em vez de legacy `@xenova/transformers`). | R1.3 + R1.5.x |
| `./retrievers` | `Retriever` DIP + `createVectorRetriever({pool, embedder})`. pgvector cosine + HNSW + `composeFilter(filter, builder)` API + `ensureHnswIndex(pool)` helper. | R1.4 |
| `./rerankers` | `Reranker` DIP (espelha Embedder/LlmProvider). Impls: `createStubReranker` (CI) + `createLocalReranker` (`@huggingface/transformers` cross-encoder `ms-marco-MiniLM-L-6-v2`). Cohere/Voyage DEFERRED (YAGNI). | R2.2 |
| `./llm-providers` | `LlmProvider` DIP (espelha Embedder). Impls: `createStubLlmProvider` (CI) + `createOpenAILlmProvider`. `generateStream?()` opcional (R3.3). `createAnthropicLlmProvider` DEFERRED até 2º consumer concreto (Rule 11 YAGNI). | R1.5 + R3.3 |
| `./pipeline` | `Pipeline` + `createAnswerPipeline(deps)` (`ingest`/`query`/`answer`/`answerStream`). Marker-based citation extraction. `QueryOptions.rerank` + `rerank_top_n` (R2.2). `answerStream()` yields `AnswerDelta` SSE events (R3.3). | R1.5 + R2.2 + R3.3 |

## Roadmap

Status + tag + dogfood gate compacto. Plano completo + comando do gate vivem em `.claude/knowledge-base/plans/[completed/]{slug}-plan.md`.

### Fase 0 — Foundation (Done · `rc.1`)

| ID | Componente | Gate |
|---|---|---|
| R0.1 | Contract layer (Zod) | `contract_tests_passing >= 134` |
| R0.2 | DB schema (6 tables + HNSW cosine + CHECK + 4 unique partials) | `tables_count == 6 AND hnsw_index_present` |
| R0.3 | Integration test harness | `integration_tests_passing >= 32` (atual: 53) |

### Fase 1 — Pipeline core (Done)

| ID | Componente | Tag | Gate |
|---|---|---|---|
| R1.1 | Loaders (PDF + MD + HTML + TXT) | `rc.1` | `loaded_chunks_count >= 4` |
| R1.2 | Chunkers (recursive + heading-aware) + tiktoken | `rc.2` | `chunks_within_token_budget >= 0.99` |
| R1.3 | Embedders (stub + openai; local DEFERRED a R1.3.x) | `rc.3` | `embeddings_determinism_and_separation == 1` |
| R1.4 | Vector retriever (pgvector cosine + HNSW) + 3 hardening slices | `rc.4`→`rc.7` | `retrievers_hardening_gates=8` + `review_caveats=10` + `hnsw_test_robustness=5` |
| R1.5 | Pipeline orchestrator (ingest+query+answer) + LlmProvider DIP | `rc.8` | `e2e_assertions_passing == 3` |
| R1.5.x | Review caveats cleanup (1 CRITICAL + 4 MAJOR) | `rc.8` | `r1_5_review_caveats_absorbed == 5` |

### Fase 2 — Quality + observability

| ID | Componente | Tag | Gate |
|---|---|---|---|
| R2.1 | Hybrid retrieval (vector + keyword RRF) | `rc.21` | `createKeywordRetriever` (FTS) + `createHybridRetriever` (RRF k=60). Resolves #4. |
| R2.2 | Reranking (local cross-encoder) | `rc.21` | `Reranker` DIP + `createLocalReranker` (`@huggingface/transformers` `ms-marco-MiniLM-L-6-v2`). Resolves #5. |
| R2.3 | Evaluation harness (recall@k, MRR, NDCG, faithfulness) | — | `recall_at_5 >= 0.80` + `precision_at_5 >= 0.60` | Planned |
| R2.4 | Observability (OpenTelemetry) | — | `traced_spans_per_pipeline_invocation >= 7` | Planned (depende R2.3) |

### Fase 3 — Generation + events

| ID | Componente | Tag | Gate |
|---|---|---|---|
| R3.1 | Answer API hardening (Anthropic provider + prompt templates production-grade) | — | multi-provider parity (OpenAI vs Anthropic) + p95 < 5s | Planned |
| R3.2 | Webhook delivery (HMAC + retry + DLQ via `webhook_deliveries`) | `rc.15` | Done — absorbed into R4.1.6 (HMAC signing + pg-boss retry + DLQ + `webhook_deliveries` table). |
| R3.3 | Streaming answers (SSE) | `rc.22` | Done — `LlmProvider.generateStream()` + `pipeline.answerStream()` (delta → citations → done). OpenAI + stub impls. |

### Fase 4 — Platform

> R4.1 (REST API) tem roadmap próprio em [`packages/api/ROADMAP.md`](./packages/api/ROADMAP.md). Toda decisão de slicing (R4.1.1 collections → R4.1.7 chunks/elements), endpoints, perguntas A1-A7 e gates por domínio vivem lá — **não as duplique aqui**.

| ID | Componente | Local | Status |
|---|---|---|---|
| R4.1 | REST API (`@usetheo/rag-api`) | `packages/api/` (este monorepo) | **Em progresso (2026-06-07)** — ver [`packages/api/ROADMAP.md`](./packages/api/ROADMAP.md) para slicing por domínio. R4.1.1 + R4.1.2 + R4.1.3 + `r4-api-worker-pipeline-wiring` DONE; próximo: R4.1.4 Retrievals |
| R4.2 | SDK TypeScript | `@usetheo/rag-sdk` (outro repo) | Planned (depende de R4.1) |
| R4.3 | SDK Python | `theorag` (outro repo) | Planned |
| R4.4 | Dashboard | `@usetheo/rag-dashboard` (outro repo) | Decision pending |
| R4.5 | Cloud runtime (TheoCloud RAG) | `theocloud-rag` (outro repo) | Decision pending — pergunta #7 |

### Como o dogfood é exercitado

Toda fatia tem plano em `.claude/knowledge-base/plans/{slug}-plan.md` com seção `## Dogfood Evolution`. Fluxo: `/auto-plan` → `/implement` → `/dogfood-validate` (gate slice-level entre `/implement` e `/review`) → `/review`. Evidência em `.claude/knowledge-base/dogfood/evidence/`. Detalhes em [`.claude/rules/cycle-plan.md`](./.claude/rules/cycle-plan.md) e [`.claude/skills/dogfood-validate/SKILL.md`](./.claude/skills/dogfood-validate/SKILL.md).

## Perguntas em aberto

Não invente respostas. Surface ao dono antes de assumir.

| # | Tema | Impacto | Estado |
|---|---|---|---|
| 1 | Voice/tone do README (PT-BR narrativo vs EN técnico-direto) | Positioning | sem decisão |
| 7 | Cloud runtime gerenciado (espelhar `@usetheo/memory/cloud` ou ficar fora?) | R4.5 | sem decisão |
| 9 | `BlobStore` para storage S3-compatible (MinIO/R2/S3) — interface injetável ou fora do escopo? | R1.x | revisitar se 2º consumer pedir (Buffer + `file://` resolvem MVP) |

**Resolvidas (histórico):**
- **#2 Subpaths** (2026-06-03 via R1.2+R1.3) — cada domain dir → UM subpath público; sub-módulos internos privados.
- **#3 Loaders além de PDF** (2026-06-02 via R1.1) — adotado `remark`/`rehype`/stdlib; CSV/DOCX/JSON/URL DEFERRED (YAGNI); sem interface plugável no MVP.
- **#4 Keyword backend** (2026-06-10 via R2.1, `rc.21`) — FTS nativo (`tsvector` + `ts_rank` + GIN index) + RRF (k=60) para hybrid. Rejeita `pg_trgm`, Elasticsearch, BM25 custom.
- **#5 Reranker** (2026-06-10 via R2.2, `rc.21`) — `Reranker` DIP interface + `createLocalReranker` (`@huggingface/transformers` cross-encoder `ms-marco-MiniLM-L-6-v2`). Rejeita Cohere/Voyage (YAGNI), LLM-based (overkill).
- **#6 LLM provider para answer API** (2026-06-04 pré R1.5) — R1.5 INCLUI `answer()` end-to-end; provider default `createOpenAILlmProvider`; interface `LlmProvider` DIP obrigatória; `createAnthropicLlmProvider` DEFERRED.
- **#8 IDs de domínio** (R0.1 implícita, commit `a191a83`) — `@paralleldrive/cuid2` + `IdSchema(prefix)`.

## Relação com outros pilares do ecossistema Theo

Hoje **nenhuma integração entre TheoRag e outros pilares está implementada**. Verifique antes de afirmar que existe.

| Pilar | Projeto | Estado |
|---|---|---|
| Managed memory | [`@usetheo/memory`](../theo-memory) | Stack mãe — espelha toolchain. Runtime totalmente independente. |
| Framework | TheoKit | Sem integração planejada. |
| Harness | `@usetheo/sdk` | Sem integração planejada. |
| Apex runtime | TheoCloud | Sem definição confirmada (pergunta #7). |

## Pontos de atenção locais (sobre os Inquebráveis globais)

Os 13 princípios do global aplicam-se literalmente. Surface redobrada aqui:

1. **Fronteira lib vs plataforma.** README, este arquivo e tabelas de roadmap devem sinalizar honestamente o que está em `@usetheo/rag` (Done) vs `@usetheo/rag-api`/dashboard/cloud (em construção ou planejado).
2. **Git em `develop`.** `main` recebe apenas merges de release. Sem `checkout`/`revert`/`reset --hard`/`push --force`.
3. **Não reinvente.** Libs validadas: `pg`, `pgvector`, Drizzle, Zod, Vitest, `unpdf`, `tiktoken`, `openai`, Hono, `@huggingface/transformers` (substitui legacy `@xenova/transformers`). Para BM25/keyword/reranker, pesquisar libs maduras antes (§9 global).
4. **Erros de domínio tipados** com `cause` preservado: `LoaderError`, `ChunkerError`, `EmbedderError`, `RetrieverError`, `LlmProviderError`, `PipelineError`. Fail-fast; sem `catch (e) {}`.
5. **CHANGELOG.** Toda decisão travada nova → entrada `Changed` em `[Unreleased]` antes do merge.

## Pipeline de ciclos (plan ecosystem)

Instalado em `.claude/` via `bash scripts/install.sh` do template [`plan`](file:///home/paulo/Projetos/plan). Substitui o framework `cadence` anterior — backup completo preservado em `.claude.cadence.bak/` (consultar quando precisar das skills-of-knowledge `review-r1-*-knowledge` por slice ou do `dogfood-validate` slice-level).

**Comandos disponíveis:**

- **Plan**: `/grill-me`, `/to-plan`, `/edge-case-plan`, `/deps-audit`, `/plan-confidence`, `/plan-improve`
- **Discover**: `/discover-plan`, `/discover-edge-cases`, `/discover-plan-confidence`, `/discover-execute`, `/discover-confidence`, `/discover-improve`
- **Implement**: `/implement` (halt-loop RED → GREEN → REFACTOR → WIRING → COMMIT)
- **Quality**: `/code-quality`
- **Review**: `/review` (5–7 specialist agents)
- **Release**: `/release` (develop→main PR + semver tag)
- **Honesty gate**: `/dogfood` (anchor-level — `dogfood-validate` slice-level do cadence não tem equivalente direto no plan; ver § "Como o dogfood é exercitado" acima)
- **Orchestrator**: `/auto-plan {topic-slug}`

**Hooks ativos** (`.claude/settings.json`): SessionStart, UserPromptSubmit, PreToolUse(Bash + Edit|Write), PostToolUse(linter + public-copy-lint), Stop (TDD + CHANGELOG gate), PreCompact (plan snapshot).

**Contratos**: `.claude/rules/cycle-*.md` (chain, hard gates, anti-patterns, rollback) + `.claude/rules/*-golden-rule.md` (rubricas travadas).

**Comandos do cadence que deixam de existir no plan**: `cycles-init`, `cycles-doctor`, `dogfood-validate`, `plan-auto-improve`, `discover-auto-improve`, `implement-feedback`, `deps-audit-absorb`. Para `*-auto-improve` use `/plan-improve` ou `/discover-improve`.

**Caminhos que mudaram com a migração** (verificar antes de citar):
- `.claude/knowledge-base/plans/completed/` (cadence) → `.claude/knowledge-base/plans/` (plan, sem subdir)
- `.claude/skills/dogfood-validate/SKILL.md` (cadence) → `.claude/skills/dogfood/SKILL.md` (plan)

## Quando este arquivo está errado

O código é autoritativo sobre tudo. Em conflito de engenharia local entre este arquivo e o README, **este arquivo vence**. Se algo divergir do código real, atualize no mesmo PR com a razão de uma linha no commit. Itens `strategic` exigem aprovação do dono antes de alterar — surface o conflito, não edite silenciosamente.
