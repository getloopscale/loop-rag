# Competitor Analysis — Ragie (ragie.ai)

**Date:** 2026-07-03
**Method:** Hands-on exploration of the live, logged-in product (`secure.ragie.ai`) via Chrome DevTools MCP — navigated every dashboard section, **uploaded a real test document**, ran a **real retrieval query** in the Playground, inspected the API response shape, then deleted the test doc. Not doc-reading — actual product experience.
**Positioning tagline (their words):** *"Ragie MCP Bridge — Secure, permissioned access to your knowledge base from the AI apps your team uses."* (ChatGPT / Claude / Gemini connector icons.)

---

## 1. What Ragie is

A **managed RAG-as-a-Service platform** with a strong **ingestion + connectors** story and a **multimodal** (docs/images/audio/video) pipeline, fronted by an **MCP bridge** that exposes a customer's knowledge base to AI apps with per-user permissioning. Product surface (dashboard nav): **Home · Connections · API Keys · Documents · Webhooks · Partitions · Playground · Billing**.

## 2. Ingestion (observed hands-on)

Upload form (`/documents/config`) options — this is the depth:

- **File upload** — drag&drop, **10 MB/file** limit.
- **External ID** — idempotency/dedup key.
- **Metadata** — arbitrary JSON key/value, **preserved and returned at retrieval** (verified: my `{"source":"competitor-test","project":"theo-rag"}` came back in `document_metadata`). System keys (`document_id/type/source/name/uploaded_at`) locked; custom keys editable post-ingest.
- **Partition** — per-document tenancy scope (see §6).
- **Workflows** — configurable processing pipelines (`index` default; docs at docs.ragie.ai/docs/workflows).
- **Ingest modes / file types:**
  - **Fast** — text-optimized, "up to 20× faster than Hi-res"; images auto-processed Hi-res.
  - **Hi-res** — extracts **text, images, AND tables** from PDF/Word/PowerPoint; unsupported → falls back to Fast.
  - **Audio files** — *"Processes audio of spoken content and transcribes it."*
  - **Video files** — *Visuals only* (frame visual indexing), *Audio only*, or *Both audio and visual*.
- **Async lifecycle** — status transitions `partitioning → … → ready` (worker pipeline).
- **Versioning** — each document has a `Version` column; re-ingest bumps it.
- **Metering unit** — "**pages**" (my 14-line md = **0.27 pages**), plus media minutes + GB stored.

## 3. Retrieval (observed hands-on — Playground)

`POST /retrievals`-style params exposed in the Playground:

| Param | Observed |
|---|---|
| `query` | free text |
| `top_k` | default **8** |
| `max_chunks_per_document` | default 0 (unbounded) |
| `rerank` | boolean toggle |
| `recency_bias` | boolean toggle (recency-weighted scoring) |
| `partition` | tenancy scope |
| `filter` | **metadata filter as a JSON object** |
| generation | optional toggle (retrieval-only vs retrieval+answer) |

**Response shape** (real, captured):
```json
{ "scored_chunks": [ {
  "text": "...", "score": 0.2, "id": "...", "index": 0,
  "metadata": { "chunk_content_type": "text" },
  "document_id": "...", "document_name": "theo-rag-test-doc.md",
  "document_metadata": { "source": "competitor-test", "project": "theo-rag" },
  "links": { "self": {...}, "self_text": {...}, "document": {...}, "document_text": {...} }
} ] }
```
Notable: `chunk_content_type` (multimodal chunk typing) + **HATEOAS `links`** to fetch chunk/document content in multiple media types.

## 4. Generation (observed)

Optional layer on top of retrieval. **BYOK** — you paste an **OpenAI API key**, pick a **Model** (GPT-4o default, selectable), and edit **Instructions** (system prompt). Retrieval and generation are cleanly separated (retrieval works with no LLM key).

## 5. Connectors (the headline feature — observed the full catalog)

**18 native connectors** (auto-sync, keep the index fresh): Backblaze · Confluence · Dropbox · Freshdesk · GCS · Gmail · Google Drive · Hubspot · Intercom · Jira · Notion · OneDrive · S3 · Salesforce · Sharepoint · Slack · **Webcrawler** · Zendesk (+ "Request a connector").
Plus **Embedded / Whitelabel Connectors** — *your users* connect *their* sources through your app (OAuth broker). Pricing: **1st connector free, then $250 per additional connector**.

## 6. Multi-tenancy — "Partitions"

*"Partitions let you logically separate documents within your knowledge base, such as by tenant, product, or domain. Ragie automatically creates a 'default' partition for every tenant."* A `default` is auto-created; column "Context Aware Descriptions" implies per-partition config. This is a **sub-tenancy level below the org/tenant** — analogous to theo-rag **collections**, but framed as a first-class multi-tenant primitive.

## 7. Webhooks

Real-time event notifications with **signed requests** (signature verification) and **Partition-Pattern glob** filtering per endpoint. Events fire across the document processing lifecycle.

## 8. Developer surface

REST API at **`api.ragie.ai`**; public **API Reference** (docs.ragie.ai/reference), **API Keys** page, **Playground** with a **"View Code"** snippet generator, signed webhooks, HATEOAS links in responses. Discord community.

## 9. Pricing (observed on /billing/plans)

| Plan | Price | Positioning |
|---|---|---|
| **Developer** | Free | personal / exploring |
| **Starter** | from **$100/mo** | smaller-scale projects |
| **Pro** | from **$500/mo** | "production ready for small businesses & startups"; **Unlimited** pages |
| **Enterprise** | custom | — |

Unit economics: additional **pages** $0.002–$0.05; **media storage** 10 GB free then **$0.12/GB**; **processing** 10 hours free then per-minute; **connectors** 1 free then **$250 each**.

---

## Ragie's headline differentiators (what they lead with)

1. **MCP Bridge** — permissioned knowledge base exposed to ChatGPT/Claude/Gemini out of the box.
2. **18 native connectors + embedded/whitelabel connectors** — ingestion breadth is the moat.
3. **Multimodal** — audio transcription + video visual/audio indexing + Hi-res table/image extraction, all first-class.
4. **Fast vs Hi-res** ingest tiers (speed/quality tradeoff exposed to the caller).
5. **Metadata filtering + partitions** as clean multi-tenant primitives.
6. **Clean REST + Playground + signed webhooks** developer experience.

---

## Ragie vs theo-rag — gap table

Legend: ✅ theo-rag has it · ⚠️ partial · ❌ missing · ➖ deliberate non-goal.

| Capability | Ragie | theo-rag today | Gap |
|---|---|---|---|
| Raw document ingest (POST content) | ✅ | ✅ | — |
| **Native data-source connectors** (Drive, Notion, Slack, S3, Confluence, …) | ✅ 18 | ❌ | **BIG** |
| **Embedded / whitelabel connectors** (your users' sources) | ✅ | ❌ | **BIG** |
| **Webcrawler** ingest | ✅ | ❌ | medium |
| **Multimodal — audio transcription** | ✅ | ❌ | **BIG** |
| **Multimodal — video (visual/audio indexing)** | ✅ | ❌ | **BIG** |
| Hi-res extraction (tables/images from PDF/Word/PPT) | ✅ | ⚠️ (doc formats M8; table/image depth?) | medium |
| Fast vs Hi-res ingest tiers | ✅ | ❌ | small |
| Chunk-level content typing (`chunk_content_type`) | ✅ | ⚠️ | small |
| Retrieval: top_k / rerank / metadata filter | ✅ | ✅ (rerank, filter-parity M4) | — |
| Retrieval: **recency_bias** | ✅ | ❌ | small |
| Retrieval: `max_chunks_per_document` | ✅ | ⚠️ | small |
| Generation (answer) w/ citations | ✅ (BYOK) | ✅ (answers + confidence) | theo-rag arguably **ahead** (Self-RAG, CRAG, web-fallback) |
| **Answer quality: Self-RAG / CRAG / web-fallback** | ❌ | ✅ | **theo-rag ahead** |
| Multi-tenancy isolation | ✅ partitions | ✅ workspace_id (Model-B edge) | theo-rag **ahead** (edge-enforced, CWE-441) |
| Sub-tenancy (partitions vs collections) | ✅ partitions | ✅ collections | — |
| Signed webhooks (ingest lifecycle events) | ✅ | ⚠️ (verify) | medium |
| Document versioning | ✅ | ❓ | small |
| External-ID idempotency on ingest | ✅ | ❓ | small |
| MCP server | ✅ (ChatGPT/Claude/Gemini bridge) | ✅ (`/mcp/rag`) | — (parity; UX depth differs) |
| Playground + View-Code | ✅ | ⚠️ (dashboard has Ask, no code-gen) | small |
| Configurable ingest **workflows** | ✅ | ❌ | medium |
| HATEOAS links in responses | ✅ | ❓ | small |
| Usage metering dashboard (pages/media/storage) | ✅ | ⚠️ (analytics exists) | small |

### Reading of the gap (honest)

- **theo-rag is AHEAD on answer quality + isolation:** Self-RAG groundedness, CRAG relevance-gate, Tavily web-fallback, and edge-enforced Model-B per-tenant isolation are things Ragie does **not** advertise. That is a real, defensible edge and aligns with the "measurable single-call RAG primitive" positioning ([[project-rag-primitive-not-orchestrator]]).
- **Ragie is AHEAD on the ingestion surface:** native connectors, embedded/whitelabel connectors, and **multimodal** (audio/video) are the big deltas. These are *platform* features — they pull toward "RAG platform," not "RAG primitive."
- **Strategic tension:** chasing connectors = becoming a platform (heavier, but higher stickiness + the "$250/connector" revenue Ragie monetizes). Staying a primitive = double down on retrieval/answer quality + multimodal-as-a-primitive, and let the *consuming Agent / Theo edge* own connectors. This is the roadmap fork the human must choose.
