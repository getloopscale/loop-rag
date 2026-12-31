<div align="center">

<img src="./assets/banner.svg" alt="LoopKnowledge: the RAG engine for TypeScript" width="840" />

**Drop documents in. Get cited answers out.**

Ingest anything — text, PDF, Office, spreadsheets, images, audio, video — then retrieve and answer
with citations back to the exact source chunk. One TypeScript SDK, one REST API, one MCP server.
Runs on **your** Postgres, **your** LLM key. No proprietary vector database.

[![License](https://img.shields.io/badge/license-proprietary-C4E34F?style=flat-square)](./LICENSE) [![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org) [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org) [![Postgres](https://img.shields.io/badge/Postgres-pgvector-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector) [![Status](https://img.shields.io/badge/status-pre--release-orange?style=flat-square)](#status)

[![Tests](https://img.shields.io/badge/tests-2%2C834%20passing-brightgreen?style=flat-square)](#testing) [![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white)](#rest-api) [![MCP](https://img.shields.io/badge/MCP-9%20tools-FF6B35?style=flat-square)](#mcp-server) [![Connectors](https://img.shields.io/badge/connectors-12-C4E34F?style=flat-square)](#connectors)

**Part of [LoopScale](https://getloopscale.com) — the open platform for AI agents.** [Learn more →](https://getloopscale.com)

</div>

---

## Contents

**Start here** — [Why](#why-looprag) · [Requirements](#requirements) · [Quickstart](#quickstart) · [Database roles and migrations](#database-roles-and-migrations) · [Features](#features)

**Use it** — [REST API](#rest-api) · [SDK](#typescript-sdk) · [MCP](#mcp-server) · [Library](#use-it-as-a-library) · [Connectors](#connectors)

**Understand it** — [Pipeline](#the-rag-pipeline) · [Ingesting anything](#ingesting-anything) · [Answer quality](#answer-quality) · [Open Wiki](#open-wiki-okf) · [Architecture](#architecture)

**Decide** — [Evaluation](#evaluation) · [Testing](#testing) · [Comparison](#comparison) · [Roadmap](#roadmap) · [Status](#status) · [Contributing](#contributing) · [License](#license)

---

## Why LoopRag?

Building retrieval-augmented generation in-house means stitching together a loader, a chunker, an
embedder, a vector store, a retriever, a reranker, an LLM client, an async ingest queue,
idempotency, webhooks, and citation tracking — and then keeping all of it correct. Managed RAG APIs
solve that, but they take your data, lock you to their stack, and bill per call.

**LoopRag gives you the whole pipeline as code you own.** Point it at a Postgres database, give it
an OpenAI key, and you have a RAG service — the same shape you'd pay a SaaS for — running on your
own infrastructure.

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

## Requirements

| | |
|---|---|
| **Node** | ≥ 22 (the API package; the `core` library alone runs on ≥ 20) |
| **Postgres** | any instance with the `vector` extension — RDS, Supabase, Neon, or the bundled container |
| **LLM key** | `OPENAI_API_KEY` for embeddings + generation (Anthropic and Cohere are optional alternatives) |
| **Models of an answer** | `LOOPRAG_CHOICE_MODEL` chooses the passages and `LOOPRAG_ANSWER_MODEL` writes the answer. Both are the default model of the provider when absent. |
| **pnpm** | 10.34.4 (pinned via `packageManager`) |
| **Optional** | `ffmpeg` on `PATH` for the frames of a video (the image does not have it, and `audio_only` does not need it) · a `docling-serve` instance for high-fidelity OCR |

Every AI provider is an **optional** dependency, loaded only when you actually use it. An install
that never touches Cohere never loads `cohere-ai`.

## Quickstart

LoopRag is **pre-release and not yet published to npm** — run it from source.

```bash
# 1. Clone
git clone https://github.com/getloopscale/loop-rag.git
cd looprag
pnpm install

# 2. Start Postgres + pgvector (the official pgvector image)
pnpm compose:up

# 3. Apply the schema as the owner (tracked: safe to re-run, a no-op when current).
#    The compose volume already holds the rag_app and rag_worker roles
#    (dev/postgres-roles.sql); migrate grants them.
LOOPRAG_MIGRATE_PG_URI=postgresql://looprag:looprag@localhost:5432/looprag \
  pnpm --filter looprag-api run migrate

# 4. Start the API and the ingest worker (two terminals). Each refuses to boot as a
#    superuser: the API runs as rag_app, the worker as rag_worker.
export OPENAI_API_KEY=sk-...        # embeddings + answers
# (optional) export LOOPRAG_API_KEY=sk-... to require Bearer auth. With no key set,
# the server boots in single-"default"-workspace dev mode.
LOOPRAG_PG_URI=postgresql://rag_app:rag_app@localhost:5432/looprag \
  pnpm --filter looprag-api start     # → http://localhost:8787
LOOPRAG_PG_URI=postgresql://rag_worker:rag_worker@localhost:5432/looprag \
  pnpm --filter looprag-api worker    # async document ingest
```

Now drive it end to end:

```bash
# Create a collection
curl -X POST http://localhost:8787/v1/collections \
  -H "Content-Type: application/json" -d '{"name":"handbook"}'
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

> **Tip** — `docker compose up -d` brings the whole stack (database + api + worker) up at once.

## Database roles and migrations

A deployment uses three database roles, and each process checks its own at boot:

| Role | Who connects | Env var | Must be |
|---|---|---|---|
| schema owner (e.g. `looprag`) | the `migrate` command | `LOOPRAG_MIGRATE_PG_URI` | owner of the database; no request is ever served through it |
| `rag_app` | the API server | `LOOPRAG_PG_URI` | `NOSUPERUSER NOBYPASSRLS` — the server refuses a superuser or BYPASSRLS role |
| `rag_worker` | the ingest worker | `LOOPRAG_PG_URI` (of the worker) | `NOSUPERUSER NOBYPASSRLS`, a member of `rag_worker` — the worker refuses anything else |

The platform creates `rag_app` and `rag_worker` (with `LOGIN` and their own passwords);
the migrate command never creates roles. It grants them, on every run, DML on the
`public` and `pgboss` schemas and the worker's cross-workspace policies — so a role
created after the first migration is completed by the next run.

Run the migrate command before the server and the worker on every deploy, for example
as a Kubernetes init container of the published image:

```
workingDir: /app/packages/api
command:    ["node_modules/.bin/tsx", "src/migrate.ts"]
env:        LOOPRAG_MIGRATE_PG_URI=<owner connection string>
```

It records applied migrations in `drizzle.__drizzle_migrations`, applies each pending one
in its own transaction under a Postgres advisory lock (so replicas starting together
cannot race), installs pg-boss's schema and the application queues, and exits 0 without
changing anything when the database is current. A failure exits 1 and names the
migration. Without `LOOPRAG_MIGRATE_PG_URI` it falls back to `LOOPRAG_PG_URI`.

A database migrated before this command existed has the schema and no ledger; the
command refuses to touch it. Adopt it once, naming the last migration it received:

```
node_modules/.bin/tsx src/migrate.ts --baseline 0028_default_collection_per_workspace
```

## Features

- **End-to-end pipeline** — `ingest → parse → chunk → embed → store → retrieve → answer`, every stage swappable behind an interface.
- **Ingest almost anything** — text, Markdown, HTML, PDF, DOCX/PPTX/XLSX, CSV, images (OCR), audio (transcription), and video (frames + transcript). See [Ingesting anything](#ingesting-anything).
- **Three retrieval strategies** — dense **vector** (pgvector HNSW cosine), lexical **keyword** (Postgres full-text search), and **hybrid** (Reciprocal Rank Fusion), with Mongo-style metadata filters.
- **Citations by default** — every answer maps back to the exact chunks it used. No black-box generation.
- **Streaming answers** — token-by-token over Server-Sent Events.
- **Self-reflective answers (Self-RAG)** — opt-in `self_check` grades groundedness, populates `confidence`, and regenerates once when ungrounded.
- **Corrective retrieval (CRAG)** — opt-in `corrective` gates chunk relevance, rewrites the query, and re-retrieves once — with an optional web-search fallback.
- **12 data-source connectors** — Google Drive, Dropbox, Gmail, Box, Zendesk, Salesforce, Microsoft 365, Notion, GitHub, S3, Slack, and a web crawler.
- **Open Wiki (OKF)** — a deterministic, zero-LLM producer that turns an extracted entity graph into cross-linked knowledge pages, which then feed retrieval back. See [Open Wiki](#open-wiki-okf).
- **Async ingest that survives failure** — a Postgres-backed worker queue (pg-boss) with a state machine and per-stage checkpoints, so a crashed ingest resumes instead of restarting.
- **Idempotent by file & key**: sending the same text with the same name, the same `external_id` or the same `Idempotency-Key` again is a no-op. The same text under another name is a document of its own, embedded once, and a citation lists the other places in `also_in`.
- **Caching** — an embedding cache and a semantic answer cache (`LOOPRAG_SEMANTIC_CACHE=on`), both behind a swappable port.
- **Resilience primitives** — per-workspace circuit breakers and timeouts around every external provider.
- **Webhooks** — HMAC-signed delivery with exponential backoff, retries, and a dead-letter queue.
- **Hardened ingest from URLs** — SSRF protection with DNS pinning (TOCTOU-safe) on every outbound fetch.
- **Multi-tenant workspaces** — every object is workspace-scoped; cross-workspace access by ID returns 404 (IDOR-closed, OWASP A01).
- **Members & roles (RBAC)** — `owner` / `admin` / `member`. API keys are stored as SHA-256 hashes and shown once at mint.
- **Privacy-first analytics** — aggregate query metrics with **no raw query text ever stored**.
- **One contract, four surfaces** — the same Zod schemas drive the library, the REST server, the SDK, and the MCP server, so they cannot drift.
- **OpenAPI 3.1** — auto-generated and served at `/v1/openapi.json`.

## The RAG pipeline

Every stage has multiple implementations plus a deterministic stub, so the **entire pipeline runs
with zero external calls** in unit tests.

| Stage | Implementations |
|---|---|
| **Loaders** | Text · Markdown (`remark`) · HTML (`rehype`) · PDF (`unpdf`) · Office `docx/pptx/xlsx` (`officeparser`) · CSV (`papaparse`) · Images (OCR with PP-OCRv6, or `tesseract.js`) · Audio (Whisper) · Video (`ffmpeg` frames + Whisper) · Docling (opt-in, high fidelity) |
| **Chunkers** | Recursive-character · Heading-aware · tiktoken token counting |
| **Embedders** | OpenAI (`text-embedding-3-small` / `-large`) · Cohere · caching wrapper · deterministic stub |
| **Retrievers** | Vector (pgvector HNSW) · Keyword (Postgres FTS) · Hybrid (RRF) + metadata filters (`$eq $ne $gt $gte $lt $lte $in $nin $and $or $not`, NULL-safe) |
| **Rerankers** | Local cross-encoder (Hugging Face transformers, opt-in) · passthrough stub |
| **Graders** | LLM groundedness + relevance grader (Self-RAG / CRAG) · deterministic stub |
| **Query rewriters** | LLM query transform for corrective re-retrieval · deterministic stub |
| **Web search** | Tavily (CRAG fallback, opt-in) · deterministic stub |
| **Transcription** | OpenAI (`gpt-transcribe`) · deterministic stub |
| **LLM providers** | OpenAI chat · Anthropic · deterministic stub (all streaming + non-streaming) |

## Ingesting anything

A document is not always text. LoopRag turns each format into searchable chunks tagged with a
`content_type`, so you can filter retrieval by modality.

| You upload | What gets indexed | `content_type` |
|---|---|---|
| `.txt` `.md` `.html` | Parsed text, structure preserved | `text` |
| `.pdf` | Text layer plus reconstructed **tables** (guarded by a false-positive oracle); in `hi_res`, embedded images are OCR'd too | `text`, `table`, `image` |
| `.docx` `.pptx` `.xlsx` | Text, with footnotes, headers, footers, comments and the notes of the speaker. **Hidden sheets and slides are indexed**, marked as hidden. A row of a sheet has the name of each column (`Product: Pen \| Price: 1.5`), and its passages have the name of the sheet. In `hi_res`, **tables** are passages of their own, with the raw matrix in metadata, and those of Word and PowerPoint are markdown grids; up to 50 embedded pictures are read with OCR, where they are in the document | `text`, `table`, `image` |
| `.csv` | Rows rendered readable | `text` |
| `.png` `.jpg` | OCR'd text (PP-OCRv6, or `tesseract.js`) | `image` |
| audio | Transcript | `audio` |
| `.mp4` `.webm` `.ogg` `.mov` | Audio transcript **and** sampled key-frames OCR'd — pick tracks with `video_mode` (`audio_only` / `video_only` / `audio_video`) | `video` |

**Ingest tiers.** A per-document `ingest_mode` exposes the speed/quality tradeoff: `fast` (default)
is light text-only extraction; `hi_res` runs table + image extraction. An unknown mode is rejected
with `422 invalid_ingest_mode`. Audio and video are unaffected by the tier — transcription is
governed by `video_mode` instead.

### Scanned / image-only PDFs (`ocr_gap`)

A page with next to no text and a picture over most of it is a scan, and the service reads it with
OCR, in English, Portuguese and Spanish, also when the other pages have text. A PDF with next to no
text at all has every picture read.

The PP-OCRv6 models come with the image and read photos, pages on their side and columns, with no
network. A page on its side is turned before it is read. The log has the engine and the confidence of each
picture. What the models are not sure of is left out, because most of it would be words that the page does
not have. They were measured in English, Spanish and Portuguese, and also know the letters of the other
languages of Western Europe, Chinese and Japanese. They do not read Cyrillic, Arabic or Hebrew.

When a scanned page gives no text, or comes after the first 50 pictures, the document gets
`metadata.ocr_gap = true`: a part of it could not be read. Only the server sets it, and the log
has a line that starts with `[ingest] ocr_gap detected`.

"Next to no text" is fewer than 300 characters in the page. For the whole PDF it is the average, and
`LOOPRAG_OCR_GAP_CHARS_PER_PAGE` changes it.

The worker reads these files, and so do the pictures and every PDF or Office file sent with
`ingest_mode=hi_res`. The upload answers at once with the status `pending`, and the document is `ready`
when its text is there. When no text is found, it is `failed`, with the reason in `failure`.

| Variable | Value |
| --- | --- |
| `LOOPRAG_CONNECTOR_AUTHORS` | `off` does not keep who wrote each item of a connector. The next run removes the names of what it lists. On when absent. |
| `LOOPRAG_OCR_ENGINES` | How many pictures a process reads at the same time. 1 when absent. Each one takes a processor. A process with one of them took up to 1.1 GB on our pages, so give the worker 2 GB. |
| `LOOPRAG_OCR_MODELS` | The folder with the PP-OCRv6 models. The image sets it. When it is empty, Tesseract reads the pictures. Outside the image, `scripts/download-ocr-models.sh <folder>` downloads them. |
| `LOOPRAG_OCR_PICTURE_SECONDS` | How long one picture may take. 120 when absent. A page that takes longer is left out, and the document gets `ocr_gap`. |

For long or difficult scans, run an external
[`docling-serve`](https://github.com/docling-project/docling-serve) and set `LOOPRAG_DOCLING_URL`. It then
reads the scans, and every PDF sent with `ingest_mode=hi_res`. When it fails, the built-in OCR takes over.

> **Note** — `POST /v1/documents/url` cannot run this detection (it fetches content as text and
> never holds the raw bytes), so it rejects binary documents with a typed
> `422 binary_document_unsupported` that points you at the multipart route instead of pretending
> to succeed.

### Keeping the uploaded files

LoopRag stores the text of a file and drops the file. One that needs OCR waits in the database until the worker has read it. To keep the files, give the server and the worker a bucket that speaks the S3 protocol:

| Variable | Value |
| --- | --- |
| `LOOPRAG_ORIGINALS_S3_BUCKET` | The bucket. Without it no file is kept. |
| `LOOPRAG_ORIGINALS_S3_REGION` | `us-east-1` when absent. |
| `LOOPRAG_ORIGINALS_S3_ENDPOINT` | The address of a storage other than AWS. The people who download the files have to reach it. |
| `LOOPRAG_ORIGINALS_S3_ACCESS_KEY_ID`, `LOOPRAG_ORIGINALS_S3_SECRET_ACCESS_KEY` | Without them the AWS SDK looks for the credentials of the machine, such as an IAM role. |

`GET /v1/documents/{id}/original` returns an address that downloads the file for five minutes. `POST /v1/documents/{id}/reprocess` reads the text again from the file, for example after an update that reads PDFs better. The worker removes a file up to about ten minutes after its document is gone for good.

The files that a connector brings are not kept: they are still where the connector found them.

### Limits of a workspace

A workspace has no limit until you set one. These give the same limit to every workspace, on the server and on the worker:

| Variable | What it limits |
| --- | --- |
| `LOOPRAG_MAX_DOCUMENTS` | Documents and wiki pages outside the trash. |
| `LOOPRAG_MAX_STORED_BYTES` | Bytes of the texts, with every version of the pages, and of the uploaded files. The trash counts. |
| `LOOPRAG_MAX_QUESTIONS_PER_MONTH` | Requests to `/v1/answers` and `/v1/answers/stream` since the start of the month in UTC, the ones that fail too. |

`PUT /v1/admin/workspaces/{id}/limits`, with a `rag:platform-admin` key, gives one workspace its own: `{ "documents": 5000, "stored_bytes": null }`. `null` goes back to the variable, and a limit that is left out stays as it is.

At a limit the API answers `403` with `error: "quota_exceeded"`, the limit and the use, and stores nothing. Reading, searching and deleting go on. `GET /v1/usage` shows the use and the limits of the caller's workspace.

### Metrics

Set `LOOPRAG_METRICS_PORT` on the server and on the worker, and each serves `GET /metrics` in the Prometheus format on that port. Keep the port inside your network: it has no key, and the worker names workspaces there.

| Metric | What it tells |
| --- | --- |
| `looprag_http_request_duration_seconds` | Time and count of the requests by method, route and class of status. From the server. |
| `looprag_queue_jobs_waiting` | Jobs that no worker has taken, by queue. |
| `looprag_queue_oldest_job_age_seconds` | Age of the oldest of them. When it only grows, the workers are falling behind. |
| `looprag_heaviest_workspaces_documents`, `_stored_bytes`, `_questions_per_month` | The ten workspaces that use the most. From the worker. |
| `looprag_database_up` | `0` when the last reading of the database failed. |

Every process reports the same queues, so take the `max` of them and not the `sum`. The p95 of each route is:

```promql
histogram_quantile(0.95, sum by (le, route) (rate(looprag_http_request_duration_seconds_bucket[5m])))
```

## REST API

Built on [Hono](https://hono.dev) with an auto-generated [OpenAPI 3.1](https://www.openapis.org/)
spec at `GET /v1/openapi.json`. **72 routes** under `/v1`, plus `/v1/healthz` and `/v1/version`.

<details open>
<summary><b>Collections</b> — isolated document namespaces</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/collections` | Create a collection |
| `GET` | `/v1/collections` | List collections |
| `GET` | `/v1/collections/:id` | Get one |
| `PATCH` | `/v1/collections/:id` | Update |
| `DELETE` | `/v1/collections/:id` | Delete (cascades to documents, chunks, embeddings) |
| `GET` | `/v1/collections/:id/graph` | Entity graph for visualization (top-N by degree) |

</details>

<details>
<summary><b>Documents</b> — ingest, manage, and re-process sources</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/documents/raw` | Ingest raw text / Markdown / HTML |
| `POST` | `/v1/documents/url` | Ingest from a URL (SSRF-guarded, DNS-pinned) |
| `POST` | `/v1/documents` | Upload a file (multipart) |
| `GET` | `/v1/documents` | List (`?collection_id=`, pagination) |
| `GET` | `/v1/documents/:id` | Get one |
| `PATCH` | `/v1/documents/:id` | Update metadata |
| `DELETE` | `/v1/documents/:id` | Delete (cancels the job, cascades chunks) |
| `POST` | `/v1/documents/:id/retry` | Re-enqueue a failed document |
| `GET` | `/v1/documents/:id/original` | An address to download the uploaded file, when files are kept |
| `POST` | `/v1/documents/:id/reprocess` | Read the text again from the uploaded file and index it |
| `PUT` | `/v1/documents/:id/raw` · `/url` · `/file` | Replace the source and re-ingest |
| `GET` | `/v1/documents/:id/content` | Fetch the stored raw content |
| `GET` | `/v1/documents/:id/summary` | Generate an LLM summary |

</details>

<details>
<summary><b>Retrieval &amp; Answers</b> — the RAG core</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/retrievals` | Search: `vector` / `keyword` / `hybrid` + metadata filters |
| `POST` | `/v1/search` | Documents of every collection by name and words, with no model call |
| `POST` | `/v1/answers` | Full RAG — retrieve + generate, with citations |
| `POST` | `/v1/answers/stream` | Same, streamed token-by-token over SSE |

Both answer endpoints accept three opt-in quality flags (all default off): `rerank`, `self_check`,
and `corrective`. They compose.

A question searches one collection (`collection_id`), several (`collection_ids`) or, with neither, every
one of the workspace. `previous_turns` has the questions and answers before it, so that "and in Lisbon?"
is understood. The answer returns what was searched in `searched_question`.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/questions/unanswered` | What the documents did not answer, and how many people asked |
| `GET` | `/v1/questions/rated` | Answers that a reader rated |
| `POST` | `/v1/answers/{id}/feedback` | Say whether an answer helped |
| `GET` `PUT` | `/v1/questions/settings` | For how many days questions are kept. 0, the default, keeps none |

</details>

<details>
<summary><b>Chunks &amp; Elements</b> — inspect what was extracted</summary>

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/v1/documents/:doc_id/chunks` | List a document's chunks (cursor pagination) |
| `GET` | `/v1/chunks/:id` · `PATCH` | Get / update a single chunk |
| `GET` | `/v1/documents/:doc_id/elements` | List extracted structural elements |
| `GET` | `/v1/elements/:id` | Get a single element |

</details>

<details>
<summary><b>Connectors</b> — 12 external data sources</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/v1/connectors/{provider}/connect` | Connect a source — `google-drive`, `dropbox`, `gmail`, `box`, `zendesk`, `salesforce`, `microsoft-365`, `notion`, `github`, `s3`, `slack`, `web` |
| `GET` | `/v1/connectors` · `/:id` | List / get connections |
| `GET` | `/v1/connectors/:id/readers` | Who reads each file, when the connection keeps the readers of the source |
| `POST` | `/v1/connectors/:id/sync` | Trigger an incremental sync |
| `DELETE` | `/v1/connectors/:id` | Disconnect |

Credentials are encrypted and vaulted server-side, and never echoed back.

</details>

<details>
<summary><b>Open Wiki</b> — knowledge pages that feed retrieval</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` `GET` | `/v1/wiki/pages` | Create / list wiki pages (a page is a `source_type='wiki'` document) |
| `GET` `PUT` | `/v1/wiki/pages/:id` | Get / replace a page |
| `POST` | `/v1/wiki/agent/run` | Run the deterministic OKF producer over a collection |
| `GET` | `/v1/wiki/drift` | Pages that drifted from their sources |
| `GET` | `/v1/wiki/index` · `/log` · `/bundle` | OKF index, change log, and full bundle export |

</details>

<details>
<summary><b>Webhooks</b> — react to ingest events</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` `GET` | `/v1/webhook_endpoints` | Register / list endpoints |
| `GET` `PATCH` `DELETE` | `/v1/webhook_endpoints/:id` | Manage one |
| `GET` | `/v1/webhook_deliveries` | Delivery audit log |

Events: `collection.created/updated/deleted`, `document.created/status_changed/deleted`. Deliveries
are signed (`x-loopscale-webhook-signature: t=<unix>&s=<hmac-sha256>`), retried with backoff, and
dead-lettered after the retry budget.

</details>

<details>
<summary><b>Keys, members &amp; analytics</b> — workspace administration</summary>

| Method | Endpoint | Description |
|---|---|---|
| `POST` `GET` `DELETE` | `/v1/api_keys` · `/:id` | Mint (returned **once**), list (redacted), revoke |
| `GET` `POST` | `/v1/members` | List / add members by email + role |
| `PATCH` `DELETE` | `/v1/members/:user_id` | Change role / remove |
| `POST` `GET` `DELETE` | `/v1/admin/keys` · `/:id` · `/:id/rotate` | Platform-edge key lifecycle |
| `GET` | `/v1/analytics` | Aggregate query metrics (`?since=`, default 7d) |
| `GET` | `/v1/usage` | What the workspace stores and asks, and its limits |
| `PUT` | `/v1/admin/workspaces/:id/limits` | Set the limits of a workspace |

A workspace always retains **at least one owner** — removing or demoting the last one returns 409.
Analytics stores **no raw query text**: it returns volume, p50/p95 latency, empty-retrieval rate,
and the `confidence` distribution. Writes are fire-and-forget and fail-soft; set
`LOOPRAG_ANALYTICS=off` to disable persistence entirely.

</details>

**Security** — every `/v1` object is scoped to the workspace resolved from the API key, and
cross-workspace access by ID returns 404 (IDOR-closed, OWASP A01). RBAC gates key and member
management while leaving RAG open to any member. Keys are stored as SHA-256 hashes. Plus per-token
/ per-IP sliding-window rate limiting, request-size caps (10 MB raw, 25 MB fetch), and SSRF guards
on every outbound fetch. `/v1/healthz` and `/v1/openapi.json` are auth-exempt.

## TypeScript SDK

`looprag` is a hand-written client for the `/v1` API. Resource namespaces mirror the REST
surface, errors map to a typed hierarchy, list endpoints auto-paginate, and `answers.stream()` is
an `AsyncIterable` you can `for await` over.

```ts
import { RagClient } from 'looprag';

const loopscale = new RagClient({ apiKey: process.env.LOOPRAG_API_KEY, baseURL: 'http://localhost:8787' });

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
`RateLimitError`, `UnprocessableEntityError`, … all extend `RagError`. The transport is injectable
(`fetch`) and retries honor `Retry-After` with backoff + jitter.

**Nothing third-party runs at runtime.** The only declared dependency is `looprag`, consumed
exclusively through `import type` for the shared contract — it disappears at compile time.

## MCP server

`looprag-mcp` is a stdio [Model Context Protocol](https://modelcontextprotocol.io) server that
exposes the RAG journeys as tools any MCP host (Claude Code, Claude Desktop, Cursor) can call —
so an agent can ingest documents and ask questions about them end to end.

| Tool | What it does |
|---|---|
| `create_collection` · `list_collections` | Manage collections |
| `ingest_document` | Ingest raw content **or** a URL |
| `retrieve` | Fetch relevant chunks (strategy, `top_k`, filters) |
| `ask` | Grounded answer with **citations** and a **confidence** verdict |
| `connect_source` · `sync_source` · `list_sources` | Drive the 12 connectors |
| `get_analytics` | Workspace usage metrics |

It is a thin adapter over the SDK. Credentials come from the environment — never as tool
arguments, never logged. Over streamable HTTP the server image runs it as an OAuth 2.1 resource
server (`src/mcp.ts`) that accepts platform access tokens only. Setup lives in
[`packages/mcp/README.md`](./packages/mcp/README.md).

## Use it as a library

Prefer to embed RAG primitives directly instead of running a server? `looprag` ships every
stage as a composable factory behind a Dependency-Inversion interface — swap any piece without
touching the rest.

```ts
import { Pool } from 'pg';
import { createUnpdfLoader } from 'looprag-core/loaders';
import { createTiktokenTokenizer, createRecursiveCharacterChunker } from 'looprag-core/chunkers';
import { createOpenAIEmbedder } from 'looprag-core/embedders';
import { createVectorRetriever } from 'looprag-core/retrievers';
import { createOpenAILlmProvider } from 'looprag-core/llm-providers';
import { createAnswerPipeline } from 'looprag-core/pipeline';

const pool = new Pool({ connectionString: process.env.LOOPRAG_PG_URI });
const tokenizer = createTiktokenTokenizer();
const embedder = createOpenAIEmbedder({ model: 'text-embedding-3-small' });

const pipeline = createAnswerPipeline({
  pool,
  loader: createUnpdfLoader(),
  chunker: createRecursiveCharacterChunker({ tokenizer, chunkSize: 512, chunkOverlap: 64 }),
  embedder,
  retriever: createVectorRetriever({ pool, embedder }),
  llmProvider: createOpenAILlmProvider({ apiKey: process.env.OPENAI_API_KEY, model: 'gpt-6-luna' }),
});

const hits = await pipeline.query('What is our refund window?');
const answer = await pipeline.answer('What is our refund window?');
```

Each subpath imports on its own — `/loaders`, `/chunkers`, `/embedders`, `/retrievers`,
`/rerankers`, `/graders`, `/query-rewriter`, `/llm-providers`, `/web-search`, `/transcription`,
`/frame-sampling`, `/caches`, `/resilience`, `/connectors`, `/elements`, `/vectorstore`,
`/pipeline`, `/eval`, and the Zod `/contract/*` schemas shared with the REST API.

> The library exposes the building blocks; the REST API wires them into a managed, async,
> multi-tenant service. Pick the altitude that fits your app.

## Connectors

Connect an external source once, then sync it incrementally. Twelve providers ship today:

`google-drive` · `dropbox` · `gmail` · `box` · `zendesk` · `salesforce` · `microsoft-365` ·
`notion` · `github` · `s3` · `slack` · `web` (crawler)

A scanned PDF that a connector brings is read with OCR, as in a direct upload.

A document of a connector has these fields in its `metadata`, each one when the source tells it. The names
are the same for every source, and times are in UTC:

| Field | What it has |
|---|---|
| `connector` | The source, such as `slack` |
| `source_url` | The address where a person opens the item |
| `source_path` | The folder, channel, space, project or repository |
| `source_author` | Who wrote it |
| `source_created_at`, `source_modified_at` | When, such as `2026-12-29T14:00:00.000Z` |
| `source_state` | The state in the source, such as `Done` or `draft` |

A search can filter by them: `{"connector": "slack", "source_modified_at": {"$gte": "2026-12-01"}}`. The
name of an author is personal data. It goes away with the document, and `LOOPRAG_CONNECTOR_AUTHORS=off`
does not keep it. Slack needs the scope `users:read` to tell the names.

Everybody in the workspace finds what a connection brings. A Google Drive connection can keep the readers
of Drive instead, with `"readable_by": "source"` when you connect it:

- The request says who asks with `X-LoopScale-User-Email`, a verified address. It counts only from a
  credential with the scope `rag:act-for-user`. Without it, no file of the connection is found.
- Every run reads who may read each file, so an access that ends in Drive ends here in about an hour. When
  Drive cannot be reached for 23 hours, nobody finds the files until it answers again.
- Drive does not say who is in a Google group, and a file open to whoever has its link is not in the search
  of Drive. Those readers do not find the file here. `GET /v1/connectors/:id/readers?email=` says why.
- Everybody in the workspace can still see how many files the connection brought, and a webhook of the
  workspace gets their ids. Neither has a name or a text.

## Answer quality

The biggest failure mode of production RAG is a confident answer built on thin or irrelevant
retrievals. LoopRag ships two opt-in defenses as injectable pipeline stages that compose on both
`/v1/answers` and `/v1/answers/stream`:

- **`self_check` (Self-RAG)** — after generation, an LLM grader judges whether the answer is
  *grounded* in the retrieved chunks. The verdict populates `Answer.confidence` (`high` grounded ·
  `medium` after one regeneration · `low` still ungrounded), and an ungrounded answer is
  regenerated **once** before being flagged. A trust signal you can act on, not a silent
  hallucination.
- **`corrective` (CRAG)** — *before* generation, a relevance gate judges whether the retrieved
  chunks actually answer the question. If they don't, an LLM rewrites the query and the pipeline
  re-retrieves **once**, then generates from the improved set. Bounded, and fail-soft: a grader or
  rewriter error keeps the original chunks — corrective never fails the answer. An optional Tavily
  web-search fallback extends it beyond the corpus.

```bash
curl -X POST http://localhost:8787/v1/answers \
  -H "Content-Type: application/json" \
  -d '{"collection_id":"col_abc","question":"How long do refunds take?","self_check":true,"corrective":true}'
```
```json
{ "answer": "Refunds are issued within 14 days.", "confidence": "high", "citations": [ ... ] }
```

When the documents have no answer to the question, `outcome` is `no_evidence` instead of `answered`.
`answer` then says so in the language of the question (English, Portuguese or Spanish, and English for
any other), and `retrieved_chunks` has the closest passages. If the search finds nothing, no model is
called.

Before it answers, the model chooses the passages it needs out of the `top_k` that the search found.
When they do not answer the whole question, it asks for up to three further searches, twice at most. For a list, a count or a total it reads up to 50 passages in one search, so a group with more than that can still get a partial answer. The further searches also match words, so that a number or a
code is found, unless the request has `recency_bias` or `max_chunks_per_document`.
The answer also reads the three passages before each chosen one and the three after it, in the same document.
`retrieved_chunks` has the passages it chose, and then the ones next to them with a `score` of 0.

`self_check` and `corrective` default to off. Whether they're *worth* their latency and
token cost is measured, not asserted — see [Evaluation](#evaluation).

## Open Wiki (OKF)

Retrieval gets better when the corpus has connective tissue. The Open Wiki turns an extracted
entity graph into cross-linked **[Open Knowledge Format](https://openknowledgeformat.org) concept
pages**: each top-N entity becomes a page, each co-occurrence becomes a `[[wikilink]]`, and the
link stage feeds those links back into the graph. The wiki grows itself *and* enriches retrieval.

Deliberate constraints:

- **Deterministic** — no LLM in the loop, so it cannot freeze a hallucination into a page.
- **Bounded** — top-N entities by mention count, a fixed-policy run rather than open-ended.
- **Injection-safe** — entity text is treated as data; wikilink and markdown metacharacters are
  stripped so a hostile entity name cannot forge a link or break out of its fence.
- **No dangling links** — a concept only links to other concepts drafted in the same run.

Pages are ordinary documents (`source_type='wiki'`), so they inherit ingest, retrieval, and Ask for
free. `GET /v1/wiki/drift` reports pages whose sources moved underneath them.

## Architecture

A pnpm monorepo with a clean dependency direction: the API depends on the library; the library
depends on nothing outward-facing; the SDK and MCP server talk to the API over HTTP only.

```
packages/
├── core/  looprag      — the engine (library)
│   └── src/
│       ├── contract/         Zod schemas + interfaces (the shared contract)
│       ├── domain/
│       │   ├── loaders/       text · md · html · pdf · office · csv · ocr · audio · video · docling
│       │   ├── chunkers/      recursive · heading-aware · tokenizer
│       │   ├── embedders/     openai · cohere · caching · stub
│       │   ├── retrievers/    vector · keyword · hybrid · filter-composer
│       │   ├── rerankers/     local cross-encoder · stub
│       │   ├── graders/       groundedness + relevance (Self-RAG / CRAG) · stub
│       │   ├── query-rewriter/ corrective query transform · stub
│       │   ├── web-search/    tavily · stub
│       │   ├── transcription/ whisper · stub
│       │   ├── frame-sampling/ ffmpeg key-frames
│       │   ├── llm-providers/ openai · anthropic · stub
│       │   ├── caches/        semantic cache · answer cache · memory · noop
│       │   ├── resilience/    circuit breaker · timeout · failure classification
│       │   ├── extraction/    entity-graph extractor (zero-LLM heuristic)
│       │   ├── wiki/          OKF producer · frontmatter · index · log · wikilinks
│       │   ├── pipeline/      ingest · query · answer · answerStream (+ stages)
│       │   └── eval/          recall@k · MRR · nDCG · faithfulness
│       └── infrastructure/db/ Drizzle schema + migrations (pgvector)
│
├── api/   looprag-api  — the REST server
│   └── src/server/            Hono app · handlers · auth · rate-limit · connectors · queue
│       ├── server.ts          HTTP entrypoint (port 8787)
│       └── worker.ts          async ingest worker (pg-boss)
│
├── sdk/   looprag  — typed client (no third-party runtime deps)
└── mcp/   looprag-mcp  — MCP stdio server (9 tools)
```

**Design principles** — Dependency Inversion at every boundary, a single composition root, and one
source of truth per contract: the same Zod schema validates a library call and an HTTP request.

**Stack** — TypeScript · [Hono](https://hono.dev) · [Zod](https://zod.dev) ·
[Drizzle ORM](https://orm.drizzle.team) · [pgvector](https://github.com/pgvector/pgvector) ·
[pg-boss](https://github.com/timgit/pg-boss) · [Vitest](https://vitest.dev).

## Evaluation

Quality features earn their latency and cost only if they measurably help. The eval harness turns
"feels better" into numbers, scoring any set of pipeline configs over a labeled question set with
`recall@k`, `MRR`, `nDCG@k` (graded), and LLM-graded `faithfulness`.

```bash
pnpm --filter looprag-core eval                          # deterministic stub — the PR gate, free
LOOPRAG_EVAL_EMBEDDER=openai pnpm --filter looprag-core eval   # real embedder — costs API calls
```

**Measured on nfcorpus (BEIR), 2026-07-29** — 3,633 documents, 323 queries,
`text-embedding-3-small`, graded nDCG at k=10:

| | nDCG@10 |
|---|---|
| **LoopRag** | **0.3740** |
| BM25 (BEIR, published) | ≈ 0.325 |
| Dense retrievers (BEIR, published range) | 0.19 – 0.38 |

Three caveats stated plainly, because a number without them is marketing:

1. **This is pure vector retrieval** — no rerank, no hybrid. It does not measure the whole product.
2. **It is not a leaderboard entry.** What is cross-validated is the *formula* (six hand-computed
   arithmetic assertions against the official definition), not implementation equivalence with
   `pytrec_eval`.
3. **The number went down when it got honest.** It was 0.4143 before two corrections — binary→graded
   gain, and @5→@10 to match the published cut. Each removed a different inflation.

The deterministic stub is what gates PRs: it scores like noise on both corpora, which is exactly
why a real-embedder run rising *less* on the hard benchmark than on the easy one is evidence the
harness measures what it claims. Full detail in
[`packages/core/eval/baselines/real/README.md`](./packages/core/eval/baselines/real/README.md).

### Compared with other systems

Two tests, and they do not say the same thing. On questions that we wrote, LoopRag was ahead of every
system we measured. On questions that others wrote, it lost to Onyx. We do not claim to be the best.

#### Questions we wrote

Measured on 2026-12-29, in GitHub Actions, on 360 questions in English, Portuguese and Spanish
(120 each) about 225 documents, with three rounds for each question. The questions need tables, scans, several documents or
the newest of two versions, and 120 of them have no answer in the documents. Every system had the same
documents, `gpt-6-luna` to answer and `text-embedding-3-small` to search. The score comes from
[RAGAS](https://docs.ragas.io/en/stable/) 0.4.4 with `gpt-5.6-luna` as the judge.

| | LoopRag | Onyx 6.0.1 | OpenRAG 0.8.2 | RAGFlow 1.1.0 | R2R 3.6.5 | Dify 1.21.1 |
|---|---|---|---|---|---|---|
| Correct and supported by the sources | 94.7% | 87.5% | 84.2% | 52.8% | 40.6% | 27.8% |
| Correct | 96.7% | 89.3% | 86.7% | 54.0% | 41.7% | 27.9% |
| Refused when there is no answer | 98.9% | 81.7% | 72.5% | 75.8% | 71.4% | 85.6% |
| Faithfulness | 98.3% | 96.0% | 87.8% | 95.6% | 92.7% | 95.7% |
| Context recall | 99.1% | 93.1% | 96.2% | 72.9% | 70.0% | 56.0% |
| Context precision | 89.8% | 80.9% | 14.6% | 20.3% | 14.3% | 24.2% |
| Noise sensitivity (lower is better) | 55.8% | 48.7% | 48.3% | 42.7% | 30.3% | 36.3% |
| Median seconds for an answer | 6.28 | 6.97 | 7.87 | 2.08 | 1.90 | 1.16 |
| Dollars for a question, with the indexing | 0.00064 | 0.00280 | 0.00121 | 0.00018 | 0.00017 | 0.00017 |

The same measures for three libraries, each with its official recipe:

| | LangChain | LlamaIndex | txtai |
|---|---|---|---|
| Correct and supported by the sources | 38.3% | 28.7% | 38.8% |
| Correct | 39.4% | 29.7% | 38.9% |
| Refused when there is no answer | 86.9% | 87.5% | 71.1% |
| Faithfulness | 96.7% | 94.7% | 96.3% |
| Context recall | 62.0% | 40.3% | 60.1% |
| Context precision | 18.9% | 29.4% | 30.8% |
| Noise sensitivity (lower is better) | 49.5% | 30.0% | 36.7% |
| Median seconds for an answer | 1.35 | 1.52 | 1.38 |
| Dollars for a question, with the indexing | 0.00010 | 0.00009 | 0.00007 |

LoopRag gave more answers that are correct and supported than each of the eight, with a 95% interval
that leaves out zero: 7.2 points over Onyx (3.8 to 10.8) and 10.6 over OpenRAG (6.4 to 14.7). These are
the defeats and the limits:

- **Its noise sensitivity is the worst of the nine.** The interval shows a real defeat to RAGFlow, R2R,
  Dify, LlamaIndex and txtai. Part of this comes from the measure: when we gave it the reference itself
  as the answer, it scored 0.88, and it should be 0.
- **It loses to RAGFlow and OpenRAG in scanned documents**: 86.7% correct, against 100% and 87.8%.
- **In English the advantage over Onyx is not shown** (3.8 points, -1.3 to 9.2), and neither is the one
  over OpenRAG in Spanish (7.5 points, 0.0 to 15.4).
- **RAGFlow, R2R, Dify and the libraries answer at least three times faster, for less than a third of
  the cost.**
- We wrote the questions, and LoopRag was adjusted on another set made by the same generator. The other
  systems were not. This favours LoopRag.
- No person labelled the answers. The judge was compared with labels of a third model, `gpt-6.1-terra`,
  on 112 answers in each language of an earlier set. The lowest Cohen's kappa was 0.93.
- Onyx and OpenRAG failed on 16 of their 1,080 answers each, and those count as wrong.
- LoopRag ran without its answer cache and with higher rate limits. The others ran with their official
  installation. `benchmark/stacks` has every setting.

The judge ran out of budget on LightRAG, Haystack and LLMWare, so the measures above are not published
for them. A check without a judge, which looks for the expected fact in the answer, found it in 67.6%,
56.9% and 30.0% of the answers. In the same check LoopRag had 96.9%, Onyx 89.6% and OpenRAG 86.7%.

#### Questions others wrote

[WixQA](https://huggingface.co/datasets/Wix/WixQA) has 200 questions in English, answered by support
experts from 6,221 articles. Each system answered them once, on 2026-12-29. The rule for this test was
[written before the run](https://github.com/getloopscale/loop-rag/issues/492).

| | LoopRag | Onyx 6.0.1 | Keyword search (BM25) and one call | The model without documents |
|---|---|---|---|---|
| Right | 80.0% | 90.0% | 69.0% | 49.0% |
| Wrong | 14.0% | 6.5% | 16.5% | 35.5% |
| Refused | 6.0% | 3.5% | 14.5% | 15.5% |
| Median seconds for an answer | 7.30 | 9.46 | 2.06 | 3.10 |
| Median characters of an answer | 530 | 844 | 409 | 723 |
| Dollars for a question, with the indexing | 0.0013 | 0.0046 | 0.0004 | 0.0002 |

**LoopRag lost to Onyx by 10.0 points, with a 95% interval from 4.1 to 16.2 points behind.** Our rule asked
for the whole interval to be less than 5 points behind, so this test does not put LoopRag among the
best. It is 11.0 points above keyword search (4.0 to 18.0). These are the limits:

- Claude read 100 of the answers with the system and the verdict hidden. That is not validation by a
  person. Kappa with the judge on right or not is 0.79.
- Onyx ran with its option to answer only from the documents. By default it got 3 of 10 pilot questions
  right, and 8 of 10 with the option. A content policy refused 2 of its answers, and they count as not right.
- A monthly spending limit stopped the judge after 44 answers of LoopRag. The other 156 were judged
  later, by the same judge, with the answers unchanged.
- RAGFlow is not measured: it had not finished indexing its pilot on another set when the time ended,
  and its pilot on this one was cancelled at the spending limit. The other systems were not planned here.
- ViDoRe V3, which has questions in Portuguese and Spanish, is not measured, because of the budget. No
  test that others wrote covers those two languages.

[`benchmark/results.json`](./benchmark/results.json) has every number and interval of the first test, and
[`benchmark/results-wixqa.json`](./benchmark/results-wixqa.json) those of the second. To
repeat one system (Docker, `uv` and an OpenAI key; the third argument is the most it may spend, in
dollars), with `wixqa` in place of `proof` and one round for the second test:

```bash
JUDGE=yes NOISE_QUESTIONS=30 benchmark/run.sh looprag proof 1.50 /tmp/results/looprag 3
```

On a sample of [EnterpriseRAG-Bench](https://github.com/onyx-dot-app/EnterpriseRAG-Bench), whose
questions we did not write, LoopRag was correct on 76.0% of 50 questions and gave 65.6% of the expected
facts, a score of 56.6 of 100. The sample had 5,000 of its 511,958 documents and another judge, so it
cannot be put next to its leaderboard. The integration workflow fails when the quality of LoopRag
drops below [`benchmark/limits.json`](./benchmark/limits.json).

## Testing

```bash
pnpm test                  # contract + unit tests (no external services)
pnpm test:integration      # against a real Postgres + pgvector container
pnpm typecheck             # strict TypeScript, zero errors
pnpm lint                  # ESLint, zero warnings
```

Measured on `workspace` @ `ec13616a`:

| Package | Result |
|---|---|
| `looprag` (core) | 1,065 passing · 5 skipped — 136 files |
| `looprag-api` | 1,605 passing · 3 todo — 150 files |
| `looprag` | 83 passing — 15 files |
| `looprag-mcp` | 81 passing — 11 files |
| **Total** | **2,834 passing · 0 failing** across 417 test files |

Integration tests exercise the engine against a real Postgres + pgvector container, and dogfood
scenarios drive the live HTTP server — because passing unit tests prove logic, not a working
system.

## Comparison

| | **LoopRag** | Ragie | R2R | Morphik | LlamaCloud |
|---|---|---|---|---|---|
| Open source | ❌ | ❌ | ✅ | ✅ | ❌ |
| Self-hosted | ✅ | ❌ (managed) | ✅ | ✅ | ❌ (managed) |
| Primary language | **TypeScript** | — (closed API) | Python | Python | Python / TS SDK |
| Default vector store | Postgres + pgvector | proprietary | Postgres + pgvector | Postgres | LlamaCloud |
| Cited answers | ✅ | ✅ | ✅ | ✅ | ✅ |
| Hybrid retrieval | ✅ vector + keyword + RRF | ✅ | ✅ | ✅ | ✅ |
| Streaming (SSE) | ✅ | ✅ | partial | — | ✅ |
| Webhooks + DLQ | ✅ HMAC | ✅ | — | — | callbacks |
| Multi-tenant isolation | ✅ workspace · 404 cross-tenant | ✅ partitions | ✅ collections | ✅ per-app DB | ✅ org / project |
| Role-based access control | ✅ owner / admin / member | ❌ | ✅ owner / member ¹ | partial ² | partial · admin / viewer |
| API-key auth (hashed at rest) | ✅ SHA-256 | ✅ · n/d ³ | ✅ bcrypt | ✅ JWT-URI | ✅ · n/d ³ |
| MCP server | ✅ 9 tools | — | — | — | — |
| No proprietary infra | ✅ any Postgres | ❌ | ✅ | ✅ | ❌ |

<sub>**Compiled from public documentation in June 2026 and not re-verified since — treat it as
dated.** LoopRag is the TypeScript-native, self-hosted choice; it tracks API parity with managed
services while keeping your data — and your authorization layer — on infrastructure you control.
<br>¹ R2R's docs note collection permissioning "will likely evolve" (current roles: owner / member / non-member).
² Morphik markets RBAC, but the self-hosted OSS role schema is undocumented (Console is an `ee/` feature; source-available under BSL 1.1).
³ Ragie and LlamaCloud issue API keys, but their at-rest hashing algorithm is not disclosed (`n/d` = not disclosed). LoopRag (SHA-256) and R2R (bcrypt) are confirmed in source.
Spot an error? Open a PR.</sub>

## Roadmap

| Area | Status |
|---|---|
| Collections, documents, async ingest worker | **Shipped** |
| Vector · keyword · hybrid retrieval (RRF) + metadata filters | **Shipped** |
| Cited answers · streaming (SSE) · reranking | **Shipped** |
| Self-RAG (`self_check`) · CRAG (`corrective`) · web-search fallback | **Shipped** |
| Multimodal ingest — Office, CSV, images/OCR, audio, video | **Shipped** |
| Table extraction — PDF (FP-guarded) + Office grids | **Shipped** |
| Scanned PDFs, with OCR built in or docling | **Shipped** |
| 12 data-source connectors | **Shipped** |
| Open Wiki (OKF) producer + drift + bundle | **Shipped** |
| Multi-tenant workspaces · members · RBAC · hashed API keys | **Shipped** |
| Privacy-first analytics · webhooks (HMAC + DLQ) | **Shipped** |
| Evaluation harness (recall@k · MRR · graded nDCG · faithfulness) | **Shipped** |
| TypeScript SDK · MCP server | **Shipped** |
| Caching (semantic + answer) · circuit breakers | **Shipped** |
| Human login / OIDC / session auth | Planned |
| Horizontal worker scaling | Planned |
| Publish to npm | Planned |

## Status

> **Pre-release** (`0.0.0-rc.92`). The engine covers the full ingest → retrieve → answer flow, with
> multimodal ingest, multi-tenant workspaces and RBAC, a self-reflective and corrective
> answer-quality layer, an evaluation harness with measured retrieval numbers, a typed SDK, and an
> MCP server — validated against real Postgres and real OpenAI.
>
> It is **not yet published to npm** — run from source or Docker. We do not claim it is ready for
> production: that bar stays unchecked until backed by sustained real-world usage evidence.

## Contributing

```bash
git clone https://github.com/getloopscale/loop-rag.git
cd looprag
pnpm install
pnpm compose:up            # start Postgres + pgvector
pnpm test
```

Issues, PRs, and feedback are all welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the
development workflow and the note on pgvector index DDL, and
[CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community rules.

## License

Proprietary. All rights reserved. See [LICENSE](./LICENSE). Third-party attributions are in [NOTICE](./NOTICE).

<div align="center">

**If LoopRag is useful to you, [give it a ⭐](https://github.com/getloopscale/loop-rag) — it's the signal that keeps the project moving.**

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.getloopscale.com/)
[![X](https://img.shields.io/badge/X-@getloopscale-000000?style=flat-square&logo=x&logoColor=white)](https://x.com/getloopscale)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-getloopscale-0A66C2?style=flat-square&logo=linkedin&logoColor=white)](https://linkedin.com/company/getloopscale)

**Part of [LoopScale](https://getloopscale.com) — the open platform for AI agents.**

</div>
