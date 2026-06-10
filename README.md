# TheoRag

> Infraestrutura open-source de RAG (Retrieval-Augmented Generation) — TypeScript-first, ancorada em Postgres + pgvector, pronta para produção.

**Status:** pre-1.0 (`@usetheo/rag@0.0.0-rc.22`). Pipeline RAG completo end-to-end com hybrid retrieval (vector + keyword RRF), reranking local (cross-encoder), streaming SSE, e REST API server com 20+ endpoints. 650+ testes contra pgvector real.

```
Node >= 20   •   TypeScript 5.4+   •   pnpm workspaces   •   MIT
```

---

## Por que TheoRag?

A maioria das libs de RAG escolhe por você: o vectorstore, o LLM provider, o formato de chunk, a estratégia de retrieval. TheoRag escolhe o oposto — define **interfaces injetáveis** em cada estágio do pipeline e te dá fábricas prontas que você pode trocar sem cirurgia no resto.

- **TypeScript-first, ESM puro.** Tipado de ponta a ponta com Zod nas fronteiras. Sem `any` escondido em wrappers.
- **pgvector nativo, sem intermediários.** Drizzle ORM + `pg` direto contra Postgres com a extensão pgvector. Índice HNSW cosine, filtros JSONB, FTS nativo (`tsvector`), schemas versionados.
- **Hybrid retrieval (R2.1).** Vector (cosine HNSW) + keyword (Postgres FTS) combinados via Reciprocal Rank Fusion. Reranking local via cross-encoder (`@huggingface/transformers`).
- **Streaming SSE (R3.3).** `pipeline.answerStream()` emite deltas incrementais via Server-Sent Events. Compatível com OpenAI stream format.
- **DIP por padrão.** `Loader`, `Chunker`, `Embedder`, `Retriever`, `Reranker`, `LlmProvider` são interfaces. Stub determinístico para CI; OpenAI para produção; troque por Anthropic/Voyage/local quando quiser.
- **REST API completa.** 20+ endpoints: collections CRUD, documents (upload multipart + raw + url + content replacement), retrievals, answers (sync + streaming), webhooks (HMAC + retry + DLQ), chunks. OpenAPI 3.1 auto-gerado. Auth Bearer + rate limiting.
- **TDD-first.** 650+ testes rodando contra Postgres real (não mock). Contract tests Zod em todas as fronteiras públicas.
- **Sem lock-in.** MIT, código auditável, sem dependência de SaaS proprietário no caminho crítico.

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
| R2.1 | Hybrid retrieval (vector + keyword RRF) | done | `rc.21` |
| R2.2 | Reranking (local cross-encoder) | done | `rc.21` |
| R2.3 | Evaluation harness (recall@k · MRR · NDCG) | planned | — |
| R2.4 | Observability (OpenTelemetry) | planned | — |
| R3.1 | Anthropic provider | planned | — |
| R3.2 | Webhook delivery (HMAC + retry + DLQ) | done | `rc.15` |
| R3.3 | Streaming answers (SSE) | done | `rc.22` |
| R4.1 | REST API (`@usetheo/rag-api`) | done | `rc.15`–`rc.20` |

**REST API endpoints (R4.1):**
- Collections CRUD (`/v1/collections`)
- Documents: list, get, create (raw + url + **multipart file upload**), patch metadata, delete, retry, **PUT content replacement** (raw + url)
- Chunks: list by document, get by id
- Retrievals: vector / keyword / hybrid
- Answers: sync + **streaming SSE**
- Webhooks: CRUD + HMAC delivery + DLQ
- Health: `/v1/healthz`
- OpenAPI: `/v1/openapi.json` (auto-generated)
- Auth: Bearer token (`THEORAG_API_KEY`)
- Rate limiting: per-key sliding window (`THEORAG_RATE_LIMIT_RPM`)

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
  doc_id: 'doc_example123',
  collection_id: 'col_v4t8w0kdthsx0jjcq3llml73',
  source: Buffer.from('TheoRag é uma lib de RAG escrita em TypeScript.', 'utf-8'),
  sourceUri: 'inline://readme-example',
});

const answer = await pipeline.answer('O que é TheoRag?');
console.log(answer.answer);       // resposta com markers [shortId] inline
console.log(answer.citations);    // ScoredChunk[] das fontes citadas
```

### Hybrid retrieval + reranking

```typescript
import { createHybridRetriever } from '@usetheo/rag/retrievers';
import { createStubReranker } from '@usetheo/rag/rerankers';

const pipeline = createAnswerPipeline({
  // ...same deps...
  retriever: createHybridRetriever({ pool, embedder }), // vector + keyword RRF
  reranker: createStubReranker(), // or createLocalReranker() for cross-encoder
  llmProvider: createStubLlmProvider(),
});

// Hybrid query with reranking
const chunks = await pipeline.query('postgres performance', {
  rerank: true,
  rerank_top_n: 5,
});
```

### Streaming answers (SSE)

```typescript
for await (const event of pipeline.answerStream('O que é TheoRag?')) {
  if (event.type === 'delta') process.stdout.write(event.text);
  if (event.type === 'citations') console.log('\nSources:', event.citations);
  if (event.type === 'done') console.log('\nDone:', event.id);
}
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
                                     │  pgvector    │  HNSW cosine + FTS tsvector
                                     │  (Postgres)  │
                                     └──────────────┘
                                            ▲
                                            │ vector + keyword (RRF)
                                            │
   pergunta ─────────────────────▶  ┌───────────┐     ┌───────────┐
                                    │ Retriever │ ──▶ │ Reranker  │ (optional)
                                    └───────────┘     └───────────┘
                                                            │
                                                            ▼
                                                    ┌──────────────┐
                                                    │ LlmProvider  │ ──▶ Answer { text, citations[] }
                                                    └──────────────┘     or SSE stream (delta → done)
```

Cada caixa é uma **interface injetável** (DIP). Você troca uma sem reescrever as outras. O orquestrador (`createAnswerPipeline`) só compõe — não conhece nenhuma implementação concreta.

## Packages do monorepo

| Pacote | Descrição | Versão atual |
|---|---|---|
| [`@usetheo/rag`](./packages/rag) | Lib core do pipeline RAG (loaders, chunkers, embedders, retrievers, rerankers, pipeline, LLM providers) | `0.0.0-rc.22` |
| [`@usetheo/rag-api`](./packages/api) | Servidor REST sobre `@usetheo/rag` (Hono + `@hono/zod-openapi`) | `0.0.0-rc.22` |

### Subpath exports de `@usetheo/rag`

```typescript
import { ... } from '@usetheo/rag/contract';       // schemas Zod
import { ... } from '@usetheo/rag/loaders';        // R1.1 — PDF, MD, HTML, TXT
import { ... } from '@usetheo/rag/chunkers';       // R1.2 — recursive, heading-aware
import { ... } from '@usetheo/rag/embedders';      // R1.3 — stub, OpenAI
import { ... } from '@usetheo/rag/retrievers';     // R1.4+R2.1 — vector, keyword, hybrid
import { ... } from '@usetheo/rag/rerankers';      // R2.2 — stub, local cross-encoder
import { ... } from '@usetheo/rag/llm-providers';  // R1.5 — stub, OpenAI (+ streaming)
import { ... } from '@usetheo/rag/pipeline';       // R1.5+R3.3 — ingest, query, answer, answerStream
```

## Tech stack

**Core (`@usetheo/rag`)**

- TypeScript 5.4+, ESM, Node ≥ 20
- Drizzle ORM + `pg` (sem `@supabase/supabase-js`)
- `pgvector` ≥ 0.5 com índice HNSW cosine + FTS (`tsvector` + GIN)
- Zod 3.25 nas fronteiras públicas
- `tiktoken` WASM (cl100k_base + per-model resolution)
- `unpdf` (PDF), `remark`/`rehype`/`unified` (Markdown + HTML)
- `@paralleldrive/cuid2` para IDs prefixados (`col_`, `doc_`, `chk_`, etc.)
- `openai ^6.41.0` em `optionalDependencies` (embedder + LLM provider)
- `@huggingface/transformers ^3.0.0` em `optionalDependencies` (local reranker cross-encoder)

**REST API (`@usetheo/rag-api`)**

- Hono + `@hono/zod-openapi` (OpenAPI 3.1 auto-gerado)
- `@hono/node-server` (adapter Node 20+)
- `pg-boss` (async job queue — ingest pipeline + webhook delivery)
- Bearer auth + rate limiting (in-memory sliding window)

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
| [`packages/api/`](./packages/api) | REST API server (ver [`packages/api/ROADMAP.md`](./packages/api/ROADMAP.md) para slicing por domínio) |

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
2. Confira [`CLAUDE.md § Perguntas em aberto`](./CLAUDE.md). Algumas áreas ainda não foram decididas — não invente respostas.
3. Toda mudança visível ao consumidor entra no `CHANGELOG.md` em `[Unreleased]` antes do merge ([Keep a Changelog](https://keepachangelog.com/)).
4. Bug fix começa por teste de regressão. Sem teste, não funciona — princípio inquebrável.

Issues e PRs: <https://github.com/usetheodev/theo-rag-engine/issues>.

## Licença

[MIT](./LICENSE).

---

TheoRag faz parte do ecossistema [Theo](https://usetheo.dev), ao lado de [`@usetheo/memory`](https://github.com/usetheodev/theo-memory) (managed memory). TheoKit (framework) e TheoCloud (runtime gerenciado) estão em definição — ver [`CLAUDE.md § Perguntas em aberto`](./CLAUDE.md).
