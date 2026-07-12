<div align="center">

<img src="https://getloopscale.com/logo.png" alt="LoopKnowledge" width="128" height="128" />

# LoopKnowledge

**Drop documents in. Get cited answers out.**

The open-source RAG engine for TypeScript — ingest, retrieve, and answer with
citations over a clean REST API. Self-hosted on **your** Postgres, **your** LLM key.
No proprietary vector database. No vendor lock-in. Apache-2.0.

[![License](https://img.shields.io/badge/license-Apache--2.0-7C3AED?style=flat-square)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Tests](https://img.shields.io/badge/tests-1080%2B%20passing-brightgreen?style=flat-square)](#testing)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Postgres](https://img.shields.io/badge/Postgres-pgvector-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white)](#rest-api)
[![Status](https://img.shields.io/badge/status-pre--release-orange?style=flat-square)](#status)

[Quickstart](#quickstart) · [Why](#why-looprag) · [REST API](#rest-api) · [SDK](#typescript-sdk) · [Library](#use-it-as-a-library) · [Architecture](#architecture) · [Comparison](#comparison) · [Answer quality](#answer-quality) · [Eval](#evaluation-harness) · [Roadmap](#roadmap) · [Contributing](#contributing)

**Part of [LoopScale](https://getloopscale.com) — the open platform for AI agents.** [Learn more →](https://getloopscale.com)

</div>

---

## Why LoopKnowledge?

Building retrieval-augmented generation in-house means stitching together a loader,
a chunker, an embedder, a vector store, a retriever, a reranker, an LLM client, an
async ingest queue, idempotency, webhooks, and citation tracking — and then keeping
all of it correct. Managed RAG APIs solve that, but they take your data, lock you to
their stack, and bill per call.

**LoopKnowledge gives you the whole pipeline as code you own.** Point it at a Postgres
database, give it an OpenAI key, and you have a production-shaped RAG service — the
same one you'd pay a SaaS for — running on your own infrastructure.

```bash
# Ingest a document
curl -X POST http://localhost:8787/v1/documents/raw \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc","name":"refunds.md","content":"Refunds are issued within 14 days..."}'

# Ask a question — get an answer with citations back to the source chunks
curl -X POST http://localhost:8787/v1/answers \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc","question":"How long do refunds take?"}'
```
```json
{
  "answer": "Refunds are issued within 14 days of the request.",
  "citations": [{ "document_id": "doc_xyz", "chunk_id": "chk_0a1b" }],
  "retrieved_chunks": [{ "id": "chk_0a1b", "text": "Refunds are issued within 14 days...", "score": 0.94 }]
}
```

**Your Postgres. Your LLM key. Apache-2.0.** Run the lib in-process, or the REST API as a service.

## Features

- **End-to-end pipeline** — `ingest → parse → chunk → embed → store → retrieve → answer`, every stage swappable.
- **Three retrieval strategies** — dense **vector** (pgvector HNSW cosine), lexical **keyword** (Postgres full-text search), and **hybrid** (Reciprocal Rank Fusion).
- **Citations by default** — every answer maps back to the exact chunks it used. No black-box generation.
- **Streaming answers** — token-by-token via Server-Sent Events for responsive UIs.
- **Self-reflective answers (Self-RAG)** — opt-in `self_check` grades each answer's groundedness against its sources, populates `confidence` (`high`/`medium`/`low`), and regenerates once when ungrounded. Zero new dependencies.
- **Corrective retrieval (CRAG)** — opt-in `corrective` gates retrieved-chunk relevance and, when it's too thin, rewrites the query and re-retrieves once before generating. Bounded, fail-soft, no external search.
- **Evaluation harness** — `recall@k` / `MRR` / `faithfulness` over a gold-labeled set, comparing baseline vs `self_check` vs `corrective` so quality features earn their cost with numbers, not vibes.
- **Reranking** — pluggable cross-encoder interface (local Hugging Face transformers, opt-in).
- **Typed TypeScript SDK** — `looprag-sdk`, a hand-written, **zero-runtime-dependency** client over the full `/v1` surface: resource namespaces, a typed error hierarchy, retries with backoff, cursor auto-pagination, and `answers.stream()` as an `AsyncIterable`.
- **Async ingest that survives failure** — a Postgres-backed worker queue (pg-boss) with a 5-state machine and per-stage checkpoints, so a crashed ingest resumes instead of restarting.
- **Idempotent by content & key** — re-ingesting the same bytes (SHA-256) or the same `Idempotency-Key` is a no-op, not a duplicate.
- **Webhooks** — HMAC-signed delivery with exponential backoff, retries, and a dead-letter queue.
- **Hardened ingest from URLs** — SSRF protection with DNS pinning (TOCTOU-safe) on every fetch.
- **Multi-tenant workspaces** — every object is scoped to a workspace; cross-workspace access by ID returns 404 (IDOR-closed, OWASP A01). Collections are namespaces *within* a workspace.
- **Members & roles (RBAC)** — `owner` / `admin` / `member` per workspace; key and member management is gated to `owner`/`admin`, while RAG endpoints stay open to any member. API keys are stored as SHA-256 hashes and shown once at mint.
- **Two surfaces, one contract** — the same Zod schemas drive the `looprag` library and the `looprag-api` REST server, so there's no drift between them.
- **OpenAPI 3.1** — the full spec is auto-generated and served at `/v1/openapi.json`.
- **Pure TypeScript, no proprietary infra** — runs on any Postgres with the `pgvector` extension (RDS, Supabase, Neon, or a container).

## Quickstart

LoopKnowledge runs on Node ≥ 20 and any Postgres with `pgvector`. It is **pre-release and
not yet on npm** — run it from source.

```bash
# 1. Clone
git clone https://github.com/getloopscale/loop-rag.git
cd looprag
pnpm install

# 2. Start Postgres + pgvector
pnpm compose:up            # docker compose up -d pgvector (ankane/pgvector:v0.5.1)

# 3. Apply the schema (creates the vector extension + tables)
export LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5432/therag
pnpm --filter looprag run db:push

# 4. Start the API and the ingest worker (two terminals)
export OPENAI_API_KEY=sk-...        # used for embeddings + answers
# (optional) export LOOPKNOWLEDGE_API_KEY=sk-... to require Bearer auth. With no key
# set, the server boots in single-"default"-workspace dev mode — no cross-tenant
# surface exists, so there is nothing to fail-closed against.
pnpm --filter looprag-api start     # → http://localhost:8787
pnpm --filter looprag-api worker    # async document ingest
```

Now drive it end to end:

```bash
# Create a collection
curl -X POST http://localhost:8787/v1/collections \
  -H "Content-Type: application/json" \
  -d '{"name":"handbook"}'
# → { "id": "col_abc...", "name": "handbook", ... }

# Ingest a document (returns 202 — the worker processes it asynchronously)
curl -X POST http://localhost:8787/v1/documents/raw \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc...","name":"pto.md","content":"Employees accrue 2 days of PTO per month."}'

# Retrieve the most relevant chunks
curl -X POST http://localhost:8787/v1/retrievals \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc...","query":"how much PTO do I get","strategy":"hybrid","top_k":5}'

# Or get a full cited answer
curl -X POST http://localhost:8787/v1/answers \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc...","question":"How much PTO do I accrue?"}'
```

> **Tip** — Or bring the whole stack up at once with `docker compose up -d` (pgvector + api + worker).

## Behind the LoopScale platform edge (Level-2 Model B)

LoopKnowledge runs standalone (above) **and** as a graduated **Level-2 (Model B)** capability behind the
unified LoopScale edge, reachable at **`/v1/rag/*`** with per-tenant isolation: the edge's ForwardAuth
broker mints a per-request per-tenant key, so the customer key never reaches this service. Per-verb
scopes — `rag:read` / `rag:write` / `rag:delete` (+ `rag:admin` for key lifecycle) — are enforced on
every route. The end-to-end integration story (M10–M20) is in
[`ROADMAP-edge-integration.md`](./ROADMAP-edge-integration.md); the Model-B decision + the 6-invariant
closure is [ADR 0005](.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md).

## REST API

Built on [Hono](https://hono.dev) with an auto-generated [OpenAPI 3.1](https://www.openapis.org/) spec
at `GET /v1/openapi.json`. **39 endpoints** across collections, documents, chunks, elements,
retrieval, answers, webhooks, API keys, members, and analytics — plus health and spec.

<details open>
<summary><b>Collections</b> — isolated document namespaces</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/collections` | Create a collection |
| `GET` | `/v1/collections` | List collections (offset pagination) |
| `GET` | `/v1/collections/:id` | Get one |
| `PATCH` | `/v1/collections/:id` | Update |
| `DELETE` | `/v1/collections/:id` | Delete (cascades to documents, chunks, embeddings) |

</details>

<details>
<summary><b>Documents</b> — ingest, manage, and re-process sources</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/documents/raw` | Ingest raw text / Markdown / HTML |
| `POST` | `/v1/documents/url` | Ingest from a URL (SSRF-guarded, DNS-pinned) |
| `POST` | `/v1/documents` | Upload a file (multipart) |
| `GET` | `/v1/documents` | List (`?collection_id=` filter, pagination) |
| `GET` | `/v1/documents/:id` | Get one |
| `PATCH` | `/v1/documents/:id` | Update metadata / status |
| `DELETE` | `/v1/documents/:id` | Delete (cancels the job, cascades chunks) |
| `POST` | `/v1/documents/:id/retry` | Re-enqueue a failed document |
| `PUT` | `/v1/documents/:id/raw` | Replace raw content + re-ingest |
| `PUT` | `/v1/documents/:id/url` | Replace source URL + re-ingest |
| `PUT` | `/v1/documents/:id/file` | Replace file + re-ingest |
| `GET` | `/v1/documents/:id/content` | Fetch the stored raw content |
| `GET` | `/v1/documents/:id/summary` | Generate an LLM summary |

</details>

<details>
<summary><b>Chunks</b> — inspect extracted fragments</summary>

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/documents/:doc_id/chunks` | List a document's chunks (cursor pagination) |
| `GET` | `/v1/chunks/:id` | Get a single chunk |

</details>

<details>
<summary><b>Retrieval & Answers</b> — the RAG core</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/retrievals` | Search: `vector` / `keyword` / `hybrid` + metadata filters |
| `POST` | `/v1/answers` | Full RAG — retrieve + LLM generation with citations |
| `POST` | `/v1/answers/stream` | Same, streamed token-by-token over Server-Sent Events |

Both answer endpoints accept three opt-in quality flags (all default off): `rerank`
(cross-encoder rerank), `self_check` (Self-RAG groundedness → `confidence`), and
`corrective` (CRAG relevance-gate + query-rewrite). They compose.

</details>

<details>
<summary><b>Elements</b> — structured blocks extracted from documents</summary>

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/documents/:doc_id/elements` | List a document's extracted elements (cursor pagination) |
| `GET` | `/v1/elements/:id` | Get a single element |

</details>

<details>
<summary><b>Webhooks</b> — react to ingest events</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/webhook_endpoints` | Register an endpoint |
| `GET` | `/v1/webhook_endpoints` | List endpoints |
| `GET` | `/v1/webhook_endpoints/:id` | Get one |
| `PATCH` | `/v1/webhook_endpoints/:id` | Update |
| `DELETE` | `/v1/webhook_endpoints/:id` | Delete (cascades deliveries) |
| `GET` | `/v1/webhook_deliveries` | Delivery audit log (`?endpoint_id=` filter) |

Events: `collection.created/updated/deleted`, `document.created/status_changed/deleted`.
Deliveries are signed (`x-loopscale-webhook-signature: t=<unix>&s=<hmac-sha256>`), retried
with backoff, and dead-lettered after the retry budget.

</details>

<details>
<summary><b>API keys</b> — mint and revoke workspace credentials (<code>owner</code>/<code>admin</code>)</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/api_keys` | Mint a key — the raw token is returned **once**; only its SHA-256 hash is stored |
| `GET` | `/v1/api_keys` | List the workspace's keys (redacted — never the hash) |
| `DELETE` | `/v1/api_keys/:id` | Revoke a key (soft) |

Minting with an explicit `user_id` requires that user to be a member of the workspace
(else 422) and forbids minting a key that outranks the caller (else 403). A key id from
another workspace returns 404.

</details>

<details>
<summary><b>Members</b> — manage who belongs to a workspace and their role (<code>owner</code>/<code>admin</code>)</summary>

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/members` | List workspace members |
| `POST` | `/v1/members` | Add a member by email + role (creates the user if new; existing → 409) |
| `PATCH` | `/v1/members/:user_id` | Change a member's role |
| `DELETE` | `/v1/members/:user_id` | Remove a member |

A workspace always retains **at least one owner** — removing or demoting the last owner
returns 409. A member from another workspace returns 404.

</details>

<details>
<summary><b>Analytics</b> — privacy-first live query metrics (<code>owner</code>/<code>admin</code>)</summary>

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/analytics` | Live aggregate query metrics for the workspace (`?since=` ISO window, default 7d) |

Every retrieval/answer records an **aggregate, PII-free** event — **no raw query text is
ever stored** (privacy by schema shape). The endpoint returns volume, p50/p95 latency,
empty-retrieval rate, and the `confidence` distribution. Writes are fire-and-forget +
fail-soft (analytics never breaks or slows a request); set `LOOPKNOWLEDGE_ANALYTICS=off` to
disable persistence entirely.

**Retention.** Aggregates are computed live (no rollup table). The `query_events` table
grows one row per request; prune it on a schedule to bound growth, e.g.:

```sql
DELETE FROM query_events WHERE occurred_at < now() - interval '90 days';
```

</details>

**Security** — multi-tenant **workspace isolation**: every `/v1` object is scoped to the
workspace resolved from the API key, and cross-workspace access by ID returns 404
(IDOR-closed, OWASP A01). **Role-based access control** (`owner`/`admin`/`member`) gates
key and member management while leaving RAG open to any member. API keys are stored as
SHA-256 hashes (`LOOPKNOWLEDGE_API_KEY` legacy single-key still works, bridged to the `default`
workspace). Plus per-token / per-IP sliding-window rate limiting, request-size caps
(10 MB raw, 25 MB fetch), and SSRF guards on every outbound fetch. `/v1/healthz` and
`/v1/openapi.json` are auth-exempt.

## TypeScript SDK

`looprag-sdk` is a hand-written, **zero-runtime-dependency** client for the `/v1` API.
Resource namespaces mirror the REST surface, errors map to a typed hierarchy, list endpoints
auto-paginate, and `answers.stream()` is an `AsyncIterable` you can `for await` over.

```ts
import { RagClient } from 'looprag-sdk';

const loopscale = new RagClient({ apiKey: process.env.LOOPKNOWLEDGE_API_KEY, baseURL: 'http://localhost:8787' });

// Cited answer — opt into the quality flags as needed.
const answer = await loopscale.answers.create({
  collection_id: 'col_abc',
  question: 'How long do refunds take?',
  self_check: true,   // populate `confidence`
  corrective: true,   // relevance-gate + query-rewrite
});
console.log(answer.answer, answer.confidence, answer.citations);

// Stream tokens as they arrive.
for await (const delta of loopscale.answers.stream({ collection_id: 'col_abc', question: 'Refund window?' })) {
  if (delta.type === 'delta') process.stdout.write(delta.text);
}

// Auto-paginate — the cursor is handled for you.
for await (const doc of await loopscale.documents.list({ collection_id: 'col_abc' })) {
  console.log(doc.id, doc.name);
}
```

Typed errors let you branch on failure precisely — `AuthenticationError`, `NotFoundError`,
`RateLimitError`, `UnprocessableEntityError`, … all extend `RagError`. The transport is
injectable (`fetch`), retries honor `Retry-After` with backoff + jitter, and nothing but the
standard library ships in `dependencies`.

## Use it as a library

Prefer to embed RAG primitives directly in your app instead of running a server?
`looprag` ships every stage as a composable factory behind a Dependency-Inversion
interface — swap any piece (loader, chunker, embedder, retriever, reranker, LLM) without
touching the rest.

```ts
import { Pool } from 'pg';
import { createUnpdfLoader } from 'looprag/loaders';
import { createTiktokenTokenizer, createRecursiveCharacterChunker } from 'looprag/chunkers';
import { createOpenAIEmbedder } from 'looprag/embedders';
import { createVectorRetriever } from 'looprag/retrievers';
import { createOpenAILlmProvider } from 'looprag/llm-providers';
import { createAnswerPipeline } from 'looprag/pipeline';

const pool = new Pool({ connectionString: process.env.LOOPKNOWLEDGE_PG_URI });
const tokenizer = createTiktokenTokenizer();
// The OpenAI embedder reads OPENAI_API_KEY from the environment.
const embedder = createOpenAIEmbedder({ model: 'text-embedding-3-small' });

const pipeline = createAnswerPipeline({
  pool,
  loader: createUnpdfLoader(),
  chunker: createRecursiveCharacterChunker({ tokenizer, chunkSize: 512, chunkOverlap: 64 }),
  embedder,
  retriever: createVectorRetriever({ pool, embedder }),
  llmProvider: createOpenAILlmProvider({ apiKey: process.env.OPENAI_API_KEY, model: 'gpt-4o-mini' }),
});

// Retrieve the top chunks for a query…
const hits = await pipeline.query('What is our refund window?');

// …or generate a cited answer.
const answer = await pipeline.answer('What is our refund window?');
```

Each subpath is importable on its own — `looprag/loaders`, `/chunkers`,
`/embedders`, `/retrievers`, `/rerankers`, `/graders`, `/query-rewriter`,
`/llm-providers`, `/pipeline`, `/eval`, `/vectorstore`, and the Zod `/contract/*`
schemas shared with the REST API.

> The library exposes the building blocks; the REST API wires them into a managed,
> async, multi-tenant service. Pick the altitude that fits your app.

## The RAG pipeline

Every stage has multiple implementations and a stub for fast, deterministic tests.

| Stage | Implementations |
|---|---|
| **Loaders** | Plain text · Markdown (`remark`) · HTML (`rehype`) · PDF (`unpdf`) |
| **Chunkers** | Recursive-character · Heading-aware · tiktoken token counting |
| **Embedders** | OpenAI (`text-embedding-3-small` / `-large`) · deterministic stub |
| **Retrievers** | Vector (pgvector HNSW) · Keyword (Postgres FTS) · Hybrid (RRF) + Mongo-style metadata filters (`$eq $gt $gte $lt $lte $in $and`) |
| **Rerankers** | Local cross-encoder (Hugging Face transformers, opt-in) · passthrough stub |
| **Graders** | LLM groundedness + relevance grader (Self-RAG / CRAG) · deterministic stub |
| **Query rewriters** | LLM query transform for corrective re-retrieval · deterministic stub |
| **LLM providers** | OpenAI chat (streaming + non-streaming) · deterministic stub |

The stub providers mean you can run the **entire pipeline with zero external calls** in
unit tests — real OpenAI and real pgvector are reserved for integration tests.

### Scanned / image-only PDFs (`ocr_gap`)

The default PDF loader (`unpdf`) reads the **text layer**. An **image-only / scanned PDF**
has no text layer, so it would otherwise ingest as a near-empty document (just the title).
Instead of that silent false success, ingest flags such a document with
`metadata.ocr_gap = true` (a server-authoritative signal) and emits a structured
`[ingest] ocr_gap detected …` log. Detection is a chars-per-page heuristic — conservative
by default, tunable with `LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE`.

**Remediation — the docling-OCR opt-in:** to actually extract a scanned PDF's body, run an
external [`docling-serve`](https://github.com/docling-project/docling-serve) (OCR-capable),
point the API at it with `LOOPKNOWLEDGE_DOCLING_URL`, and re-ingest the document with
`ingest_mode=hi_res`. The PDF then routes to docling (which OCRs image-only pages); a docling
failure degrades fail-soft to the default path — a document is never lost.

## Architecture

A pnpm monorepo with a clean dependency direction: the API depends on the library;
the library depends on nothing outward-facing; the SDK is a standalone client that
talks to the API only over HTTP (zero runtime dependencies).

```
packages/
├── core/   looprag      — the engine (library)
│   └── src/
│       ├── contract/         Zod schemas + interfaces (the shared contract)
│       ├── domain/
│       │   ├── loaders/      txt · markdown · html · pdf
│       │   ├── chunkers/     recursive · heading-aware · tokenizer
│       │   ├── embedders/    openai · stub
│       │   ├── retrievers/   vector · keyword · hybrid · filter-composer
│       │   ├── rerankers/    local cross-encoder · stub
│       │   ├── graders/      groundedness + relevance grader (Self-RAG/CRAG) · stub
│       │   ├── query-rewriter/ corrective query transform · stub
│       │   ├── llm-providers/ openai · stub
│       │   ├── pipeline/     ingest · query · answer · answerStream (+ self_check/corrective)
│       │   └── eval/         recall@k · MRR · faithfulness Evaluator
│       └── infrastructure/
│           └── db/           Drizzle schema + migrations (pgvector)
│
├── api/    looprag-api  — the REST server
│   └── src/
│       ├── server/           Hono app · handlers · auth · rate-limit · stores
│       ├── server.ts         HTTP entrypoint (port 8787)
│       └── worker.ts         async ingest worker (pg-boss, 4-stage executor)
│
└── sdk/    looprag-sdk  — typed client (zero runtime deps)
    └── src/
        ├── client.ts         RagClient + injectable fetch transport
        ├── resources/        collections · documents · chunks · elements · …
        ├── streaming.ts      SSE → AsyncIterable<AnswerDelta>
        └── pagination.ts     CursorPage auto-pagination
```

**Design principles** — Dependency Inversion at every boundary (`createApp({ pool,
embedder, retriever, llmProvider })` accepts any implementation), a single composition
root, and one source of truth for every contract: the same Zod schema validates a
library call and an HTTP request.

**Stack** — TypeScript · [Hono](https://hono.dev) · [Zod](https://zod.dev) ·
[Drizzle ORM](https://orm.drizzle.team) · [pgvector](https://github.com/pgvector/pgvector) ·
[pg-boss](https://github.com/timgit/pg-boss) · [Vitest](https://vitest.dev).

## Comparison

How LoopKnowledge positions against direct alternatives in the RAG-engine space:

| | **LoopKnowledge** | Ragie | R2R | Morphik | LlamaCloud |
|---|---|---|---|---|---|
| Open source | ✅ Apache-2.0 | ❌ | ✅ | ✅ | ❌ |
| Self-hosted | ✅ | ❌ (managed) | ✅ | ✅ | ❌ (managed) |
| Primary language | **TypeScript** | — (closed API) | Python | Python | Python / TS SDK |
| Default vector store | Postgres + pgvector | proprietary | Postgres + pgvector | Postgres | LlamaCloud |
| REST API | ✅ | ✅ | ✅ | ✅ | ✅ |
| Cited answers | ✅ | ✅ | ✅ | ✅ | ✅ |
| Hybrid retrieval | ✅ vector + keyword + RRF | ✅ | ✅ | ✅ | ✅ |
| Streaming (SSE) | ✅ | ✅ | partial | — | ✅ |
| Webhooks + DLQ | ✅ HMAC | ✅ | — | — | callbacks |
| Multi-tenant isolation | ✅ workspace · 404 cross-tenant | ✅ partitions | ✅ collections | ✅ per-app DB | ✅ org / project |
| Role-based access control | ✅ owner / admin / member | ❌ | ✅ owner / member ¹ | partial ² | partial · admin / viewer |
| API-key auth (hashed at rest) | ✅ SHA-256 | ✅ · n/d ³ | ✅ bcrypt | ✅ JWT-URI | ✅ · n/d ³ |
| No proprietary infra | ✅ any Postgres | ❌ | ✅ | ✅ | ❌ |

<sub>Best-effort comparison from public documentation as of June 2026. LoopKnowledge is the
TypeScript-native, self-hosted choice; it tracks API parity with managed services like
Ragie while keeping your data — **and your authorization layer** — on infrastructure you
control. Multi-tenancy and RBAC are table stakes for managed APIs; the differentiator here
is having a complete `owner`/`admin`/`member` model that runs on **your** Postgres in TypeScript.
<br>¹ R2R's docs note collection permissioning "will likely evolve" (current roles: owner / member / non-member).
² Morphik markets RBAC, but the self-hosted OSS role schema is undocumented (Console is an `ee/` feature; source-available under BSL 1.1).
³ Ragie and LlamaCloud issue API keys, but their at-rest hashing algorithm is not disclosed (`n/d` = not disclosed). LoopKnowledge (SHA-256) and R2R (bcrypt) are confirmed in source.
Sources: R2R, Morphik repos + LlamaCloud/Ragie docs. Spot an error? Open a PR.</sub>

## Testing

```bash
pnpm test                  # contract + unit tests (no external services)
pnpm test:integration      # against a real ankane/pgvector:v0.5.1 container
pnpm typecheck             # strict TypeScript, zero errors
pnpm lint                  # ESLint, zero warnings
```

| Metric | Value |
|---|---|
| Tests | **1080+** across 180+ test files (core 433 · api 598 · sdk 52) |
| Integration | run against **real pgvector** (not mocked) |
| Test layers | contract (Zod) · unit · integration · dogfood (real HTTP scenarios) |
| Type safety | TypeScript `strict`, end-to-end |

Integration tests exercise the engine against a real Postgres + pgvector container, and
dogfood scenarios drive the live HTTP server — because passing unit tests prove logic,
not a working system.

## Answer quality

The biggest failure mode of production RAG is a confident answer built on thin or irrelevant
retrievals. LoopKnowledge ships two opt-in defenses as injectable pipeline stages (no graph
framework, **zero new runtime dependencies**) that compose on both `/v1/answers` and
`/v1/answers/stream`:

- **`self_check` (Self-RAG)** — after generation, an LLM grader judges whether the answer is
  *grounded* in the retrieved chunks. The verdict populates `Answer.confidence`
  (`high` grounded · `medium` after one regeneration · `low` still ungrounded), and an
  ungrounded answer is regenerated **once** before being flagged. You get a trust signal you
  can act on, not a silent hallucination.
- **`corrective` (CRAG)** — *before* generation, a relevance gate judges whether the retrieved
  chunks actually answer the question. If they don't, an LLM rewrites the query and the
  pipeline re-retrieves **once**, then generates from the improved set. Bounded (one rewrite),
  fail-soft (a grader/rewriter error keeps the original chunks — corrective never fails the
  answer), and entirely in-corpus (the web-search fallback is a deliberately deferred next step).

```bash
curl -X POST http://localhost:8787/v1/answers \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc","question":"How long do refunds take?","self_check":true,"corrective":true}'
```
```json
{ "answer": "Refunds are issued within 14 days.", "confidence": "high", "citations": [ ... ] }
```

Both default off, so existing callers are byte-identical. Whether they're *worth* their added
latency and token cost is not a matter of faith — it's measured by the evaluation harness below.

## Evaluation harness

Answer-quality features (`self_check`, `corrective`) earn their latency/cost only if they
measurably raise grounded-answer rate. The eval harness turns "feels better" into numbers:

```bash
pnpm --filter looprag eval     # scores baseline vs self_check vs corrective
```

It scores any set of pipeline configs over a gold-labeled question set, reporting:

| Metric | What it measures | Deterministic |
|---|---|---|
| **recall@k** | fraction of gold chunks retrieved in the top-k | yes |
| **MRR** | reciprocal rank of the first gold chunk | yes |
| **faithfulness** | grounded-answer rate via the `Grader` port (M0) | no (LLM-graded) |

The `runEvaluation(dataset, configs, deps)` API (`looprag/eval`) injects each config's
`retrieve` (and optional `answer`) fn — so the same harness runs deterministic stubs in CI
and live retrieve/answer fns against a real corpus. The bundled `pnpm eval` run uses **rigged
demonstration fixtures** that prove the harness detects + reports a recall difference and the
metric math is correct — it is **not** a production quality measurement (that needs the live
mode against a labeled corpus).

## Roadmap

LoopKnowledge is built milestone-by-milestone toward feature parity with managed RAG APIs.

| Area | Status |
|---|---|
| Collections + Postgres persistence | **Shipped** |
| Documents + async ingest worker | **Shipped** |
| Vector retrieval (pgvector HNSW) | **Shipped** |
| Keyword + hybrid retrieval (RRF) | **Shipped** |
| Reranking interface | **Shipped** |
| Full RAG answers + citations | **Shipped** |
| Streaming answers (SSE) | **Shipped** |
| Self-RAG groundedness self-check (`self_check` → confidence) | **Shipped** |
| CRAG corrective retrieval (relevance-gate + query-rewrite) | **Shipped** |
| Evaluation harness (recall@k · MRR · faithfulness) | **Shipped** |
| Metadata-filter parity (`$ne`/`$nin`/`$or`/`$not`, NULL-safe) | **Shipped** |
| Privacy-first query analytics (`GET /v1/analytics`) | **Shipped** |
| Webhooks (HMAC + retries + DLQ) | **Shipped** |
| Document content + summary endpoints | **Shipped** |
| API-key auth (SHA-256 hashed) + key management endpoints | **Shipped** |
| Multi-tenant workspace isolation (IDOR-closed, OWASP A01) | **Shipped** |
| Members + roles (RBAC: owner / admin / member) | **Shipped** |
| Typed TypeScript SDK (`looprag-sdk`) | **Shipped** |
| CRAG web-search fallback (Tavily) | Planned (deferred until eval evidence justifies it) |
| Human login / OIDC / session auth | Planned |
| Horizontal worker scaling | Planned |
| Additional embedders & rerankers | Planned |

## Status

> **Pre-release** (`v0.0.0-rc.38`). The engine is feature-complete for the core
> ingest → retrieve → answer flow — with multi-tenant workspaces, members, and
> role-based access control, a self-reflective + corrective answer-quality layer
> (`self_check` / `corrective`), a built-in evaluation harness, and a typed
> zero-dependency SDK — and validated against real Postgres + OpenAI. It is
> **not yet published to npm** — run from source or Docker. We don't claim it ready for
> production yet: that bar stays unchecked until backed by sustained real-world usage evidence.

## Contributing

```bash
git clone https://github.com/getloopscale/loop-rag.git
cd looprag
pnpm install
pnpm compose:up            # start pgvector
pnpm test
```

Issues, PRs, and feedback are all welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for
the development workflow and the note on pgvector index DDL.

## License

[Apache-2.0](./LICENSE) — Copyright 2026 [getloopscale.com](https://getloopscale.com). See [NOTICE](./NOTICE) for third-party attributions.

<div align="center">

**If LoopKnowledge is useful to you, [give it a ⭐](https://github.com/getloopscale/loop-rag) — it's the signal that keeps the project moving.**

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.getloopscale.com/)
[![X](https://img.shields.io/badge/X-@getloopscale-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/getloopscale)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-getloopscale-0A66C2?style=flat-square&logo=linkedin&logoColor=white)](https://linkedin.com/company/getloopscale)

**Part of [LoopScale](https://getloopscale.com) — the open platform for AI agents.**

</div>
