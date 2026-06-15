<div align="center">

<img src="https://getloopscale.com/logo.png" alt="LoopScaleRag" width="128" height="128" />

# LoopScaleRag

**Open-source RAG infrastructure — ingest, chunk, embed, retrieve, rerank, answer.**

Full pipeline from PDF to cited answer. TypeScript-first. Postgres + pgvector.
Plug your own embedder, retriever, reranker, and LLM — every stage is a swappable interface.

[![License](https://img.shields.io/badge/license-Apache--2.0-7C3AED?style=flat-square)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Tests](https://img.shields.io/badge/tests-960%20passing-brightgreen?style=flat-square)](#testing)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white)](#rest-api)
[![Status](https://img.shields.io/badge/status-pre--release-orange?style=flat-square)](#status)

[Quickstart](#quickstart) · [Features](#features) · [REST API](#rest-api) · [Streaming](#streaming) · [Architecture](#architecture) · [Testing](#testing) · [Contributing](#contributing)

**Part of [LoopScale](https://getloopscale.com) — the open platform for AI agents.** [Learn more →](https://getloopscale.com)

</div>

---

## Why LoopScaleRag?

Most RAG libraries pick the vectorstore, the LLM, the chunking strategy for you. LoopScaleRag does the opposite — it defines **injectable interfaces** at every pipeline stage and ships ready-made factories you can swap without rewriting the rest.

```ts
import { createAnswerPipeline } from 'looprag/pipeline';

const pipeline = createAnswerPipeline({ pool, loader, chunker, embedder, retriever, llmProvider });

await pipeline.ingest({ doc_id, collection_id, source: pdfBuffer });
const answer = await pipeline.answer('What does the contract say about termination?');
// → { answer: "Section 4.2 states... [abc1234]", citations: [{ chunk_id, text, score }] }
```

**No vendor lock-in.** Runs on your Postgres. Uses your LLM key. Apache-2.0 licensed.

## Features

- **6-stage pipeline** — `Loader` → `Chunker` → `Embedder` → `Retriever` → `Reranker` → `LlmProvider` — each a DIP interface
- **4 loaders** — PDF (`unpdf`) · Markdown (`remark`) · HTML (`rehype`) · TXT — plus multipart file upload
- **Hybrid retrieval** — vector (cosine HNSW) + keyword (Postgres FTS) combined via Reciprocal Rank Fusion
- **Local reranking** — cross-encoder (`@huggingface/transformers`, `ms-marco-MiniLM-L-6-v2`) — $0, no API calls
- **Streaming SSE** — `pipeline.answerStream()` yields `delta` → `citations` → `done` events
- **Marker-based citations** — inline `[shortId]` markers in LLM output map to retrieved chunks
- **31 REST endpoints** — collections, documents, chunks, retrievals, answers, webhooks — all OpenAPI 3.1
- **Multipart upload** — `POST /v1/documents` accepts PDF/MD/HTML/TXT files, converts to text, ingests
- **Content replacement** — `PUT /v1/documents/:id/raw` and `PUT /v1/documents/:id/url` re-trigger ingest
- **Webhook delivery** — HMAC-signed, retry with backoff, dead-letter queue via pg-boss
- **Auth + rate limiting** — Bearer token + per-key sliding window (429 + Retry-After), LRU eviction to prevent memory exhaustion
- **Zod validation** — request bodies validated with `.strict()` schemas at handler boundaries
- **pgvector native** — Drizzle ORM + `pg`, HNSW cosine index, FTS `tsvector` + GIN, JSONB metadata filters
- **960 tests** — 688 contract + 272 integration against real pgvector, zero mocks in integration

## Quickstart

```bash
# 1. Clone + install
git clone https://github.com/getloopscale/loop-rag.git && cd looprag
pnpm install

# 2. Start Postgres + pgvector
docker compose up -d pgvector

# 3. Apply schema
export LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5432/therag
pnpm --filter looprag run db:push

# 4. Run tests
pnpm test
```

### Hello, RAG

```ts
import { Pool } from 'pg';
import { createTxtLoader } from 'looprag/loaders';
import { createRecursiveCharacterChunker, createTiktokenTokenizer } from 'looprag/chunkers';
import { createOpenAIEmbedder } from 'looprag/embedders';
import { createHybridRetriever } from 'looprag/retrievers';
import { createLocalReranker } from 'looprag/rerankers';
import { createOpenAILlmProvider } from 'looprag/llm-providers';
import { createAnswerPipeline } from 'looprag/pipeline';

const pool = new Pool({ connectionString: process.env.LOOPKNOWLEDGE_PG_URI });

const pipeline = createAnswerPipeline({
  pool,
  loader: createTxtLoader(),
  chunker: createRecursiveCharacterChunker({ tokenizer: createTiktokenTokenizer() }),
  embedder: createOpenAIEmbedder(),
  retriever: createHybridRetriever({ pool, embedder: createOpenAIEmbedder() }),
  reranker: createLocalReranker(),
  llmProvider: createOpenAILlmProvider(),
});

// Ingest
await pipeline.ingest({
  doc_id: 'doc_abc123', collection_id: 'col_xyz789',
  source: Buffer.from('LoopScaleRag is a TypeScript RAG infrastructure library.'),
});

// Answer with citations
const answer = await pipeline.answer('What is LoopScaleRag?');
console.log(answer.answer);     // "LoopScaleRag is a TypeScript RAG... [abc1234]"
console.log(answer.citations);  // [{ chunk_id, text, score }]
```

### Streaming

```ts
for await (const event of pipeline.answerStream('What is LoopScaleRag?')) {
  if (event.type === 'delta') process.stdout.write(event.text);
  if (event.type === 'citations') console.log('\nSources:', event.citations);
  if (event.type === 'done') console.log('\nDone:', event.id);
}
```

## REST API

Built on [Hono](https://hono.dev) with auto-generated [OpenAPI 3.1](https://swagger.io/specification/) spec.

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/documents` | Upload file (multipart PDF/MD/HTML/TXT) |
| `POST` | `/v1/documents/raw` | Ingest raw text |
| `POST` | `/v1/documents/url` | Ingest from URL (SSRF-protected with DNS pinning) |
| `PUT` | `/v1/documents/:id/raw` | Replace content + re-ingest |
| `PUT` | `/v1/documents/:id/url` | Replace from URL + re-ingest (DNS-pinned) |
| `PUT` | `/v1/documents/:id/file` | Replace file (multipart) + re-ingest |
| `GET` | `/v1/documents` | List documents (`?limit=N&offset=N`) |
| `GET` | `/v1/documents/:id` | Get document |
| `GET` | `/v1/documents/:id/content` | Get processed text content |
| `GET` | `/v1/documents/:id/summary` | LLM-generated summary |
| `PATCH` | `/v1/documents/:id` | Update metadata (Zod-validated) |
| `DELETE` | `/v1/documents/:id` | Delete document + cascade |
| `POST` | `/v1/documents/:id/retry` | Retry failed ingest |
| `POST` | `/v1/retrievals` | Vector search — REST exposes `strategy=vector`; `keyword`/`hybrid` exist in the lib but the endpoint returns 501 until the strategy wiring ships |
| `POST` | `/v1/answers` | RAG answer with citations |
| `GET` | `/v1/collections` | List collections (`?limit=N&offset=N`) |
| `POST` | `/v1/collections` | Create collection (Zod-validated) |
| `GET` | `/v1/collections/:id` | Get collection |
| `PATCH` | `/v1/collections/:id` | Update collection (Zod-validated) |
| `DELETE` | `/v1/collections/:id` | Delete collection |
| `GET` | `/v1/documents/:id/chunks` | List chunks |
| `GET` | `/v1/chunks/:id` | Get chunk |
| `POST` | `/v1/webhook_endpoints` | Create webhook endpoint |
| `GET` | `/v1/webhook_endpoints` | List webhook endpoints |
| `GET` | `/v1/webhook_endpoints/:id` | Get webhook endpoint |
| `PATCH` | `/v1/webhook_endpoints/:id` | Update webhook endpoint |
| `DELETE` | `/v1/webhook_endpoints/:id` | Delete webhook endpoint |
| `GET` | `/v1/webhook_deliveries` | List webhook deliveries |
| `GET` | `/v1/healthz` | Liveness (auth-exempt) |
| `GET` | `/v1/openapi.json` | OpenAPI 3.1 spec (auth-exempt) |

**Security** — Bearer auth (`LOOPKNOWLEDGE_API_KEY`), rate limiting per key (default 60 RPM, LRU-bounded at 10k buckets), auth-exempt healthz + openapi. SSRF protection with DNS pinning on URL ingest endpoints.

## Architecture

```
   PDF/MD/HTML/TXT
         |
         v
   +-----------+     +-----------+     +-----------+
   |  Loader   | --> |  Chunker  | --> | Embedder  |
   +-----------+     +-----------+     +-----------+
                                            |
                                            v
                                     +--------------+
                                     |  pgvector    |  HNSW cosine + FTS tsvector
                                     |  (Postgres)  |
                                     +--------------+
                                            ^
                                            | vector + keyword (RRF)
   question ----------------------> +-----------+     +-----------+
                                    | Retriever | --> | Reranker  |
                                    +-----------+     +-----------+
                                                            |
                                                            v
                                                    +--------------+
                                                    | LlmProvider  | --> Answer + citations
                                                    +--------------+     or SSE stream
```

Every box is an **injectable interface** (DIP). Swap one without touching the others. The orchestrator (`createAnswerPipeline`) composes — it knows no concrete implementation.

### Monorepo structure

| Package | npm | Description |
|---|---|---|
| `packages/core/` | `looprag` | Pipeline library — loaders, chunkers, embedders, retrievers, rerankers, LLM providers, pipeline orchestrator |
| `packages/api/` | `looprag-api` | REST distribution surface — Hono server, async ingest worker, webhook delivery |

### Subpath exports

```ts
import { ... } from 'looprag/loaders';        // PDF, MD, HTML, TXT
import { ... } from 'looprag/chunkers';       // recursive, heading-aware, tiktoken
import { ... } from 'looprag/embedders';      // stub, OpenAI
import { ... } from 'looprag/retrievers';     // vector, keyword, hybrid
import { ... } from 'looprag/rerankers';      // stub, local cross-encoder
import { ... } from 'looprag/llm-providers';  // stub, OpenAI (+ streaming)
import { ... } from 'looprag/pipeline';       // ingest, query, answer, answerStream
import { ... } from 'looprag/contract';       // Zod schemas
```

## Comparison

| | LoopScaleRag | Ragie | LangChain | LlamaIndex |
|---|---|---|---|---|
| Runtime | Self-hosted (Postgres) | Managed API | Framework | Framework |
| Hybrid retrieval | Vector + FTS (RRF) | Vector + keyword + summary | Pluggable | Pluggable |
| Local reranking | Cross-encoder ($0) | — | Via Cohere | Via Cohere/local |
| Streaming SSE | `answerStream()` | — | LangServe | — |
| File upload | Multipart (PDF/MD/HTML/TXT) | Multipart | Loaders | Loaders |
| Content replacement | PUT raw/url/file (re-ingest) | PUT raw/url/file | — | — |
| Webhooks | HMAC + retry + DLQ | HMAC + retry | — | — |
| Citations | Marker-based inline | Page-level | — | Node-level |
| OpenAPI spec | Auto-generated 3.1 | Yes | — | — |
| License | Apache-2.0 | Proprietary | MIT | MIT |

## Testing

```bash
pnpm test                    # 688 contract tests (332 lib + 356 API)
pnpm test:integration        # 272 integration tests (real pgvector)
pnpm typecheck               # zero errors
pnpm lint                    # zero warnings
```

| Metric | Value |
|---|---|
| Contract tests | 688 (332 lib + 356 API) |
| Integration tests | 272 (237 lib + 35 API) against `ankane/pgvector:v0.5.1` |
| Test files | 125 |
| DIP interfaces | 7 (Loader, Chunker, Embedder, Retriever, Reranker, LlmProvider, Pipeline) |
| REST endpoints | 31 |

## Roadmap

| Milestone | Status |
|---|---|
| Pipeline core (loaders → answer) | **Shipped** (rc.1–rc.8) |
| Hybrid retrieval + reranking | **Shipped** (rc.21) |
| Streaming SSE | **Shipped** (rc.22) |
| REST API (31 endpoints) | **Shipped** (rc.15–rc.23) |
| Webhook delivery (HMAC + DLQ) | **Shipped** (rc.15) |
| Auth + rate limiting + OpenAPI | **Shipped** (rc.17–rc.19) |
| File upload + content replacement | **Shipped** (rc.23) |
| Evaluation harness (recall@k, MRR) | Planned |
| OpenTelemetry observability | Planned |
| Anthropic provider | Planned |

## Status

> **Pre-release** (`v0.0.0-rc.23`). Feature-complete for the core use case (ingest → hybrid retrieve → rerank → answer with citations). 960 tests passing (688 contract + 272 integration). Not yet published to npm. Designed for production scenarios but the `production-ready` claim is gated on sustained real-world usage evidence.

## Contributing

```bash
git clone https://github.com/getloopscale/loop-rag.git
cd looprag
pnpm install
docker compose up -d pgvector
export LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5432/therag
pnpm --filter looprag run db:push
pnpm test
```

We welcome issues, PRs, and feedback. Before opening a PR, read [`CLAUDE.md`](./CLAUDE.md) for architectural decisions and open questions.

## License

[Apache-2.0](./LICENSE) — [getloopscale.com](https://getloopscale.com)

<div align="center">

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.getloopscale.com/)
[![X](https://img.shields.io/badge/X-@getloopscale-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/getloopscale)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-getloopscale-0A66C2?style=flat-square&logo=linkedin&logoColor=white)](https://linkedin.com/company/getloopscale)

</div>
