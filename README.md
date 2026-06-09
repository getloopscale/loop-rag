# TheoRag

> Infraestrutura open-source de RAG (Retrieval-Augmented Generation) — TypeScript-first, ancorada em Postgres + pgvector, pronta para produção.

**Status:** pre-1.0 (`@usetheo/rag@0.0.0-rc.8`). Pipeline RAG completo end-to-end (loader → chunker → embedder → vectorstore → retriever → LLM → answer com citations), 50+ testes de integração contra pgvector real. REST API server (`@usetheo/rag-api`) em construção.

```
Node >= 20   •   TypeScript 5.4+   •   pnpm workspaces   •   Apache-2.0
```

---

## Por que TheoRag?

A maioria das libs de RAG escolhe por você: o vectorstore, o LLM provider, o formato de chunk, a estratégia de retrieval. TheoRag escolhe o oposto — define **interfaces injetáveis** em cada estágio do pipeline e te dá fábricas prontas que você pode trocar sem cirurgia no resto.

- **TypeScript-first, ESM puro.** Tipado de ponta a ponta com Zod nas fronteiras. Sem `any` escondido em wrappers.
- **pgvector nativo, sem intermediários.** Drizzle ORM + `pg` direto contra Postgres com a extensão pgvector. Índice HNSW cosine, filtros JSONB, schemas versionados.
- **DIP por padrão.** `Loader`, `Chunker`, `Embedder`, `Retriever`, `LlmProvider` são interfaces. Stub determinístico para CI; OpenAI para produção; troque por Anthropic/Voyage/local quando quiser.
- **TDD-first.** 50+ testes de integração rodando contra Postgres real (não mock). Contract tests Zod em todas as fronteiras públicas.
- **Sem lock-in.** Apache-2.0, código auditável, sem dependência de SaaS proprietário no caminho crítico.

## Status — o que está pronto

| Fase | Componente | Status | Release |
|---|---|---|---|
| R0.1 | Contract layer (8 módulos Zod) | done | `rc.1` |
| R0.2 | DB schema (Drizzle + pgvector + HNSW) | done | `rc.1` |
| R0.3 | Integration test harness | done | `rc.1` |
| R1.1 | Loaders (PDF · Markdown · HTML · TXT) | done | `rc.1` |
| R1.2 | Chunkers (recursive · heading-aware) + tiktoken | done | `rc.2` |
| R1.3 | Embedders (stub · OpenAI) | done | `rc.3` |
| R1.4 | Vector retriever (pgvector cosine + HNSW) | done | `rc.7` |
| R1.5 | Pipeline orchestrator (ingest · query · answer) | done | `rc.8` |
| R1.5 | LLM providers (stub · OpenAI) | done | `rc.8` |
| R2.1 | Hybrid retrieval (vector + keyword RRF) | planned | — |
| R2.2 | Reranking (Cohere/Voyage · cross-encoder local) | planned | — |
| R2.3 | Evaluation harness (recall@k · MRR · NDCG) | planned | — |
| R2.4 | Observability (OpenTelemetry) | planned | — |
| R3.1 | Answer API hardening (Anthropic · streaming) | planned | — |
| R3.2 | Webhook delivery (HMAC + retry) | planned | — |
| R3.3 | Streaming answers (SSE) | planned | — |
| R4.1 | REST API server (`@usetheo/rag-api`) | em progresso | — |

Roadmap completo em [`CLAUDE.md § Roadmap macro`](./CLAUDE.md).

## Quick start

### Pré-requisitos

- Node.js ≥ 20
- pnpm ≥ 10 (`corepack enable && corepack prepare pnpm@latest --activate`)
- Docker (para pgvector local)

### Setup

```bash
git clone https://github.com/usetheodev/theo-rag-engine.git
cd theo-rag-engine
pnpm install
pnpm compose:up                                    # sobe ankane/pgvector:v0.5.1 em :5432
export THEORAG_PG_URI=postgres://postgres:postgres@localhost:5432/postgres
pnpm --filter @usetheo/rag db:push                 # aplica schema + extensão pgvector
```

### Hello, RAG

```typescript
import { Pool } from 'pg';
import { createTxtLoader } from '@usetheo/rag/loaders';
import {
  createRecursiveCharacterChunker,
  createTiktokenTokenizer,
} from '@usetheo/rag/chunkers';
import { createStubEmbedder } from '@usetheo/rag/embedders';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline } from '@usetheo/rag/pipeline';

const pool = new Pool({ connectionString: process.env.THEORAG_PG_URI });
const tokenizer = createTiktokenTokenizer();
const embedder = createStubEmbedder({ dimensions: 1536 });

const pipeline = createAnswerPipeline({
  pool,
  loader: createTxtLoader(),
  chunker: createRecursiveCharacterChunker({
    tokenizer,
    chunkSize: 512,
    chunkOverlap: 50,
  }),
  embedder,
  retriever: createVectorRetriever({ pool, embedder }),
  llmProvider: createStubLlmProvider(),
});

await pipeline.ingest({
  collection_id: 'col_v4t8w0kdthsx0jjcq3llml73',
  source: Buffer.from('TheoRag é uma lib de RAG escrita em TypeScript.', 'utf-8'),
  sourceUri: 'inline://readme-example',
});

const answer = await pipeline.answer('O que é TheoRag?');
console.log(answer.text);        // resposta com markers [shortId] inline
console.log(answer.citations);   // ScoredChunk[] das fontes citadas
```

Quer ir pra produção? Troque `createStubEmbedder` por `createOpenAIEmbedder({ apiKey, model: 'text-embedding-3-small' })` e `createStubLlmProvider` por `createOpenAILlmProvider({ apiKey, model: 'gpt-4o-mini' })`. Mesma interface, mesma `createAnswerPipeline` — só os providers mudam.

## Arquitetura

```
   PDF/MD/HTML/TXT
         │
         ▼
   ┌───────────┐     ┌───────────┐     ┌───────────┐
   │  Loader   │ ──▶ │  Chunker  │ ──▶ │ Embedder  │
   └───────────┘     └───────────┘     └───────────┘
                                            │
                                            ▼
                                     ┌──────────────┐
                                     │  pgvector    │  HNSW cosine + JSONB filters
                                     │  (Postgres)  │
                                     └──────────────┘
                                            ▲
                                            │ top-K
                                            │
   pergunta ─────────────────────▶  ┌───────────┐
                                    │ Retriever │
                                    └───────────┘
                                            │
                                            ▼
                                    ┌──────────────┐
                                    │ LlmProvider  │ ──▶ Answer { text, citations[] }
                                    └──────────────┘
```

Cada caixa é uma **interface injetável** (DIP). Você troca uma sem reescrever as outras. O orquestrador (`createAnswerPipeline`) só compõe — não conhece nenhuma implementação concreta.

## Packages do monorepo

| Pacote | Descrição | Versão atual |
|---|---|---|
| [`@usetheo/rag`](./packages/rag) | Lib core do pipeline RAG (loaders, chunkers, embedders, retriever, pipeline, LLM providers) | `0.0.0-rc.8` |
| [`@usetheo/rag-api`](./packages/api) | Servidor REST sobre `@usetheo/rag` (Hono + `@hono/zod-openapi`) | `0.0.0-rc.0` (em construção) |

### Subpath exports de `@usetheo/rag`

```typescript
import { ... } from '@usetheo/rag';                // barrel
import { ... } from '@usetheo/rag/contract';       // todos os schemas Zod
import { ... } from '@usetheo/rag/contract/collection';
import { ... } from '@usetheo/rag/contract/document';
import { ... } from '@usetheo/rag/contract/chunk';
import { ... } from '@usetheo/rag/contract/retrieval';
import { ... } from '@usetheo/rag/contract/element';
import { ... } from '@usetheo/rag/contract/answer';
import { ... } from '@usetheo/rag/contract/webhook';
import { ... } from '@usetheo/rag/loaders';        // R1.1
import { ... } from '@usetheo/rag/chunkers';       // R1.2
import { ... } from '@usetheo/rag/embedders';      // R1.3
import { ... } from '@usetheo/rag/retrievers';     // R1.4
import { ... } from '@usetheo/rag/llm-providers';  // R1.5
import { ... } from '@usetheo/rag/pipeline';       // R1.5
```

## Tech stack

**Core (`@usetheo/rag`)**

- TypeScript 5.4+, ESM, Node ≥ 20
- Drizzle ORM + `pg` (sem `@supabase/supabase-js`)
- `pgvector` ≥ 0.5 com índice HNSW cosine
- Zod 3.25 nas fronteiras públicas
- `tiktoken` WASM (cl100k_base + per-model resolution)
- `unpdf` (PDF), `remark`/`rehype`/`unified` (Markdown + HTML)
- `@paralleldrive/cuid2` para IDs prefixados (`col_`, `doc_`, `chk_`, etc.)
- `openai ^6.41.0` em `optionalDependencies` (embedder + LLM provider)

**REST API (`@usetheo/rag-api`)**

- Hono + `@hono/zod-openapi` (OpenAPI 3.1 auto-gerado do schema)
- `@hono/node-server` (adapter Node 20+)
- Docker multi-stage (node:20-alpine)

**Test & quality**

- Vitest 4 com 3 configs (contract default, integration, e2e)
- ESLint 9 + typescript-eslint 8
- Postgres via `ankane/pgvector:v0.5.1` (Docker Compose)

## Documentação

| Documento | Propósito |
|---|---|
| [`CLAUDE.md`](./CLAUDE.md) | Contrato de engenharia (decisões travadas, roadmap, perguntas em aberto) |
| [`CHANGELOG.md`](./CHANGELOG.md) | Histórico [Keep a Changelog](https://keepachangelog.com/) + [SemVer](https://semver.org/) |
| [`packages/rag/`](./packages/rag) | Lib core — código + testes |
| [`packages/api/`](./packages/api) | REST API server — em construção (ver [`packages/api/ROADMAP.md`](./packages/api/ROADMAP.md) para slicing por domínio) |

## Desenvolvimento

```bash
pnpm install                                       # bootstrap do workspace
pnpm compose:up                                    # pgvector local em :5432
pnpm typecheck                                     # TypeScript em todos os pacotes
pnpm test                                          # vitest contract em todos os pacotes
pnpm test:integration                              # testes contra pgvector real
pnpm test:e2e                                      # testes end-to-end
pnpm lint                                          # ESLint em todos os pacotes
pnpm --filter @usetheo/rag-api smoke               # smoke test do REST API
pnpm compose:down                                  # derruba pgvector
```

Variável obrigatória para testes de integração + e2e:

```bash
export THEORAG_PG_URI=postgres://postgres:postgres@localhost:5432/postgres
```

## Contribuindo

TheoRag está em pre-1.0 — várias decisões arquiteturais ainda passam por revisão explícita. Antes de abrir PR:

1. Leia [`CLAUDE.md § Decisões travadas`](./CLAUDE.md). Itens marcados `strategic` exigem aprovação do mantenedor.
2. Confira [`CLAUDE.md § Perguntas em aberto`](./CLAUDE.md). Algumas áreas (voice/tone do README, hybrid retrieval backend, reranker provider, runtime gerenciado) ainda não foram decididas — não invente respostas.
3. Toda mudança visível ao consumidor entra no `CHANGELOG.md` em `[Unreleased]` antes do merge ([Keep a Changelog](https://keepachangelog.com/)).
4. Bug fix começa por teste de regressão. Sem teste, não funciona — princípio inquebrável.

Issues e PRs: <https://github.com/usetheodev/theo-rag-engine/issues>.

## Licença

[Apache-2.0](./LICENSE).

---

TheoRag faz parte do ecossistema [Theo](https://usetheo.dev), ao lado de [`@usetheo/memory`](https://github.com/usetheodev/theo-memory) (managed memory). TheoKit (framework) e TheoCloud (runtime gerenciado) estão em definição — ver [`CLAUDE.md § Perguntas em aberto`](./CLAUDE.md).
