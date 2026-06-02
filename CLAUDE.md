# CLAUDE.md — TheoRag

Contrato entre o Claude e o projeto **TheoRag / `@usetheo/rag`** — a infraestrutura de RAG (Retrieval-Augmented Generation) open-source do ecossistema [usetheo](https://usetheo.dev). Leia este arquivo **e** o `CLAUDE.md` global (`/home/paulo/.claude/CLAUDE.md`) antes de editar qualquer coisa neste repositório.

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

**Status atual (2026-06-02):** Fase 0 (Foundation) entregue — contract layer (`src/core/{8 modules}`), DB schema com HNSW (`src/vectorstore/`), 53 integration tests verdes contra `ankane/pgvector:v0.5.1`. Próximas fases descritas em `## Roadmap macro` abaixo.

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
| Subpath exports iniciais | `@usetheo/rag` (default) + `@usetheo/rag/contract` (tipos) | local |

### Componentes do pipeline

| Item | Valor | Strategic? |
| --- | --- | --- |
| PDF parser | `unpdf` (default, sem interface plugável no MVP — adiciona quando aparecer 2º caso) | local |
| Chunking | implementação própria (heading-aware/recursive). Sem dep `@langchain/textsplitters` no MVP | local |
| Tokenizer | `tiktoken` (native binding) | local |
| Embedders | Três providers via interface `Embedder` (DIP): `stub` (CI/testes), `openai` (já em `optionalDependencies`), `local` (`@xenova/transformers`) | local |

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
| R1.1 | Loaders (PDF + MD + TXT + HTML) | `loaders` | Planned | `Loader` interface + 4 impls (`unpdf` para PDF, `remark` para MD, raw para TXT, `cheerio` para HTML) em `src/loaders/`. **Gate:** `loaded_chunks_count >= 1` por loader contra fixture em `tests/integration/loaders/fixtures/` |
| R1.2 | Chunkers (recursive + heading-aware) | `chunkers` | Planned | `Chunker` interface + 2 impls próprios em `src/chunkers/`. **Gate:** chunk de doc 5kB → 5-15 chunks, cada ≤ `max_tokens` declarado; `chunks_within_token_budget == 100%` |
| R1.3 | Embedders (stub + openai + local) | `embedders` | Partial (stub-only) | `Embedder` interface (DIP) + 3 providers em `src/embedders/`. **Gate:** `cosine(embed(x), embed(x)) == 1.0` + `pairwise_max_cosine_between_distinct_inputs < 0.95` (determinismo + separação) |
| R1.4 | Vector retrieval (cosine via pgvector) | `retrievers` | Partial (raw SQL nos testes) | `Retriever` interface + `VectorRetriever` em `src/retrievers/vector.ts` consumindo `RetrieveParams`. **Gate:** dado um fact conhecido em chunk X, `retrieve(query)` retorna X no top-1 com `score >= 0.7` |
| R1.5 | Pipeline orchestrator (ingest + query) | `pipeline` | Planned | `src/pipeline/{ingest,query}.ts` compondo loader → chunker → embedder → vectorstore. **Gate:** E2E `ingest(file) → query(question) → top-1 chunk contém answer`; `e2e_pass == true` |

### Fase 2 — Quality + observability

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R2.1 | Hybrid retrieval (vector + keyword RRF) | `retrievers` | Planned (schema accepts) | `HybridRetriever` + Postgres `tsvector` FTS + RRF combine em `src/retrievers/hybrid.ts`. **Gate:** query com termo técnico raro → keyword-side outranks pure-semantic; `hybrid_outperforms_vector_only_on_rare_term == true` (recall@5) |
| R2.2 | Reranking (Cohere/Voyage + local cross-encoder) | `rerankers` | Planned (schema accepts `rerank=true`) | `Reranker` interface + Cohere/Voyage API providers + local cross-encoder via `@xenova/transformers`. **Gate:** `rerank=true` reordena top-K; `top-1_rerank_score > top-1_original_score` em ≥ 80% das queries |
| R2.3 | Evaluation harness | `evaluation` | Planned | `src/evaluation/` com `recall@k`, `precision@k`, `faithfulness`, `MRR`, `NDCG`. **Gate:** dataset de evaluation gold → `recall_at_5 >= 0.80` + `precision_at_5 >= 0.60` |
| R2.4 | Observability (OpenTelemetry) | `observability` | Planned | `src/observability/trace.ts` com OTel spans em ingest/retrieval/answer + structured logs. **Gate:** invocação produz span exportável para Langfuse/Phoenix; `traced_invocations_count >= 1` |

### Fase 3 — Generation + events

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R3.1 | Answer API (LLM + citations) | `pipeline/answers` | Planned (contract done) | `src/pipeline/answer.ts` compondo retrieval + LLM provider + citation injection. **Gate:** dado fact conhecido em chunk X, `answer(query)` retorna `answer` + `citations[]` onde `citations[0].chunk_id == X.id` |
| R3.2 | Webhook delivery (HMAC + retry) | `webhooks` | Planned (contract done) | `src/webhooks/delivery.ts` + DLQ via `webhook_deliveries` table. **Gate:** registrar endpoint + disparar `document.created` → endpoint recebe payload assinado em ≤5s; `delivered_at IS NOT NULL` |
| R3.3 | Streaming answers (SSE) | `pipeline/answers` | Planned | `Answer` schema já aceita `stream: true`; impl SSE em `src/pipeline/stream.ts`. **Gate:** `stream=true` produz fluxo de eventos `delta` antes do `done`; `delta_events_count >= 1` antes de `done_event` |

### Fase 4 — Platform (outros repositórios)

> Itens fora do `@usetheo/rag` (lib pura). Listados aqui para mapa global; entregue em repos separados.

| ID | Item | Domínio | Status | Entregável + Dogfood gate |
| --- | --- | --- | --- | --- |
| R4.1 | REST API server | `@usetheo/rag-api` (outro repo) | Decision pending (Fastify vs Hono vs NestJS) | Servidor expondo `POST /v1/collections`, `POST /v1/documents`, `POST /v1/retrievals`, `POST /v1/answers` (PRD §14). **Gate:** `curl POST /v1/collections` retorna 201 com `id: col_*` |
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
2. **Subpaths futuros.** Estrutura prevista de `src/`: `core/`, `loaders/`, `chunkers/`, `embedders/`, `vectorstore/`, `retrievers/`, `pipeline/`. Cada uma vira subpath export? Quais são públicas vs internas? — definir quando primeira fatia de domínio for implementada.
3. **Loaders além de PDF.** PRD §9.1 lista PDF, TXT, MD, HTML, DOCX, CSV, JSON, URL. PDF já travado (`unpdf`). Para os demais: usar libs maduras (cheerio/remark/etc) ou interface plugável? Quais entram no MVP da lib vs ficam para depois (YAGNI)?
4. **Retrieval híbrido (PRD §RF-011).** Vetorial via pgvector já travado. Para keyword search (`POST /retrievals` com `strategy: "keyword"|"hybrid"`): FTS nativo do Postgres? `pg_trgm`? Implementação custom? Como combinar scores no híbrido (RRF? weighted sum)?
5. **Reranker (PRD §RF-012).** Provider e modelo? Cohere/Voyage via API? Cross-encoder local via `@xenova/transformers`? Como expor — interface plugável ou hard-coded?
6. **LLM provider para answer API (PRD §RF-013).** A lib expõe `generateAnswer()`? Qual provider default? Interface plugável obrigatória desde o início (caso de uso plural justifica DIP)?
7. **Cloud runtime.** PRD §20.2-20.4 descreve TheoCloud Developer/Pro/Enterprise. Esse runtime gerenciado existe no roadmap deste repo (espelhando `@usetheo/memory/cloud`) ou fica fora? — não confirmado pelo dono.
8. **IDs de domínio.** PRD usa prefixos `col_`, `doc_`, `chk_`, `job_`, `trace_`. UUID com prefix? Cuid2 com prefix? Sequencial? — definir antes do schema Drizzle.
9. **Storage de arquivos.** PRD prescreve S3-compatible (MinIO/R2/S3). Como lib pura, isso fica fora deste repo? Ou expõe interface `BlobStore` para o consumidor injetar?

Cada item resolvido vira uma linha em "Decisões travadas" + entrada no `CHANGELOG.md` + (quando estratégico) ADR sob `.claude/knowledge-base/adrs/` (estrutura ainda não criada).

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
5. **Não reinvente.** `pg`, `pgvector`, Drizzle, Zod, Vitest, `unpdf`, `tiktoken`, `@xenova/transformers`, `openai` — todos validados. Para BM25/keyword, reranker, IDs, pesquisar libs maduras antes de implementar do zero (§9 do global).
6. **Testes.** Pirâmide: muitos contract, alguns integration contra pgvector real, poucos e2e. TDD: bug fix começa por teste de regressão.
7. **Error handling.** Fail-fast. Nada de `catch (e) {}`. Erros de domínio tipados (`InvalidEmbeddingDim`, `ChunkTooLarge`, etc. — quando surgirem).
8. **CHANGELOG.** Toda mudança visível ao consumidor vai pro `[Unreleased]` antes do PR mergear. Decisões travadas neste arquivo são `Changed` visíveis ao consumidor.
9. **Sem emojis** em código, README, CHANGELOG, CLAUDE.md, PRD.md (a menos que o dono peça explicitamente).

## Quando este arquivo está errado

O código (quando existir) é autoritativo sobre tudo. Em conflito de produto, [`PRD.md`](./PRD.md) vence sobre o README. Em conflito de engenharia local, **este arquivo vence** sobre o PRD — porque o PRD foi explicitamente reconciliado com este contexto. Se algo divergir, atualize no mesmo PR com a razão de uma linha no commit.

**Itens travados** (tabelas "Decisões travadas" com `Strategic?` = `strategic`) exigem revisão explícita com o dono antes de alterar. Surface o conflito; não edite silenciosamente.
