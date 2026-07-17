# ROADMAP — RAG Answer Quality (Corrective + Self-Reflective RAG)

> Strategic roadmap for making `looprag` answers **trustworthy**: detect & reduce hallucination, correct bad retrievals, and **measure** the win. Grounded in the discovery blueprint `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md` (verdict SHIPPABLE_WITH_CAVEATS 89, 7 ADRs). Driven by `cycle-roadmap` → `cycle-auto-plan` (one full discover→plan→implement→review→release pass per milestone).
>
> **Format contract** (per `.claude/rules/cycle-roadmap.md`): each milestone is `## M<N> — [ ] <name>` with Objective + Definition of Done + Dependencies. The implementing plan carries `milestone_id: M<N>` in its frontmatter; `cycle-release` flips `[ ] → [x]` post-merge and writes `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.

## Vision

The #1 pain of production RAG is **hallucination** — the model answers confidently from irrelevant or thin retrievals. Today our pipeline (retrieve → rerank → generate) has no critique loop and the `Answer.confidence` field is unset. This roadmap adds a **grading + correction layer** — entirely as injectable pipeline stages behind opt-in flags (no LangGraph, no graph framework — Unbreakable Rule 9), reusing what we already own (cross-encoder reranker = relevance signal; `Answer.confidence` = groundedness target) — and the **evaluation harness** that turns "feels better" into measured proof (Unbreakable Rule 1 — 95% confidence).

## North-star metric

A **faithfulness/groundedness score** (M2 eval harness) measured on a fixed question set, demonstrating that `self_check` + `corrective` raise grounded-answer rate vs the baseline pipeline — at a documented, opt-in latency/cost.

## Sequencing rationale (from blueprint ADR D7)

Lowest-risk / highest-ROI first; each milestone is independently shippable behind a flag. Self-check is the cheapest hallucination defense (zero new deps, reuses `confidence`). Corrective reuses the reranker. Eval measures both. Web fallback is deferred until corpus-miss demand is proven (it is the only milestone needing a NEW runtime dependency).

```
M0 (self-check) ──▶ M1 (corrective) ──▶ M3 (web fallback, Tavily)
       │                  │
       └──────────────────┴──▶ M2 (eval harness — measures M0 + M1) ──▶ M5 (live RAG analytics)

M4 (filter parity + $not) ── independent quick win, no deps
```

*Added 2026-06-23 (Meilisearch feature cross-check): M4 (filter parity — independent) and M5 (live analytics — extends M2's measure→improve loop).*

---

## M0 — [x] Self-RAG groundedness self-check (`self_check` flag → `Answer.confidence`)

**Objective:** Add an opt-in `self_check` flag to `POST /v1/answers` (+ `/v1/answers/stream`) that, after generation, runs an LLM groundedness grader over (answer, retrieved chunks) and maps the verdict to the existing `Answer.confidence` (`high|medium|low`); on a "not grounded" verdict, regenerate once, then flag `confidence: low` if still ungrounded. Introduces the `Grader` port (DIP, stubbable). **Zero new runtime dependencies.**

**Why first:** cheapest, highest-ROI hallucination defense; reuses the unused `confidence` field; introduces the `Grader` port that M1 also needs.

**Definition of Done:**
- [ ] `Grader` port in `looprag` (domain) with `gradeGroundedness(answer, docs)` binary grader; LLM-backed impl via the existing `LlmProvider` + zod structured output (`{binary_score: 'yes'|'no'}`); stub impl for tests.
- [ ] Grader prompt adopted verbatim from the blueprint (T3-b hallucination grader).
- [ ] `pipeline.answer`/`answerStream` accept `self_check` (default false); when true: generate → grade groundedness → populate `confidence`; regenerate-once on "not grounded"; bounded (max 1 regen).
- [ ] `confidence` populated on the `Answer` (`high` grounded+answered / `medium` after-regen / `low` ungrounded-at-limit).
- [ ] `self_check` flag wired on `POST /v1/answers` + `/v1/answers/stream` (mirror the `rerank` flag wiring) + the SDK + OpenAPI spec.
- [ ] Unit tests with a **stub grader** assert routing (grounded → confidence high; ungrounded → regenerate → low) deterministically; no real-LLM dependency in unit tests.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** none.
**milestone_id (for the plan):** `M0`
**Blueprint refs:** ADR D1 (Grader port), D3 (prompts), D4 (confidence mapping), D7 (order); Recommendations #1, #2, #4.

---

## M1 — [x] CRAG relevance-gate + query-rewrite (`corrective` flag)

**Objective:** Add an opt-in `corrective` flag that, before generation, grades retrieved-chunk relevance (default: threshold on the existing cross-encoder `rerank_score`; optional strict LLM relevance grader) and, when too few chunks pass, rewrites the query (LLM) and re-retrieves once internally (NO web). Proceeds with the relevant subset. **Zero new runtime dependencies.**

**Why second:** reuses the reranker relevance signal and the `Grader` port from M0; closes the "bad retrievals flow into generation" gap without external deps.

**Definition of Done:**
- [ ] `Grader.gradeRelevance` (reranker-threshold default + optional LLM binary grader, prompt from blueprint T3-a).
- [ ] Corrective stage in `pipeline.answer`/`answerStream` (default off): grade relevance → if below threshold, `transform_query` (LLM rewrite, blueprint T1) → re-retrieve once → proceed with relevant subset.
- [ ] Bounded (max 1 rewrite+re-retrieve); never loops unbounded.
- [ ] `corrective` flag wired on `POST /v1/answers` + `/v1/answers/stream` + SDK + OpenAPI.
- [ ] Unit tests (stub grader) assert: all-relevant → no rewrite; below-threshold → rewrite + re-retrieve invoked; deterministic.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (the `Grader` port).
**milestone_id:** `M1`
**Blueprint refs:** ADR D1, D2 (stages, no graph), D3, D5 (defer web); T1; Recommendations #3, #5.

---

## M2 — [x] Evaluation harness (R2.3) — faithfulness / groundedness / recall@k

**Objective:** Build an offline evaluation harness that scores the pipeline on a fixed question/answer set: retrieval **recall@k** + **MRR**, and answer **faithfulness/groundedness**. Run it with `self_check`/`corrective` off vs on to **prove** the quality features raise grounded-answer rate at a documented latency/cost.

**Why third:** companion that measures M0 + M1 — turns "feels better" into evidence (Unbreakable Rule 1). Not a hard prerequisite to ship M0/M1 (the references ship without eval), but the gate that justifies their cost.

**Definition of Done:**
- [ ] `Evaluator` interface + concrete metrics (recall@k, MRR, faithfulness/groundedness) over a small fixture corpus + question set committed to the repo.
- [ ] A reproducible report comparing baseline vs `self_check` vs `corrective` (grounded-answer rate, recall@k, latency, cost delta).
- [ ] Deterministic where possible (retrieval metrics exact; LLM-graded faithfulness documented as the one non-deterministic axis).
- [ ] Wired as a `pnpm` script (e.g. `pnpm --filter looprag eval`); documented in README.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 (something quality-improving to measure; sequences after M1 by id-order so it can measure both).
**milestone_id:** `M2`
**Blueprint refs:** ADR D6 (eval is companion, not prerequisite); Q6; Recommendation #6.

---

## M3 — [x] CRAG web-search fallback (Tavily) — activated + delivered (v0.0.0-rc.51)

**Objective:** Extend the `corrective` flow with a web-search fallback for the CRAG "incorrect" verdict (nothing relevant in the corpus): when re-retrieval still yields no relevant chunks, optionally fall back to a web search (Tavily) behind its own flag + config. **Introduces the only NEW runtime dependency** of this roadmap — gated on its own `/deps-audit` (CVE) + cost/auth review.

**Why last / deferred:** YAGNI until M2 evidence shows corpus-miss is a frequent real failure mode; it adds an external dep + cost + auth + an external-I/O failure surface. Do NOT start until M2 data justifies it.

**Definition of Done:**
- [ ] `/deps-audit` PASS on the web-search dependency (Tavily or chosen provider) — no critical CVE.
- [ ] `WebSearch` port (DIP) behind a `corrective_web_fallback` flag + `LOOPKNOWLEDGE_TAVILY_API_KEY` config; off by default.
- [ ] Failure scenarios covered (timeout / 5xx / rate-limit) per `cycle-plan` failure-scenarios contract.
- [ ] M2 eval shows web fallback improves grounded-answer rate on corpus-miss questions.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M1 (extends the corrective flow), M2 (evidence to justify the new dep).
**milestone_id:** `M3`
**Blueprint refs:** ADR D5 (deferred web fallback); Q4 (Tavily dep); Recommendation #7.

---

## M4 — [x] Metadata-filter parity (`$ne` / `$nin` / `$or`) + `$not` negation

**Objective:** Close the library↔API filter gap. The library composer already implements `$ne`, `$nin`, and `$or` (`packages/core/src/domain/retrievers/filter-composer.ts:178-226`), but the HTTP handler rejects them with `422 unsupported_operator` (`packages/api/src/server/handlers/retrievals.ts:64-72`). Expose those three over `POST /v1/retrievals` (and `/v1/answers` filter blocks) + the SDK + the OpenAPI spec, and add a new `$not` negation operator to the composer. **Zero new runtime dependencies.**

**Why now:** Filtering precision is the floor of RAG quality — a query that can't express "category is X **or** Y", "status is **not** archived", or "tag **not in** [draft, deprecated]" silently over-retrieves, and over-retrieval is exactly what M1 (corrective) and M0 (self_check) then pay LLM cost to clean up. This is a cheap, bug-shaped win: most of the surface already exists in the lib and is merely walled off at the HTTP boundary. Surfaced by the Meilisearch feature cross-check (2026-06-23).

**Definition of Done:**
- [ ] HTTP handler accepts `$ne`, `$nin`, `$or` (remove them from the `422` allow-list rejection) with the same validation + depth cap (8) the library enforces.
- [ ] New `$not` operator in `filter-composer.ts` (negation wrapper) + Zod schema in `contract/retrieval/metadata-filter.ts`, with depth-cap parity.
- [ ] Parity test asserting the HTTP operator set == the library operator set (a guard so the two never drift again).
- [ ] SDK `RetrievalParams`/filter types accept the new operators; OpenAPI spec regenerated and the contract test passes.
- [ ] Unit + integration tests for each operator against real pgvector (incl. `$or` branching, `$not` negation, `$nin` empty-array rejection).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** none — independent of the answer-quality chain (M0/M1/M2). Can ship anytime.
**milestone_id:** `M4`
**New risks:** (1) operator-set drift between lib and HTTP recurs — mitigated by the parity test that fails if they diverge. (2) `$not`/`$or` enable more expensive JSONB predicates — mitigated by keeping the existing depth cap (8) and the number-typed guards already in the composer.

---

## M5 — [x] RAG query analytics (aggregate, privacy-first) — closes the measure→improve loop

**Objective:** Persist per-retrieval/per-answer **aggregate** analytics — **never the raw query text** — so operators can see what the system is actually doing: query volume, latency, token cost, empty-retrieval rate, and the distribution of `confidence`/faithfulness over time. Store to a Postgres table (DIP — an injectable sink, like the rest of the engine) and expose a read surface (`GET /v1/analytics` summary). Extends the M2 eval harness from an offline batch tool into a live, always-on feedback signal.

**Why now:** M2 made quality *measurable* offline; today the live system emits only generic HTTP OTel spans (`packages/api/src/server/middleware/observability.ts:48-71`) — no query-level, retrieval-quality, or faithfulness telemetry. Without it, regressions in grounded-answer rate or a spike in empty retrievals are invisible until a user complains. This is the operational half of the M2 thesis (Unbreakable Rule 1 — measure, don't guess). Surfaced by the Meilisearch feature cross-check (2026-06-23).

**Definition of Done:**
- [ ] Analytics event captured per retrieval/answer with **no raw query text** (privacy-first): timestamp, workspace_id, collection_id, strategy, top_k, result_count, `empty_retrieval` bool, latency_ms, token/cost ledger, and (when `self_check`/`corrective` on) the `confidence`/grounded verdict.
- [ ] Injectable `AnalyticsSink` port (DIP) with a Postgres impl + a no-op/stub for tests; wired at the composition root, default-on but disableable via config (`LOOPKNOWLEDGE_ANALYTICS=off`).
- [ ] `GET /v1/analytics` summary endpoint (workspace-scoped, RBAC-gated like other management endpoints) returning aggregates over a time window (counts, p50/p95 latency, empty-retrieval rate, confidence distribution).
- [ ] Retention/rollup story documented (raw events pruned/rolled-up after N days) so the table does not grow unbounded.
- [ ] Analytics writes are fail-soft — an analytics failure NEVER fails a retrieval/answer (same discipline as the dogfood-run WARN-only invariant).
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M2 (reuses the faithfulness/confidence concepts + Grader signal it aggregates over time).
**milestone_id:** `M5`
**New risks:** (1) PII leakage via analytics — mitigated by the hard "no raw query text" rule (only structural/numeric fields persisted; enforced in the event schema + a review check). (2) Unbounded table growth + write-path latency — mitigated by the fail-soft async write, the disable flag, and the documented retention/rollup.

---

## M6 — [x] MCP server (`looprag-mcp`) — Claude-drivable RAG over the SDK

**Objective:** Ship a thin **MCP server** (stdio transport, official `@modelcontextprotocol/sdk`) that exposes the looprag journeys as Claude tools — `create_collection`, `ingest_document` (raw text / URL), `retrieve` (vector/keyword/hybrid + metadata filters), and `ask` (grounded answer with citations + `self_check`/`corrective` → `confidence`) — implemented **over the zero-dep `looprag-sdk`** (HTTP → the REST API), so Claude (Code/Desktop) can upload real documents and answer questions about their content end-to-end. **One new runtime dependency:** `@modelcontextprotocol/sdk` (Rule 9 — audited via `/deps-audit`).

**Why now:** Every milestone so far (M0 self_check, M1 corrective, M2 eval, M4 filters, M5 analytics) hardened the engine, but the system has **no MCP surface** — the one interface that lets an LLM agent actually *use* it as a tool. Without it, "validate the whole system with real content" can only be done with hand-rolled curl/SDK scripts; with it, the product is exercised exactly the way its primary consumer (an LLM) will exercise it in production. This is the enabler for the real live end-to-end validation (upload docs → ask → citations + confidence + analytics), and the natural front door for looprag adoption.

**Definition of Done:**
- [ ] New package `looprag-mcp` (`packages/mcp`) — stdio MCP server built on the official `@modelcontextprotocol/sdk`, registering tools `create_collection`, `ingest_document`, `retrieve`, `ask` (+ `list_collections` if cheap), each with a Zod input schema and a typed result.
- [ ] Tools delegate to the existing `looprag-sdk` client (DIP — the SDK client is injected, not hard-wired); base URL + API key read from env (`LOOPKNOWLEDGE_API_URL`, `LOOPKNOWLEDGE_API_KEY`), never logged.
- [ ] `ask` returns the answer **with citations and the M0/M1 `confidence` verdict**; errors from the API map to typed MCP tool errors (no secret leakage, no raw stack dumps).
- [ ] `.mcp.json` example + README quickstart so Claude Code/Desktop can connect the server in one step.
- [ ] Unit tests (tool registration + invocation against a fake/stub SDK client asserting the right SDK call + error mapping) and a contract test that the registered tool set matches the documented set.
- [ ] `/deps-audit` PASS on `@modelcontextprotocol/sdk` (no CRITICAL/HIGH CVE); `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 + M1 (the `ask` tool surfaces `confidence` from `self_check`/`corrective`) and the API/SDK surface they ride on (all `[x]`). Independent of M3 (web fallback, deferred).
**milestone_id:** `M6`
**New risks:** (1) New external runtime dep `@modelcontextprotocol/sdk` — CVE/maintenance/breaking-change exposure — mitigated by `/deps-audit` + a pinned version + the thin adapter surface (DIP keeps the blast radius to one package). (2) The MCP server needs the API base URL + key to reach the REST API — credential-handling/secret-leak risk — mitigated by env-only config, never logging the key, and mapping API errors to typed tool errors that omit secrets.

---

## M7 — [x] Multi-provider (Embeddings + LLM) — remove single-vendor lock-in

**Objective:** Add a second **LLM provider (Anthropic / Claude)** behind the existing `LlmProvider` port (`packages/core/src/domain/llm-providers/types.ts:69`) and a second **embedder provider (Cohere `embed-v3` or Voyage, hosted)** behind the existing `Embedder` port (`packages/core/src/domain/embedders/types.ts:34`), with provider-agnostic selection + config at the composition root, so grounding self-check (M0), query-rewrite (M1), answer generation, and embeddings can all run on a non-OpenAI provider. **OpenAI stays the proven baseline.**

**Why now:** Single-vendor (OpenAI) lock-in is the #1 strategic weakness — flagged in the 2026 competitiveness review and a recurring enterprise adoption blocker. Today the engine has only `openai-llm-provider` + `openai-embedder` (the rest are stubs). The DIP **ports already exist** for all six capability families, so this is *adding adapters*, not re-architecting. There is also an ironic gap: the family is Claude-adjacent, yet the RAG engine cannot use Claude to generate answers. Removing the lock-in unblocks air-gapped-adjacent / enterprise deployments and provider choice-by-domain.

**Definition of Done:**
- [ ] Anthropic (Claude) adapter behind the `LlmProvider` port; selectable via config; M0 grader, M1 query-rewriter, and answer generation all run on it (token-usage ledger mapped per provider).
- [ ] Cohere (or Voyage) hosted embedder adapter behind the `Embedder` port; selectable via config; model/dimension handled per provider (parity with the OpenAI Matryoshka-dimension behavior).
- [ ] Provider-agnostic selection helper + env config at the composition root (mirrors the existing `reranker-selection` / `analytics-selection` pattern); OpenAI remains the default when unset.
- [ ] Parity proof: the M2 eval harness (faithfulness/recall@k/MRR) runs green on each LLM provider; a provider-swap integration test proves the port abstraction holds without touching the pipeline.
- [ ] `/deps-audit` PASS on the new SDKs (`@anthropic-ai/sdk`, Cohere/Voyage client); `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M0 + M1 + M2 (the providers feed the grader, the rewriter, and the eval harness that proves parity) — all `[x]`. Independent of M8.
**milestone_id:** `M7`
**New risks:** (1) Provider capability/shape drift (token-usage fields, embedding dimensions, rate-limit semantics differ across OpenAI/Anthropic/Cohere) — mitigated by the per-provider adapter behind the port + per-provider adapter tests + keeping OpenAI as the baseline the eval is calibrated on. (2) New external runtime deps (CVE / maintenance / breaking changes) — mitigated by `/deps-audit` + pinned versions + thin adapter surface (blast radius = one file per provider).

---

## M8 — [x] Document format breadth — docx / pptx / xlsx / csv / images (OCR)

**Objective:** Add loaders behind the existing `Loader` port (`packages/core/src/domain/loaders/types.ts:37`) for **docx, pptx, xlsx, csv, and images (OCR)**, so enterprise content beyond the current txt/md/html/pdf set can be ingested → chunked → embedded → retrieved end-to-end, reusing mature parsing libraries (Rule 9 — never hand-roll a document format).

**Why now:** Ingestion is limited to txt/md/html/pdf (`packages/core/src/domain/loaders/`), but real enterprise content is heavily Office (Word/PowerPoint/Excel/CSV) and scanned images. This is a direct adoption blocker, and the `Loader` interface already exists, so it is additive adapters that flow through the existing chunk/embed/retrieve pipeline + element/table extraction.

**Definition of Done:**
- [ ] docx, pptx, xlsx, csv loaders behind the `Loader` port via battle-tested libs (e.g. `mammoth` for docx, a maintained xlsx/csv parser) — no hand-rolled format parsing.
- [ ] Image/OCR loader (Tesseract or an equivalent maintained engine) extracting text from images/scans; documented as best-effort (quality varies with scan quality).
- [ ] Each format flows ingest → chunk → embed → retrieve end-to-end; table-bearing formats (xlsx, docx tables) feed the existing element/table extraction.
- [ ] Multipart upload + content-type detection routes each format to the correct loader; unknown/unsupported type → typed `4xx` (not a silent failure).
- [ ] Integration tests per format against real fixtures; `/deps-audit` PASS on the new deps; `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** builds on the existing ingest path (most recent `[x]` = M6); independent of M7. Related: the deferred `r4-api-elements-pdf-bbox-ingest-unpdf-worker` backlog item (PDF bbox in ingest) may be revisited alongside this milestone.
**milestone_id:** `M8`
**New risks:** (1) OCR adds a heavy runtime dependency (Tesseract/model) + latency/quality variance — mitigated by isolating OCR behind the `Loader` port, running ingest async on the existing pg-boss worker, and documenting OCR as best-effort. (2) Format-parsing libs pull deep transitive dependency trees (CVE surface) — mitigated by `/deps-audit` + pinned versions + reusing maintained parsers, never hand-rolling (Rule 9).

---

## M9 — [x] Caching layer (embedding / answer / semantic) — cost + latency for RAG-as-a-Service

**Objective:** Add a multi-layer, multi-tenant **caching layer** to cut cost and latency: (1) an **embedding cache** (content-hash keyed), (2) an **exact answer/retrieval cache** keyed on the full request and **invalidated on collection mutation**, and (3) an **opt-in semantic cache** (similarity-threshold) that the M2 eval harness proves does NOT regress faithfulness. Delivered behind an injectable `Cache` port (DIP) with an in-memory impl + a shared (Redis/Postgres) impl; per-tenant isolation; **fail-open** (a cache error never breaks a request).

**Why now:** For a **RAG-as-a-Service** product, repeated and similar queries across tenants are the norm, and the dominant per-`ask` cost is the LLM calls (generation + M0 grader + M1 rewriter), with latency measured in seconds. A correctness-safe cache directly improves unit economics and p95 — core RaaS value. M5 analytics already records `latency_ms` + token cost, so the win can be both targeted and verified. Surfaced by the 2026-06-24 RAG gap analysis (Tier 4) and **promoted to a milestone by product decision** (RaaS importance). **Honest caveat:** the value is real but the hazard is correctness — this milestone's guardrails (invalidation + opt-in/measured semantic cache) are non-negotiable, not nice-to-haves.

**Definition of Done:**
- [ ] Injectable `Cache` port (DIP) + in-memory impl + a shared impl (Redis or Postgres) selectable via config (mirrors the store-triad / selection-helper pattern used by rerankers/analytics); **per-tenant (workspace) key isolation**; **fail-open** — any cache miss/error falls back to the normal path and never fails the request.
- [ ] **Embedding cache** (content-hash keyed) for query + document embeddings, with TTL + size bound.
- [ ] **Exact answer/retrieval cache** keyed on `(workspace_id, collection_id, normalized query, strategy/top_k/filter/flags)`, with **invalidation on collection mutation** — ingest/update/delete bumps a collection cache-epoch so a changed corpus NEVER serves a stale answer.
- [ ] **Opt-in semantic cache** (embedding-similarity threshold, per-tenant), **OFF by default**; the M2 eval harness proves that enabling it does NOT regress faithfulness/groundedness beyond a documented threshold — this is the correctness guardrail that gates shipping it enabled.
- [ ] M5 analytics extended with cache hit/miss + saved-cost/saved-latency signals so the win is measurable; before/after cost + p50/p95 latency documented.
- [ ] `LOOPKNOWLEDGE_CACHE=off` disables the whole layer; `/deps-audit` PASS on any new dependency (e.g. a Redis client); `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` = READY_TO_MERGE.

**Dependencies:** M5 (analytics — to target the win and to carry the new hit/miss + savings signals) + M2 (eval) + M0 (faithfulness signal) for the semantic-cache guardrail. All `[x]`. Independent of M7 and M8.
**milestone_id:** `M9`
**New risks:** (1) **Stale answers from bad invalidation** (the #1 hazard — a changed corpus serving an old answer breaks the M0/M2 correctness thesis) — mitigated by the collection cache-epoch bumped on every mutation + exact-key matching by default. (2) **Semantic cache serving a subtly-wrong answer** (similarity ≠ same question) — mitigated by OFF-by-default + a tunable threshold + an M2 faithfulness-regression gate that must pass before it ships enabled. (3) **Multi-tenant key leakage** (one tenant's cached answer served to another) — mitigated by workspace-scoped keys + an isolation test. (4) New infra dependency (Redis) — mitigated by `/deps-audit` + the in-memory impl keeping single-node deployments dependency-free.

---

## M10 — [x] Retrieval parity pack — `recency_bias` / `max_chunks_per_document` / `chunk_content_type`

**Objective:** Close three retrieval-surface gaps vs the RaaS field (competitor analysis: Ragie, 2026-07-03, `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`) by **activating two already-declared-but-deferred** retrieval knobs and **adding one forward-compatible response field**, all exposed uniformly over `/v1/retrievals` + `/v1/answers` + the SDK + OpenAPI, recorded in analytics, and proven by a parity test asserting HTTP operator-set == library operator-set (the M4 filter-parity pattern). (1) **`recency_bias`** (boolean, default false): bias scores toward more-recently-ingested chunks using `chunks.created_at` and a **documented, bounded time-decay** applied post-retrieval; (2) **`max_chunks_per_document`** (int, optional): cap how many chunks any single document contributes to the result set (result diversity); (3) **`chunk_content_type`** on every response chunk: a forward-compatible content-type tag (default `"text"` for today's text-only corpus) that M13/M14 multimodal will populate with `audio`/`image`/`table`/`video`. **Zero new runtime dependencies.**

**Why now:** `recency_bias` and `max_chunks_per_document` are **already in the library `RetrieveParamsSchema`** (`packages/core/src/contract/retrieval/retrieve-params.ts`) but are **rejected at runtime** with a fail-fast `RetrieverError` in the vector retriever (`packages/core/src/domain/retrievers/vector-retriever.ts`) — the contract advertises knobs the engine refuses, a latent honesty gap. The data they need already exists (`chunks.created_at`, `chunks.document_id`), so activation is low-risk and high-parity-value. `chunk_content_type` is the cheapest possible seam for the multimodal milestones (M13/M14): shipping the response field now (default `"text"`) means the multimodal work only has to *populate* it, not *reshape the response contract* — avoiding a breaking change later. Surfaced by the Ragie hands-on competitive analysis (their Playground exposes `recency_bias` + `max_chunks_per_document`; their `/retrievals` response carries `chunk_content_type`).

**Definition of Done:**

- [ ] **`recency_bias`** activated end-to-end: the vector retriever's fail-fast for `recency_bias` is removed; `chunks.created_at` is selected in `build-retrieve-sql`; a **documented, bounded, deterministic time-decay** re-weights `score` (formula + half-life recorded in an ADR; never produces negative or unbounded scores; a chunk with no meaningful age delta is unaffected). Wired on `/v1/retrievals` + `/v1/answers` + SDK `RetrievalParams`/`AnswerParams` + OpenAPI + analytics (`recency_bias` recorded on the query event).
- [ ] **`max_chunks_per_document`** activated end-to-end: the vector retriever's fail-fast is removed; the cap is enforced (window/`row_number` in SQL OR a deterministic post-retrieval cap that preserves score order) so no document contributes more than N chunks; `top_k` semantics documented (cap applied before `top_k` truncation). Wired on both endpoints + SDK + OpenAPI + analytics.
- [ ] **`chunk_content_type`** added to `ScoredChunkSchema` (response) with default `"text"`, sourced without a heavy migration where possible (chunk `metadata.content_type` if present, else `"text"`); the plan's ADR decides column-vs-metadata (parsimony — no migration unless justified). Present on every chunk of both endpoints' responses; SDK response type updated; OpenAPI reflects it.
- [ ] **Parity test** (mirrors M4): asserts the HTTP-accepted retrieval knob-set for `/v1/retrievals` equals the library `RetrieveParams` knob-set (no drift), and that both endpoints accept the two new request knobs identically.
- [ ] **Negative + edge cases** (per `rules/testing.md § 4.1`): `recency_bias` on an empty result set (no-op, no crash); `max_chunks_per_document` = 1 (each document at most once) and > available (no-op); invalid values rejected with a typed 4xx at the HTTP boundary (not the library); recency-decay is deterministic under a fixed injected clock (no wall-clock in the unit test).
- [ ] **Isolation preserved:** the new knobs never widen tenant scope — `workspace_id` filtering is unchanged; a cross-tenant test still passes.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** M4 (filter-parity — the parity-test pattern + the retrieval-knob wiring precedent) + M5 (analytics — to record the new flags). Both `[x]`. Independent of M6–M9.
**milestone_id:** `M10`
**New risks:** (1) **Time-decay distorting relevance** (a recency bias that buries a highly-relevant old chunk) — mitigated by an OFF-by-default flag + a bounded/documented decay + an eval check (M2 harness) that `recency_bias=false` behavior is byte-identical to today. (2) **`chunk_content_type` scope-creep into a full multimodal migration** — mitigated by the parsimony ADR: ship the response field defaulting to `"text"`, no enum/column unless a concrete second value exists (YAGNI; M13/M14 own the real values). (3) **`max_chunks_per_document` interacting badly with `top_k`/rerank ordering** — mitigated by documenting the application order (cap → top_k → rerank) + a test asserting it. (4) **Activating a deferred knob surfaces a latent retriever bug** — mitigated by TDD RED tests written against the previously-rejected inputs before removing the fail-fast.

---

## M11 — [x] Ingest robustness pack — document versioning + `external_id` re-ingest + granular lifecycle webhooks

**Objective:** Close the ingest-robustness gaps vs the RaaS field (Ragie: documents carry a `Version`; re-ingest updates in place; granular webhook events). An **honesty-first, EXTEND-not-reinvent** milestone (verified 2026-07-03 against the code): looprag ALREADY ships (a) HMAC-SHA256 **signed** webhooks (`packages/api/src/server/webhooks/webhook-signing.ts`, header `x-loopscale-webhook-signature`, per-endpoint `secret`), (b) worker-emitted lifecycle webhooks on every status transition (`webhook-delivery-writer.ts` → `document.status_changed`), and (c) TWO idempotency axes with return-existing + ON-CONFLICT race recovery (`documents.ts:279-324` — `sha256_hash` content-dedupe + client `idempotency_key`). M11 does NOT rebuild any of that. It delivers the THREE genuine gaps: (1) a **`version`** column on `documents` (absent today); (2) **`external_id`-driven re-ingest** — POSTing to an ingest route with an existing `(collection_id, external_id)` and *changed content* UPDATES the document in place and increments `version` (rather than a bare unique-violation), while unchanged content (sha256 match) stays an idempotent no-op; (3) **granular lifecycle webhook events** — refine the single `document.status_changed` into `document.ready` / `document.failed` and add a `document.version_created` event on a re-ingest version bump, reusing the existing signed-delivery + outbox infra. **Zero new runtime dependencies.**

**Why now:** external_id is already a stored, uniquely-indexed field (`documents_collection_external_id_unique`) but has NO return/update path (unlike the other two idempotency axes) — so a client that re-sends its own document with a new revision hits a raw unique violation instead of getting a clean new version. That is the exact "update my document" workflow Ragie's `Version` column serves. Versioning + external_id are one coherent unit: `external_id` is the stable cross-version identity; `version` counts revisions. Granular events let subscribers react to `ready`/`failed`/`version_created` distinctly (Ragie/Stripe/svix event-taxonomy convention) instead of parsing `old_status`/`new_status` out of one opaque event. Surfaced by the hands-on Ragie competitive analysis (`.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`) + the M11 pre-flight code audit.

**Definition of Done:**

- [ ] **`version`** integer column added to `documents` (default 1, NOT NULL), via a journaled additive drizzle migration; surfaced on the document read/response shape + SDK type + OpenAPI. Existing rows backfill to 1.
- [ ] **`external_id` re-ingest = new version:** the raw ingest handler gains a `checkExternalId` return/update path (mirroring the `checkContentHash` / `checkIdempotencyKey` pattern at `documents.ts:279-324`): when `(collection_id, external_id)` already exists AND the new content differs (sha256 mismatch), the document is UPDATED in place — content replaced, `version` incremented, `updated_at` bumped, re-queued for ingest — and returned `200`; when content is unchanged (sha256 match) it is an idempotent no-op `200`; the `(collection_id, external_id)` unique-violation race is recovered (return-existing), never bubbles as `500`.
- [ ] **Granular webhook events:** `statusTransitionToEventType` maps `processing→ready` → `document.ready`, `processing→failed` → `document.failed` (retain `document.status_changed` OR migrate — decided in an ADR); a NEW `document.version_created` event fires when a re-ingest bumps `version`. All new events flow through the EXISTING signed delivery worker (no new signing code) + the webhook payload Zod schema + the registerable-event enum. A webhook subscriber test asserts a re-ingest yields a signed `document.version_created` delivery.
- [ ] **Idempotency invariants preserved:** the three axes (`sha256_hash`, `idempotency_key`, `external_id`) compose without ambiguity; a documented precedence order + a test matrix (same sha256 → no-op; same external_id + new content → version bump; same idempotency_key → return-existing).
- [ ] **Negative + edge cases** (`rules/testing.md § 4.1`): re-ingest to a non-existent external_id creates v1; concurrent re-ingest of the same external_id (race) resolves to one winner + a recovered return (no duplicate, no 500); a version bump on a `deleting` document is refused; invalid external_id type → typed 4xx at the boundary.
- [ ] **Isolation preserved:** external_id uniqueness + version bump are scoped by `workspace_id` + `collection_id`; a cross-tenant test proves tenant A cannot version/overwrite tenant B's document via a colliding external_id.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; migration applied + proven against real Postgres; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** none new (extends the shipped ingest + webhook infra). Independent of M10. `[x]` prerequisites: the webhook outbox (`r6-api-webhook-outbox`) + documents ingest (R4.1.3) already shipped.
**milestone_id:** `M11`
**New risks:** (1) **Re-ingest data loss** (an in-place update overwrites a document a caller did not mean to replace) — mitigated by requiring an explicit `external_id` match (never sha256/idempotency_key) to trigger versioning, keeping `version` history intent-visible, and an ADR on update-in-place vs immutable-version-chain (chosen: in-place counter for v1; immutable chain deferred — YAGNI until a caller needs rollback). (2) **Event-taxonomy break** (subscribers on `document.status_changed` break if it is removed) — mitigated by an ADR decision to EITHER keep `document.status_changed` alongside the granular events OR version the webhook contract; a subscriber-compat test. (3) **Three-axis idempotency ambiguity** (which axis wins when two collide) — mitigated by a documented precedence + a test matrix. (4) **Concurrent re-ingest race** on `(collection_id, external_id)` — mitigated by reusing the proven ON-CONFLICT race-recovery pattern already used for sha256/idempotency_key.

---

## M12 — [x] Connector foundation + Google Drive (OAuth) — pluggable data-source ingest

**Objective:** Open the **platform** direction of the V2 roadmap (Ragie leads with 18 native connectors + `$250/connector` monetization; hands-on analysis `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`). Deliver the **connector foundation** — a domain `Connector` interface (DIP: the domain declares the contract, adapters implement per source), the **sync + scheduling** primitive (discover sources → fetch → dedup → ingest → incremental re-sync), and **Google Drive** as the first reference connector (OAuth). This is a **deliberate strategic pivot** from the pure-primitive positioning ([[project-rag-primitive-not-orchestrator]] reversed on 2026-07-03) toward a RAG platform, WITHOUT sacrificing looprag's answer-quality lead (Self-RAG / CRAG / web-fallback) or edge-enforced Model-B isolation — connectors ADD an ingestion surface, they do not replace the answer primitive.

**Why now:** M11 just made ingest idempotent by the caller's own `external_id` (unchanged content = no-op; changed = version bump) — which is exactly the primitive an incremental connector re-sync needs (a Drive file maps to a stable `external_id`; a re-sync that finds it unchanged is a no-op, changed bumps the version). So the connector foundation builds directly on M11. Google Drive is the headline OAuth connector; picking it first forces the framework to solve OAuth + credential handling + incremental sync (Drive `changes` API + page token) up front, so later connectors (Notion/Slack/S3) inherit a battle-tested foundation.

**Architecture boundary — DECIDED BY DISCOVERY (open question, gated on the blueprint):** where OAuth flows + credential vaulting + sync scheduling live — the **looprag data plane** vs the **loop-console/edge** — is NOT pre-decided. The DISCOVER phase MUST investigate how the field structures this (Ragie, LlamaHub/LlamaCloud, Airbyte, Nango, unstructured-io) and the blueprint MUST fix the boundary via an ADR before `/to-plan`. Constraint: keep the looprag data plane lean + tenant-isolated (Model-B); do NOT leak a concrete provider SDK into the domain (DIP — a domain `Connector` port, a Google-Drive adapter).

**Definition of Done:**

- [ ] **DISCOVER blueprint** locks the connector-framework shape + the data-plane-vs-edge boundary for OAuth/credentials/scheduling via an ADR (≥ 2 independent references cited).
- [ ] **Domain `Connector` interface** (DIP) — `discover()` (enumerate sources) / `fetch(sourceRef)` (pull content) / `cursor` (incremental sync token); no concrete provider SDK in the domain layer.
- [ ] **Sync + scheduling primitive** — a connector sync run maps each source to a stable `external_id`, ingests via the M11 re-ingest path (unchanged = no-op, changed = version bump), and persists an incremental cursor so a re-sync only pulls deltas.
- [ ] **Google Drive adapter** — OAuth (authorize + token refresh), `files.list` + export, incremental sync via the Drive `changes` API + page token; credentials handled per the boundary the blueprint fixed (never logged, never returned).
- [ ] **Tenant isolation** — a connector + its credentials + its synced documents are scoped by `workspace_id`; a cross-tenant test proves tenant A's connector cannot read/sync into tenant B.
- [ ] **Failure scenarios** (`rules/testing.md § 4.1`) — OAuth token expired/revoked → typed error + re-auth path; Drive API 429/5xx → backoff, no partial-corrupt sync; a deleted source file → the connector marks the document (delete or tombstone, decided in the plan).
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never committed; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M11** (external_id re-ingest = the idempotent re-sync primitive). Cross-repo coordination with **loop-console/loopscale-workspace** IF the blueprint places OAuth/creds/scheduling at the edge.
**milestone_id:** `M12`
**New risks:** (1) **Scope explosion** (OAuth + creds + sync + Drive in one milestone) — mitigated by making M12 the FOUNDATION + ONE connector; Notion/Slack/S3 are M13+. (2) **Secret handling** (OAuth tokens are credentials) — mitigated by the boundary ADR + never-log/never-return invariants + a security review lens. (3) **Platform-drift** (the data plane accreting platform concerns) — mitigated by the DIP boundary + the discovery-decided edge split. (4) **Positioning reversal** (contradicts the documented primitive stance) — accepted + recorded ([[project-connectors-platform-pivot]]); looprag keeps its answer-quality + isolation edge.

---

## M13 — [x] Second OAuth connector (Notion) — prove the Connector framework generalizes

**Objective:** Add **Notion** as the second OAuth connector, reusing the M12 `Connector` foundation end-to-end (credential vault, OAuth refresh service, sync worker, cursor, `resolveIngest`) — the ONLY new code should be a `NotionConnector` adapter + a Notion provider descriptor + the Notion OAuth token exchange. This proves the DIP boundary (`Connector` port) generalizes beyond one provider and unlocks the connector catalogue (M14+). Grounded in the same references (Nango's `providers.yaml` is multi-provider by design).

**Why now:** M12 shipped the foundation + Google Drive. A framework claimed to be "pluggable" is unproven with one plugin. Notion is the natural second (OAuth2, a `search`/`blocks` content API, an incremental cursor) and a high-demand knowledge source. If adding Notion requires touching the vault / sync / route core, the M12 abstraction was wrong — this milestone is the test.

**Definition of Done:**

- [ ] **`NotionConnector` adapter** (infra) implementing the domain `Connector` port — `discover` (Notion `search` + pagination cursor) / `fetch` (page `blocks` → text); no core/vault/sync changes required beyond registering the provider.
- [ ] **Notion provider descriptor** (authorize/token URLs, scopes) + Notion OAuth token exchange (reuse the `TokenRefresher` port shape; Notion tokens are long-lived — document the refresh semantics vs Google).
- [ ] **Reuse proof:** the credential vault, `connections` table, sync worker, cursor, and `resolveIngest` are used UNCHANGED (a diff review shows the new code is an adapter + descriptor + route wiring, not core edits).
- [ ] **Incremental sync + isolation + failure scenarios** mirror M12 (unchanged=no-op / changed=version bump via `external_id`; workspace-scoped; token revoked / API 429 / removed page handled with typed errors); real-PG isolation test.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never logged/returned; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** (the Connector foundation). `notionhq/client` (or raw REST) evaluated at `/deps-audit`.
**milestone_id:** `M13`
**New risks:** (1) **Framework leak** — if Notion needs a vault/sync change, the M12 abstraction is wrong; mitigated by treating any core edit as a design-review trigger. (2) **Notion token semantics differ** (long-lived, no refresh) — the `TokenRefresher` port must tolerate a no-refresh provider; documented. (3) **Content shape** — Notion blocks → text extraction fidelity; a fidelity test.

---

<!-- Connector-catalogue V3 (M14–M18) — added 2026-07-03. Grounded in the cross-market
     demand analysis `.claude/knowledge-base/competitive/rag-connectors-demand-2026-07-03.md`
     (3 segments, ~16 players). looprag has 2 of the "table-stakes 7" (Google Drive M12,
     Notion M13); these milestones close the highest-demand gaps AND generalize the M12
     framework across BOTH auth axes: OAuth-refresh (M14/M17/M18), non-OAuth API-key/IAM
     (M15), and no-auth crawl (M16). Sequenced by demand × auth-model coverage. -->

## M14 — [x] Microsoft 365 connector (SharePoint + OneDrive via MS Graph)

**Objective:** Add a **Microsoft 365** connector (one MS Graph OAuth app covering **both OneDrive and SharePoint**) reusing the M12 `Connector` foundation UNCHANGED — a `Microsoft365Connector` adapter + a `microsoft365` provider descriptor + the Microsoft Entra OAuth token exchange. Files map to documents by Graph `driveItem.id` (= `external_id`) via the M11 re-ingest primitive; incremental sync via the Graph **delta query** (`/delta` link ≈ Drive's `changes` cursor). This is the #1 enterprise-demanded source in the research (present in every selective cloud-RAG product — AWS/Azure/Google) and the same OAuth2-refresh pattern as Google Drive, so the framework risk is near-zero.

**Why now:** SharePoint/OneDrive is the single most universally demanded enterprise knowledge source (research: #1 across AWS Bedrock, Azure, Google, Glean, Sana). It is OAuth2-with-refresh — the pattern M12/Google Drive already proved — so it is the highest-ROI single build and the first Microsoft-ecosystem source looprag can offer.

**Definition of Done:**

- [ ] **`Microsoft365Connector` adapter** (infra) implementing the domain `Connector` port — `discover` (Graph `/me/drives` + `driveItem` listing with `/delta` cursor, both OneDrive personal + SharePoint document libraries) / `fetch` (download + text extraction, reusing the M8 format pipeline for docx/pptx/xlsx/pdf). Text-first; binary skipped gracefully.
- [ ] **`microsoft365` provider descriptor** (Entra authorize/token URLs, `offline_access` + `Files.Read.All`/`Sites.Read.All` scopes) + token exchange reusing the `TokenRefresher` port UNCHANGED (Microsoft issues refresh_tokens — same axis as Google).
- [ ] **Reuse proof:** credential vault, `connections` table, sync worker, cursor, `resolveIngest`, `OAuthTokenService` used UNCHANGED — a diff review shows only an adapter + descriptor + connect route + one `connectorFactory` branch (the M13-proven shape).
- [ ] **Incremental + isolation + failure scenarios:** delta-cursor incremental (unchanged=no-op / changed=version bump via `external_id`); workspace-scoped; token revoked / Graph 429 throttling (honor `Retry-After`) / removed item / drive-permission-lost handled with typed errors; real-PG cross-tenant isolation test.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb `rag:write` scope + fail-closed vault; secrets never logged/returned; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** (Connector foundation) + **M13** (framework-generalization proof). MS Graph accessed via raw REST or `@microsoft/microsoft-graph-client` — evaluated at `/deps-audit`. Text extraction reuses **M8** (document format breadth).
**milestone_id:** `M14`
**New risks:** (1) **OneDrive vs SharePoint drive discovery** — SharePoint document libraries are drives under sites; enumerating the right set without over-fetching is fiddly (mitigate: scope to explicitly connected sites/drives, documented). (2) **Graph throttling (429 + `Retry-After`)** is stricter than Google's — the sync must honor backoff without advancing the cursor (typed error + test). (3) **Large binary files** — cap fetch size + skip non-extractable types (reuse M8 boundaries).

---

## M15 — [x] Amazon S3 connector — prove the framework generalizes to NON-OAuth (IAM/API-key) auth

**Objective:** Add an **Amazon S3** source connector reusing the M12 sync/`resolveIngest`/isolation foundation, but authenticated by **IAM access-key/secret (or role ARN) — NOT OAuth**. This proves the `Connector` framework generalizes across the *other* auth axis (M13 proved OAuth-no-refresh; this proves no-OAuth-at-all: the `OAuthTokenService` + `TokenRefresher` become optional, the vault stores static credentials). Objects map to documents by S3 key (= `external_id`); incremental sync via object `ETag`/`LastModified` listing (`ListObjectsV2` continuation token = cursor). S3 is a table-stakes "dump your docs in a bucket" source present across AWS/Glean/Sana/Unstructured/Vectorize.

**Why now:** Every serious RAG platform ships object-storage ingestion (research: S3 in 4/5 SaaS, top of ETL, AWS-native). More importantly, looprag has proven only OAuth connectors — a non-OAuth connector is the design test that the credential vault + sync are auth-model-agnostic. If S3 forces an OAuth-shaped change to the core, the abstraction leaked.

**Definition of Done:**

- [ ] **`S3Connector` adapter** (infra) implementing the domain `Connector` port — `discover` (`ListObjectsV2` with prefix filter + continuation-token cursor, `LastModified`/`ETag` watermark) / `fetch` (`GetObject` → text via the M8 format pipeline). Bucket + prefix are per-connection config.
- [ ] **Static-credential path:** an `s3` provider descriptor with `authMode: 'api-key'` (not oauth2); the connect route stores the encrypted access-key/secret (or role config) in the SAME vault; the sync skips the `OAuthTokenService` for non-OAuth providers (the token service is proven OPTIONAL — the one framework seam this milestone adds, if any).
- [ ] **Reuse proof:** the vault, `connections` table, sync worker, cursor, `resolveIngest`, isolation store used UNCHANGED; a diff review shows the only new framework touch is making the OAuth token step conditional on `authMode` (documented as the deliberate non-OAuth seam).
- [ ] **Incremental + isolation + failure scenarios:** `ListObjectsV2` continuation cursor incremental; workspace-scoped; invalid credentials (403) / bucket-not-found (404) / throttling (503 SlowDown) / deleted object handled with typed errors; real-PG cross-tenant isolation test; static credentials encrypted at rest.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb `rag:write` scope + fail-closed vault; secrets never logged/returned; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** (foundation) + **M13** (generalization proof). `@aws-sdk/client-s3` evaluated at `/deps-audit`. Text extraction reuses **M8**.
**milestone_id:** `M15`
**New risks:** (1) **The non-OAuth seam** — making the token step conditional on `authMode` is the first genuine core edit since M12; scope it minimally and cover with a test that OAuth providers are byte-unchanged. (2) **Static credential rotation** — no refresh; a revoked key fails-closed to `error` on next sync (same posture as Notion revocation; documented, no re-auth path in this milestone). (3) **Large buckets** — bound the listing per run + resume via cursor (no unbounded memory).

---

## M16 — [x] Web-crawler / URL connector — the no-auth "any public page → text" source

**Objective:** Add a **Web-crawler / URL** source connector — the one source category every cloud RAG product offers (AWS Web Crawler, Cloudflare Website, Google web, Glean web-history) and the only **no-auth** connector. A `WebCrawlerConnector` implementing the `Connector` port: `discover` crawls from a seed URL / sitemap within a same-domain frontier (bounded depth + page budget) mapping each page URL to `external_id`; `fetch` returns cleaned text (HTML → readable text, reusing an existing extraction lib). Incremental via `Last-Modified`/`ETag`/content-hash (the M11 sha256 no-op already dedups unchanged pages). Proves the framework needs NEITHER OAuth NOR a stored credential (the vault is optional for a public-web source).

**Why now:** Web/URL is a distinct, universally-shipped source category (research: present in AWS/Cloudflare/Google/Glean + Firecrawl/Apify as dedicated products). It rounds out the auth-model coverage (no-auth) and unlocks "point looprag at our docs site" — a common first RAG use case with zero connector setup.

**Definition of Done:**

- [ ] **`WebCrawlerConnector` adapter** implementing the `Connector` port — `discover` (BFS crawl frontier: seed URL(s) or sitemap.xml, same-registrable-domain constraint, configurable `max_depth` + `max_pages` budget, `robots.txt` respected) / `fetch` (HTTP GET → HTML→text via an existing readability/extraction dep). URL = `external_id`.
- [ ] **No-credential path:** a `web` provider descriptor with `authMode: 'none'`; the connect route stores only crawl config (seed, depth, page budget) — NO secret in the vault; the sync skips both the token service AND credential decryption for `authMode: 'none'` providers.
- [ ] **Reuse proof:** sync worker, cursor, `resolveIngest` (sha256 no-op = unchanged-page dedup), isolation store UNCHANGED; the only framework touch is the `authMode: 'none'` branch (shared with / extending the M15 conditional-auth seam).
- [ ] **Bounded + isolation + failure scenarios:** crawl is bounded (depth + page cap enforced, no infinite frontier); `robots.txt` + same-domain honored (no SSRF to internal hosts — block private IP ranges / metadata endpoints); per-page 404/timeout/non-HTML handled with typed errors (one bad page never aborts the run); workspace-scoped; real-PG isolation test.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb `rag:write` scope; SSRF guard tested (private-range/localhost/metadata blocked); CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** (foundation) + **M15** (the conditional-auth seam — `authMode: 'none'` extends `authMode: 'api-key'`). An HTML→text extraction dep (readability-style) evaluated at `/deps-audit`.
**milestone_id:** `M16`
**New risks:** (1) **SSRF** — a crawl frontier is attacker-adjacent (a connected seed could redirect to `169.254.169.254`); the guard MUST block private IP ranges + cloud metadata endpoints + `localhost`, tested as a negative case (this is the load-bearing security risk of this milestone). (2) **Unbounded frontier** — depth/page caps + same-domain constraint are non-negotiable; a runaway crawl is a resource-exhaustion bug. (3) **Extraction fidelity** — HTML→text quality varies; text-first, boilerplate-stripped, documented.

---

## M17 — [x] Slack connector — highest-value conversational knowledge (OAuth2 bot token)

**Objective:** Add a **Slack** connector reusing the M12 foundation — a `SlackConnector` (`discover` lists channels the bot is in + messages via `conversations.history`/`conversations.replies` with pagination cursor; `fetch`/map each message-thread to text) + a `slack` provider descriptor (Slack OAuth2, bot token, `channels:history`/`channels:read` scopes). Messages/threads map to `external_id` (channel+ts); incremental via the `oldest` timestamp watermark. Slack is the top conversational-knowledge source across the ETL + enterprise segments.

**Why now:** Conversational knowledge (decisions, tribal knowledge) lives in Slack; it is the highest-value non-document source (research: top of ETL + enterprise segments, 3/5 SaaS). It is OAuth2 (bot-token flavor) — a mild variation on the proven OAuth path (token is long-lived like Notion, so it reuses the M13 no-refresh far-future-expiry pattern).

**Definition of Done:**

- [ ] **`SlackConnector` adapter** implementing the `Connector` port — `discover` (`conversations.list` for joined channels + `conversations.history`/`.replies` with `next_cursor` pagination + `oldest` watermark) / `fetch` (message + thread → text; resolve user/channel mentions best-effort). `external_id` = `{channel}:{thread_ts}`.
- [ ] **`slack` provider descriptor** (Slack authorize/token URLs, bot scopes) + token exchange reusing the OAuth path; Slack bot tokens are long-lived → reuse the **M13 no-refresh far-future-expiry** semantics UNCHANGED.
- [ ] **Reuse proof:** vault, sync, cursor, `resolveIngest`, isolation, `OAuthTokenService` UNCHANGED — adapter + descriptor + connect route + `connectorFactory` branch only.
- [ ] **Incremental + isolation + failure scenarios:** `oldest`-watermark incremental (unchanged=no-op); workspace-scoped; token revoked / Slack 429 (Tier rate limits + `Retry-After`) / channel-left / message-deleted handled with typed errors; real-PG cross-tenant isolation test.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb `rag:write` scope + fail-closed vault; secrets never logged/returned; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** + **M13** (no-refresh token pattern is directly reused). Slack Web API via raw REST or `@slack/web-api` — evaluated at `/deps-audit`.
**milestone_id:** `M17`
**New risks:** (1) **Slack rate limits are per-method tiered** (some as low as ~1 req/min) — the sync must pace + honor `Retry-After` without advancing the cursor; test. (2) **Mention/entity resolution** — raw messages contain `<@U123>`/`<#C456>` — decide fidelity (best-effort resolve vs raw), documented. (3) **Thread pagination depth** — bound reply fetches to avoid unbounded calls on huge threads.

---

## M18 — [x] Atlassian connector (Confluence + Jira) — one OAuth app, two content types

**Objective:** Add an **Atlassian** connector covering **both Confluence (pages/spaces) and Jira (issues)** behind ONE Atlassian OAuth 2.0 (3LO) app, reusing the M12 foundation. A `ConfluenceConnector` + `JiraConnector` (or one `AtlassianConnector` with a content-type switch) implementing the `Connector` port; Confluence pages → text (storage-format → plain), Jira issues → text (summary+description+comments). `external_id` = page id / issue key; incremental via Confluence `lastModified` / Jira `updated` (CQL/JQL `updated >= watermark`). Confluence is a table-stakes enterprise wiki; Jira is the paired issue source — both in the top tier across all three research segments.

**Why now:** Confluence + Jira are the canonical enterprise wiki + issue tracker (research: Confluence 5/5 SaaS + top enterprise; Jira 3/3 segments). A single Atlassian OAuth app covers both, so shipping them together is disproportionately efficient — the highest connector-per-integration-effort ratio remaining.

**Definition of Done:**

- [ ] **Confluence path:** `discover` (spaces + pages via REST/`/wiki/rest/api/content` with `start`/`limit` cursor + `lastModified` watermark) / `fetch` (storage-format body → plain text). `external_id` = page id.
- [ ] **Jira path:** `discover` (issues via JQL `updated >= {watermark}` search + pagination) / `fetch` (summary + description + comments → text). `external_id` = issue key.
- [ ] **`atlassian` provider descriptor** — Atlassian OAuth 2.0 (3LO) authorize/token URLs, `read:confluence-content.all` + `read:jira-work` scopes, `offline_access` for refresh; token exchange reuses the `TokenRefresher` port (Atlassian issues refresh_tokens — the Google axis). One descriptor, a `content_kind` (confluence|jira) per connection or per connect call.
- [ ] **Reuse proof:** vault, sync, cursor, `resolveIngest`, isolation, `OAuthTokenService` UNCHANGED — two adapters (or one with a switch) + descriptor + connect route + `connectorFactory` branch(es) only.
- [ ] **Incremental + isolation + failure scenarios:** watermark incremental for both (unchanged=no-op); workspace-scoped; token revoked / Atlassian 429 / page-or-issue-deleted / permission-lost handled with typed errors; real-PG cross-tenant isolation test for at least one Atlassian connection.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb `rag:write` scope + fail-closed vault; secrets never logged/returned; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M12** + **M13**. Atlassian Cloud REST APIs via raw REST — evaluated at `/deps-audit`. Confluence storage-format→text extraction (reuse M8 where applicable).
**milestone_id:** `M18`
**New risks:** (1) **Two content models under one descriptor** — Confluence pages vs Jira issues have different shapes/cursors; keep the adapters distinct behind the shared port (avoid a god-adapter). (2) **Atlassian 3LO cloudid resolution** — the accessible-resources call adds a step to the token flow; document + test. (3) **Confluence storage-format** (XHTML-ish) → text fidelity; text-first, macros stripped, documented.

---

## M19 — [x] GraphRAG Stage 1 — eval-harness + pgvector entity/edge store + cheap extraction (prove-before-build)

**Objective:** Build the measurement + storage foundation that DECIDES the GraphRAG go/no-go with data — no graph retriever yet. Three deliverables from the `graphrag-sota` blueprint (SHIPPABLE 98.2): (a) a **stratified eval-harness** (local-fact / global-sensemaking / multi-hop query sets + a metric that scores any `Retriever` against the current hybrid+rerank baseline), extending the M2 harness; (b) a **plain-pgvector** `graph_entities` + `graph_edges` store (workspace-scoped, entity embedding, `source_chunk_ids[]` on edges) — NO Neo4j / NO Apache AGE (proven unnecessary: MS graphrag clusters in-process, LightRAG keeps vectors in plain pgvector tables — blueprint Corner 2/4); (c) a **cheap extraction stage** (NLP / co-occurrence / noun-phrase, NOT a per-chunk LLM call — the ~75% indexing-cost driver the blueprint's D2 defers) wired into ingest behind a flag, idempotent and merge-by-name to fit M11 sha-dedup.

**Why now:** the DISCOVER blueprint recommends **GO-STAGED**; the honest risk (arXiv:2506.05690 — GraphRAG frequently loses outside relational queries) makes the eval the load-bearing gate. This stage is cheap, reversible, and produces the evidence that ratifies or kills Stage 2. **Bounded retrieval-quality only** — this is NOT the multi-hop orchestration the `## Out of scope` reserves for the consuming Agent (that boundary stands).

**Definition of Done:**

- [ ] **Eval-harness:** stratified query set (local-fact / global-sensemaking / multi-hop) + metric (faithfulness / recall@k) scoring any `Retriever` vs the current hybrid+rerank baseline; extends the M2 harness; query strata seeded from real analytics (M5) where possible.
- [ ] **Storage:** `graph_entities` (id, workspace_id, collection_id, name, type, embedding `vector`) + `graph_edges` (src, dst, type, weight, `source_chunk_ids[]`, workspace_id) tables — workspace-scoped FKs, NO Neo4j/AGE; migration + real-PG isolation test (cross-tenant + at-rest).
- [ ] **Cheap extraction stage:** entity/edge extraction from chunks WITHOUT a per-chunk LLM call; wired into ingest behind a flag; idempotent, merges entities by name (re-ingesting a changed doc UPDATES not DUPLICATES — fits M11 `ON CONFLICT DO UPDATE`); hermetic unit tests.
- [ ] **Baseline recorded:** the current hybrid+rerank eval numbers on the stratified set are captured as the reference Stage 2 must beat.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb scopes + fail-closed; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M2** (eval harness), **M10** (retrieval parity — the baseline retrievers), **M11** (ingest robustness / sha-dedup). Blueprint at `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` — go straight to `/to-plan` citing it (discovery done).
**milestone_id:** `M19`
**New risks:** (1) **Cheap-extraction precision** — co-occurrence/NLP extraction is noisier than LLM extraction; mitigate with a precision gate in the eval (a noisy graph that doesn't beat baseline → NO-GO, which is a valid outcome). (2) **Eval query-set representativeness** — a non-representative set gives a false verdict; stratify from real M5 analytics + document the sampling. (3) **Entity/edge storage growth** — bounded by workspace + collection scoping and an extraction cap per document.

---

## M20 — [x] GraphRAG Stage 2 — graph retriever (recursive-CTE, bounded hop) behind the Retriever port — GATED on Stage-1 eval

**Objective:** Implement `createGraphRetriever(): Retriever` — a **bounded expansion layer**: pgvector cosine over entity/edge embeddings → a **1-2 hop recursive-CTE traversal** (blueprint Corner 4 / D1: no cypher, no AGE) → chunks, behind the existing `Retriever` DIP port at `packages/core/src/domain/retrievers/types.ts` with zero pipeline rewrite (blueprint D4). Exposed as `strategy: 'graph'`, composing with the existing reranker / filter / recency post-retrieval. **GATED:** ship the retriever ONLY if M19's eval proves a win over the hybrid+rerank baseline on the relational strata; otherwise the milestone closes as a documented **NO-GO** (a valid, evidence-backed completion — the eval did its job).

**Why now:** only after Stage 1 provides the store + the eval that justifies (or refutes) the traversal engine. Building the retriever before the eval would be the speculative expense the blueprint's D3 exists to prevent.

**Definition of Done:**

- [ ] **GATE (first DoD item):** M19 eval shows the graph retriever beats the hybrid+rerank baseline on global-sensemaking / multi-hop strata by an agreed margin. If NOT met → close as **NO-GO** with the eval evidence recorded; the remaining DoD items are waived. This gate is non-negotiable (blueprint D3).
- [ ] **`createGraphRetriever()`** implementing the `Retriever` port; `strategy: 'graph'` added; **recursive-CTE traversal with a FIXED, config-capped hop budget (1-2)** — NOT open-ended multi-hop (enforces the `## Out of scope` boundary: bounded expansion, not Agent orchestration).
- [ ] **Composition:** works with reranker / metadata filter / recency-bias / per-doc cap; workspace-scoped; typed errors on traversal failure (fail-closed to vector retrieval).
- [ ] **Proof:** real-PG integration test of the traversal + the M19 eval re-run showing the win (or the NO-GO evidence); hermetic unit tests for the CTE builder + hop-budget cap.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M19** (the store + the eval + the baseline it must beat).
**milestone_id:** `M20`
**New risks:** (1) **Traversal latency** — recursive CTE on a dense graph can be slow; hop budget (1-2) + index on `graph_edges(src)` + `EXPLAIN`-gated query. (2) **Scope drift into multi-hop orchestration** — the hop budget is hard-capped in config and asserted in tests; the retriever is a bounded expansion, never an open-ended reasoner (out-of-scope boundary). (3) **NO-GO outcome** — treated as a valid completion, not a failure; the evidence closes the GraphRAG question honestly rather than shipping an unproven engine.

---

## M21 — [x] Expose 100% of the RAG capability on the SDK & MCP surfaces (connectors + analytics + document lifecycle parity)

**Objective:** Close the surface-exposure gap the dogfood total-program audit found: make **every** looprag RAG capability reachable through the two programmatic surfaces this repo ships — `looprag-sdk` and `looprag-mcp` — with the **connectors platform (12 providers)** as the headline. Today connectors live ONLY at the raw HTTP API (`/v1/connectors/*`); a typed-SDK user or an MCP agent cannot connect a data source at all. This milestone adds the missing SDK resource + MCP tools and proves parity via the dogfood harness (`ctx.sdk` + `ctx.mcp`), so a source can be connected, synced, and queried without hand-crafting HTTP. Scope is looprag-owned surfaces; the UI half (dashboard page + BFF proxy) is loop-console #191, a separate roadmap tracked as a cross-repo companion.

**Why now:** the connectors platform (this repo's M12–M18) shipped the API + sync worker but the SDK/MCP surface work was never scoped — the 2nd-largest API surface is stranded, discovered empirically by the 2026-07-11 surface audit (issues looprag #97, loop-console #191). A shipped platform with no user-facing surface is invisible value; exposing it is additive (the resource/tool shapes already exist for the other 10 groups) and unblocks the UI track.

**Definition of Done:**

- [ ] **SDK `connectors` resource** — `client.connectors.connect(provider, { collectionId, credential })` + `.sync(connectionId)` + `.list()` + `.get(id)` + `.delete(id)`, one typed `connect` + a provider descriptor (NOT 12× duplication), mirroring the existing `webhooks.ts` resource shape and wired into `client.ts`. Unit tests per `rules/testing.md` (route-name + payload assertions against the live handler contract, per the "SDK review vs live handlers" convention).
- [ ] **MCP tools** — `connect_source` (provider + collection + credential), `sync_source` (connection id), `list_sources`, and the missing `get_analytics` tool; all use the existing secret-safe error handling (`safeToolCall` / never echo the credential or a raw error). `TOOL_NAMES` drift-guard test updated.
- [ ] **SDK document-lifecycle parity** — confirm/complete SDK coverage of the full API document surface: URL ingest (`createFromUrl`), file/multipart upload, `chunks`, `elements`, and `retry`; add whatever is missing so the SDK is a 1:1 mirror of the `/v1/documents/*` group.
- [ ] **Dogfood parity proof** — extend `s010-connectors` to drive connect/sync via `ctx.sdk` AND `ctx.mcp` (not only `ctx.fetch`), and add a scenario asserting the MCP `get_analytics` tool + the SDK document-lifecycle surface; `pnpm --filter looprag-api dogfood-run` → `DOGFOOD_PASS` on real Postgres. Secrets (OAuth refresh tokens) never appear in evidence files or logs.
- [ ] **Security & quality gates** — credentials pass through the client as a conduit only (the vault stays server-side; nothing logged/echoed — Rule 8); `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; CHANGELOG updated; `/review` = READY_TO_MERGE.
- [ ] **Cross-repo companion tracked** — loop-console #191 (dashboard Connectors page + BFF `/v1/dashboard/rag/connectors` proxy + Documents-page enrichment + Webhooks page) referenced in the plan as the UI half; NOT silently coupled — this milestone is done when the SDK+MCP surfaces are green even if the UI track lands later.

**Dependencies:** **M12** (the Connector foundation — vault, OAuth refresh, sync worker, `Connector` port this milestone exposes) + **M20** (most-recent shipped). The connector-catalogue milestones M13–M18 provide the 12 providers being surfaced.
**milestone_id:** `M21`
**New risks:** (1) **Credential leakage** — connect flows carry OAuth `refresh_token`s; the SDK/MCP surface is a conduit and MUST never log/echo them (asserted by a secrets-scan on dogfood evidence + the MCP `safeToolCall` contract). (2) **12-provider surface breadth** — one generic `connect(provider, …)` with a provider descriptor avoids both a leaky over-generic API and 12× duplication; the shape is validated against the live handler per-provider. (3) **Cross-repo drift** — SDK/MCP parity is proven here; the UI half (loop-console #191) is a separate roadmap explicitly referenced, not implicitly assumed, so this milestone can complete and release independently.

---

## M22 — [x] GraphRAG end-to-end — make the shipped bounded graph retriever user-selectable (`strategy: 'graph'`)

**Objective:** Wire the GraphRAG engine that already shipped in M19/M20 (pgvector graph store + cheap extraction + `createGraphRetriever` recursive-CTE bounded-hop retriever, eval GATE: **GO** on multi_hop recall 0.50→1.00) into the **production query path** so a user can actually select it. Today it is unreachable: the strategy enum is `['vector','keyword','hybrid']` (no `'graph'`), `createGraphRetriever` has **no** production caller (only the offline eval harness), and ingest extraction is off by default. This milestone closes that surface gap — the same "built-but-no-surface" class M21 closed for connectors.

**Why now:** a post-release surface audit (2026-07-11) proved the gap and filed **#99**: a gated-GO capability with zero user surface. The multi_hop retrieval win is inaccessible today. Wiring it is low-risk (engine + eval already exist) and high-value.

**Definition of Done:**

- [ ] **Strategy exposed:** `'graph'` added to `RetrievalStrategySchema` (`packages/core/src/contract/retrieval/strategy.ts`) AND the OpenAPI `strategy` enum in `retrievals.ts` + `answers-stream.ts`; `POST /v1/retrievals` / `/v1/answers` accept `strategy: 'graph'` (no longer 422).
- [ ] **Retriever wired:** `createGraphRetriever` selected at the composition root when `strategy === 'graph'`, composed with reranker / metadata filter / recency-bias / per-doc cap (same post-retrieval chain as the other strategies); **fail-closed to vector** retrieval when the graph store is empty or traversal errors (typed, never a 500 or silent empty).
- [ ] **Extraction reachable:** ingest graph extraction enabled in a controlled, documented way (per-collection opt-in OR default-on with the existing best-effort guard) so the graph store is populated for collections that use `strategy: 'graph'`.
- [ ] **Proven end-to-end via dogfood:** a scenario drives `strategy: 'graph'` over a seeded corpus through **HTTP + `ctx.sdk` + `ctx.mcp`** (the `retrieve`/`ask` MCP tools + the SDK `retrievals`/`answers` resources), asserting a graph-strategy retrieval returns results; `pnpm --filter looprag-api dogfood-run` → `DOGFOOD_PASS`. Mirrors the M21 multi-surface parity proof.
- [ ] **Gate re-run on real data:** the M19 stratified eval re-run against a real seeded corpus, numbers recorded as the post-wiring reference; a NO-GO on real data is a valid outcome (graph stays optional alongside vector/hybrid, never a replacement).
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb scopes + fail-closed preserved; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M19** (graph store + extraction + eval harness) + **M20** (`createGraphRetriever` + the GATE evidence). Both `[x]` — this is pure surface-wiring of shipped components.
**milestone_id:** `M22`
**New risks:** (1) **Empty/sparse graph store** — `strategy:'graph'` on a collection with no extracted entities MUST fail closed to vector retrieval (typed, non-error), asserted by a test. (2) **Extraction cost on default-on** — LLM-free but adds per-ingest work; keep bounded + best-effort (M19 shape); prefer per-collection opt-in if latency regresses. (3) **Real-data NO-GO** — the GATE GO was a small stratified set; real corpora may under-perform on some strata — recorded as valid evidence, graph stays an optional strategy. Scope guard: this exposes the **bounded** (1-2 hop, config-capped) retriever only — NOT the open-ended multi-hop Agent orchestration the `## Out of scope` reserves for the consuming Agent (that boundary stands; M20 already enforces the hop cap).

---

## M23 — [x] Answers honor `strategy` — expose retriever selection on the ask path (`/v1/answers` + `/v1/answers/stream`)

> Added 2026-07-11 by `/roadmap-feature` (slug: `answers-honor-strategy`). See CHANGELOG `[Unreleased] § Added`.

**Objective:** Thread the `strategy` field (`vector` | `keyword` | `hybrid` | `graph`) through the **answer/ask path** so `POST /v1/answers` and `POST /v1/answers/stream` honor the caller-selected retriever — mirroring what M22 delivered on `/v1/retrievals`. Today the answer path honors **no** strategy for **any** strategy: `AnswerRequestSchema` has no `strategy` field and the retriever selection is hardwired. This closes the GraphRAG (and vector/keyword/hybrid) surface **end-to-end** on the ask path, reusing the M22 dispatcher (`createDispatchingRetriever` + `graphWithVectorFallback`) verbatim.

**Why now:** the M22 review (2026-07-11) proved the gap and filed **#100** — M22 wired `strategy` on the retrieval read only, leaving the answer surface partial (the same "built-but-partial-surface" class M21/M22 closed for connectors and graph retrieval). The engine + dispatcher already exist; this is pure surface-wiring, low-risk and high-value.

**Definition of Done:**

- [ ] **Strategy exposed on the ask path:** `strategy` added to `AnswerRequestSchema` **and** the streaming request schema with the same `z.enum(['vector','keyword','hybrid','graph'])` as retrievals; default preserves today's behavior; `POST /v1/answers` + `POST /v1/answers/stream` accept `strategy` (no longer ignored / no 422) — asserted by request-schema + OpenAPI-drift tests (the M22 `retrievalsRouteDefs` drift-guard pattern).
- [ ] **Retriever selected via the M22 dispatcher:** `pipeline.answer` / `answerStream` resolve the retriever through `createDispatchingRetriever` (`graphWithVectorFallback` for `graph`); **fail-closed-to-vector** on empty graph store / traversal error (typed, never a 500 or silent empty). For `/v1/answers/stream`, strategy resolution + fallback complete **before** the first SSE token — a fallback never corrupts the stream (asserted by a streaming test).
- [ ] **Multi-surface parity:** SDK `AnswerParams` / `answers.create` + MCP `ask` tool expose `strategy`; a parity test asserts the answer-path strategy enum == the retrieval-path strategy enum across HTTP + SDK + MCP.
- [ ] **Proven end-to-end via dogfood:** a scenario drives `strategy: 'graph'` through the ask path over a seeded corpus via **HTTP + `ctx.sdk` + `ctx.mcp`** (the `ask` MCP tool + SDK `answers` resource), asserting a graph-strategy answer is produced; `pnpm --filter looprag-api dogfood-run` → `DOGFOOD_PASS`. Mirrors the M22 s015 multi-surface proof.
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb scopes + fail-closed preserved; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M0** (shipped `/v1/answers` + `/v1/answers/stream` + `pipeline.answer`/`answerStream`) + **M22** (shipped the strategy dispatcher + `graphWithVectorFallback` at the composition root). Both `[x]` — pure surface-wiring of shipped components.
**milestone_id:** `M23`
**New risks:** (1) **Streaming fallback corrupting the token stream** — for `/v1/answers/stream`, strategy resolution + `graphWithVectorFallback` (empty graph store / traversal error → vector) MUST complete before the first SSE token; a mid-stream fallback would break the stream — mitigated by resolving the retriever eagerly (pre-generation) + a streaming test asserting a clean stream under the fallback path. (2) **New partial-surface gap (parity drift)** — exposing `strategy` on one surface but not the SDK/MCP `ask` tool would repeat the exact gap this milestone closes — mitigated by a parity test asserting the answer-path enum matches the retrieval-path enum across HTTP + SDK + MCP, plus the dogfood proof driving all three. Scope guard: this threads the **existing bounded** retrievers into the answer path only — NOT the open-ended multi-hop Agent orchestration the `## Out of scope` reserves for the consuming Agent (that boundary stands).

---

## M24 — [x] OKF frontmatter on wiki pages — structured metadata (type/tags/description/timestamp) for filterable retrieval

> Added 2026-07-17 by `/roadmap-feature` (slug: `open-wiki-okf-frontmatter`). See CHANGELOG `[Unreleased] § Added`.

**Objective:** Parse + persist **Open Knowledge Format (OKF v0.1)** YAML frontmatter on wiki pages — `type` (required) + optional `title` / `description` / `tags` / `timestamp` — into `documents.metadata.okf`, surfaced on read and usable as a **filterable-retrieval** axis (Ask/retrieve constrained by `type` and/or `tags`). Aligns wiki pages with the Google-backed vendor-neutral OKF standard so LoopScale wiki bundles are portable + consumable by any OKF consumer, and adds the RAG half of the OKF integration (the link-graph half shipped in the Open Wiki link-graph slice, 2026-07-17).

**Why now:** the Open Wiki link-graph slice (2026-07-17, commits `72f125ca` / `d01305bb` / `3e6f292c`) proved the wiki→GraphRAG integration LIVE (wikilinks → `wiki_page` nodes + `wiki_link` edges, rendered in the GraphRAG explorer). Frontmatter is the small, dependency-free next increment: the community identifies structured frontmatter as exactly the machine-readable metadata that makes an OKF bundle queryable ("AI can parse the `tags`/`type` property and know which domains a note belongs to without parsing the body"). Low-risk — "it's just files".

**Definition of Done:**

- [ ] **Frontmatter parsed + persisted:** a leading `---` YAML block on `POST /v1/wiki/pages` is parsed (safe-load only, size-bounded); `type` required with default `concept` when the block is absent; optional `title`/`description`/`tags`/`timestamp` captured into `documents.metadata.okf`; the body still chunked/embedded. Asserted by create tests (frontmatter present → `okf` metadata; absent → default `type=concept`; malformed → fail-closed to default, never 500).
- [ ] **Surfaced on read:** `GET /v1/wiki/pages/:id` returns the parsed `okf` object; `GET /v1/wiki/pages` list includes `type` + `tags`. Request/response-schema + OpenAPI-drift test (the M22/M23 drift-guard pattern).
- [ ] **Filterable retrieval:** the retrieve/ask path accepts an optional `okf` filter (`type` and/or `tags`) that constrains wiki-page candidates; a test proves the filter narrows the set with no cross-`type` leakage; default (no filter) preserves today's behavior.
- [ ] **Dashboard surface (loop-console):** the `/rag/wiki` create form + page Sheet expose `type`/`tags`/`description` (edit on create, display on read), via `@getloopscale/ui`; no internal terms (product language only).
- [ ] **Proven LIVE in Google Chrome** on `app-dev.getloopscale.com`: create a wiki page carrying OKF frontmatter through the dashboard; confirm `okf` metadata persists + renders + narrows an Ask by `type`/`tags`; screenshot captured. (Standing INQUEBRÁVEL mandate — no delivery without LIVE Chrome proof.)
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **Open Wiki slice-1** (wiki `source_type` + create/list/get — shipped) + **Open Wiki link-graph slice** (frontmatter-less wiki→GraphRAG — shipped 2026-07-17). Both shipped — pure additive metadata; no schema migration (reuses `documents.metadata` jsonb).
**milestone_id:** `M24`
**New risks:** (1) **YAML injection / parser-DoS** — untrusted tenant-authored YAML parsed server-side is a type-confusion + resource-exhaustion surface — mitigated by a size-bounded, safe-load-only parse (no custom tags, no code execution), failing closed to `type=concept` on any parse error, never a 500. (2) **Frontmatter/body delimiter ambiguity** — a `---` used as a horizontal rule mid-document vs a frontmatter fence — mitigated by treating a `---` block as frontmatter ONLY when it is the first non-whitespace bytes of the body (the OKF convention); otherwise it stays body content.

---

## M25 — [x] Wiki Agent — the per-tenant OKF producer that grows + cross-links the wiki (the principal feature)

> Added 2026-07-17 by `/roadmap-feature` (slug: `wiki-agent-okf-producer`). See CHANGELOG `[Unreleased] § Added`.

**Objective:** A per-tenant **Wiki Agent** that walks a source (a RAG collection / connector corpus), drafts **OKF concept pages** (frontmatter-conformant per M24), enriches them with citations back to source chunks, and **auto-maintains the cross-link graph** between concepts. Each wikilink it writes flows through the shipped link-graph feed into `graph_edges` (`wiki_link`), so the wiki **grows itself AND enriches the knowledge graph** with zero human bookkeeping — Karpathy's thesis that "the bookkeeping that causes humans to abandon personal wikis is exactly what LLMs are good at". This is the "agente evolui a wiki" principal feature, per-tenant.

**Why now:** the community-validated producer pattern (`nashsu/llm_wiki` "the LLM auto-maintains the link graph between concepts"; Google's BigQuery **enrichment agent** reference implementation for OKF) + our shipped foundation (link-graph→GraphRAG slice + M24 frontmatter) make the agent the natural capstone. It is the feature named as PRINCIPAL by the project owner.

**Definition of Done:**

- [ ] **Producer run (bounded, idempotent):** an agent run over a chosen source collection drafts N OKF concept pages as `source_type='wiki'` documents (frontmatter per M24), each with ≥ 1 citation to a source chunk; re-running is idempotent — the existing sha256 content-hash skip-gate (`checkContentHash`) is REUSED, NOT reinvented (Rule 9). Asserted by a run test (drafts pages; re-run = zero duplicates).
- [ ] **Auto cross-linking → graph:** the agent inserts wikilinks between related concept pages; a test asserts one run yields ≥ 1 `wiki_page` node + ≥ 1 `wiki_link` edge in the graph store, scoped to the tenant (reusing the shipped `wikiLinkStage` feed).
- [ ] **Drift gate (`lat check`-style):** a check surfaces dangling wikilinks (target page absent) + orphan pages (no inbound/outbound links), exposed on an endpoint + the dashboard so the agent's output is auditable (the community-proven `lat.md` consistency-check pattern).
- [ ] **Injection-safe (FAANG diligence):** wiki content the agent writes from tenant/source input is treated as UNTRUSTED data when later read back into a prompt — a negative test proves an indirect-prompt-injection payload in a source doc does NOT execute/exfiltrate via the agent loop (content is data, never instructions); per-tenant isolation (workspace-scoped, Model B) — no cross-tenant read.
- [ ] **Per-tenant + observable + cost-bounded:** the run is workspace-scoped; runtime metrics (`wiki_agent_pages_drafted`, `wiki_agent_links_written`) emitted (wiring pillar c); token/cost bounded by a fail-closed ceiling (the M22 extraction-cap pattern).
- [ ] **Proven LIVE in Google Chrome** on `app-dev.getloopscale.com`: trigger a Wiki Agent run for a tenant collection; watch it draft cross-linked OKF pages; see the wiki graph grow in the `/rag/graphrag` explorer; screenshot captured. (Standing INQUEBRÁVEL mandate.)
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M24** (OKF frontmatter — the agent produces frontmatter-conformant pages) + **Open Wiki link-graph slice** (the `wikiLinkStage` feed — shipped 2026-07-17) + **M19/M22** (GraphRAG entity store + retriever — shipped). M24 MUST be `[x]` before M25 starts.
**milestone_id:** `M25`
**New risks:** (1) **Indirect prompt injection via the agent-maintained KB** — the highest-severity risk the OKF community flags ("an agent-updated knowledge base is a real attack surface: if an agent writes from untrusted input, a bundle becomes a vector for indirect prompt injection") — mitigated by treating wiki content as untrusted data on read-back, a dedicated injection negative-test, and strict per-tenant isolation (no cross-tenant read/write). (2) **Nondeterministic quality / frozen mistakes** — "a bad summary or vague link becomes context for later questions" (community caveat); the wiki is a living draft, not a deterministic compiler — mitigated by the drift gate (surfaces dangling/orphan links), citations-required (every drafted claim links to a source chunk), and a **bounded fixed-policy** producer run (NOT open-ended multi-hop query orchestration). Scope guard: the Wiki Agent is an OFFLINE content PRODUCER, materially distinct from the query-time internal RAG agent the `## Out of scope` rejects — see the scope-clarifying note in that section (added 2026-07-17).

---

## M26 — [ ] OKF directory structure — path/categories + deterministic index.md + agent-written log.md + OKF bundle export

> Added 2026-07-17 by `/roadmap-feature` (slug: `okf-directory-structure`). See CHANGELOG `[Unreleased] § Added`.

**Objective:** Add the OKF **directory conventions** to the Open Wiki as a VIRTUAL tree over the flat
store (no physical nesting): a `path`/`categories` field in the OKF frontmatter, a DETERMINISTICALLY
generated `index.md` per category (progressive disclosure built purely from each page's `description`
— zero LLM), a `log.md` changelog the Wiki Agent writes at the end of each run, and an **OKF bundle
export** that materializes the virtual tree into a real directory tree (`.md` files with re-serialized
OKF frontmatter + the generated index.md/log.md), consumable by Google's OKF visualizer / OpenWiki.

**Why now:** M24 (frontmatter with `description`) + M25 (the Wiki Agent + its runs) make the directory
conventions nearly free — `index.md` is deterministic from `description` (exactly as LangChain's
**OpenWiki 0.2** describes, 2026-07-16: "deterministically generate the index.md files by extracting
the description field from the front matter"), and `log.md` is a few lines in the agent. The community
adopted OKF for precisely this — "when a wiki has hundreds of files, structure becomes important for
discovery, updates, search and review". This closes OKF interoperability (export → the Google visualizer).

**Definition of Done:**

- [ ] **`path`/`categories` on frontmatter:** parsed into `documents.metadata.okf.path` (+ `categories`); surfaced on read; a malformed/absolute/`..` path is normalized to a safe relative path (fail-closed). Tests: present → persisted; traversal payload → sanitized.
- [ ] **Deterministic `index.md`:** `GET /v1/wiki/index?collection_id=[&path=]` returns a progressive-disclosure index grouped by category — each entry = page title + its `description` — generated PURELY from frontmatter (no LLM, no chunk read). Test: the index lists the right pages per category with descriptions; regenerating is byte-identical.
- [ ] **Agent-written `log.md`:** a Wiki Agent run appends a dated changelog block (`## <date>` + `Created`/`Updated [[page]]` lines) to a `log.md` wiki artifact; `GET /v1/wiki/log?collection_id=` returns it. Test: a run produces a dated log entry naming the pages it drafted.
- [ ] **OKF bundle export:** `GET /v1/wiki/bundle?collection_id=` streams a tarball (`.tar.gz`) whose entries are the materialized directory tree (paths from the `path` field), each page a `.md` file with its OKF frontmatter re-serialized, plus the generated `index.md` + `log.md`. Zip-slip-safe (entry paths normalized within root). Test: the bundle round-trips a page's frontmatter + contains the index at the right level; no entry escapes the root.
- [ ] **Dashboard (loop-console):** a category/tree navigation on `/rag/wiki` + an index view; no internal terms; `@getloopscale/ui` only.
- [ ] **Proven LIVE in Google Chrome** on `app-dev.getloopscale.com`: pages with `path` group into a tree; the deterministic index renders; a Wiki Agent run appends a `log.md` entry; the exported bundle downloads + opens in the Google OKF visualizer. Screenshot captured. (Standing INQUEBRÁVEL mandate.)
- [ ] `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

**Dependencies:** **M24** (OKF frontmatter — `description` powers the deterministic index; `path` extends it) + **M25** (the Wiki Agent — writes `log.md`; its cross-links are the graph axis complementary to the tree). Both `[x]`.
**milestone_id:** `M26`
**New risks:** (1) **Path traversal / zip-slip in bundle export** (HIGH) — a hostile `path` (`../../etc`) could escape the tarball root or, on a consumer's extract, overwrite files — mitigated by normalizing every `path` to a safe relative path (reject `..`, absolute, drive) at BOTH write (frontmatter) and export (tar entry) time, with a negative test asserting a traversal payload is neutralized. (2) **index.md/log.md drift vs generated artifacts** (MEDIUM) — if stored as ordinary editable wiki pages they'd be re-chunked/embedded and could be hand-edited out of sync with the deterministic generation — mitigated by marking them `okf.type: index` / `okf.type: log` and REGENERATING `index.md` on read (never trusting a stored copy), while `log.md` is append-only agent-owned.

---

## How to drive this roadmap

- Per milestone: `/auto-plan M<N>` (runs the full discover→plan→implement→review→release chain, persisting `milestone_id: M<N>` in the plan frontmatter) — OR run the cycle skills manually slice by slice.
- `cycle-release` flips the milestone checkbox `[ ] → [x]` post-merge and writes the audit trail at `.claude/knowledge-base/roadmap-runs/M<N>-{date}.md`.
- The blueprint's `Grader` port (M0) is the keystone — M1 reuses it; M2 measures M0+M1; M3 is gated on M2 evidence.
- **Discovery is already done** (blueprint `crag-self-rag` SHIPPABLE_WITH_CAVEATS 89) — milestones M0/M1 can skip the discover phase and go straight to `/to-plan` citing the blueprint.

## Out of scope (explicit)

- Adopting LangGraph or any graph-orchestration framework (Rule 9 — we implement the technique as pipeline stages).
- **Agentic / multi-hop / multi-tool orchestration — by design, NOT YAGNI.** Adaptive retrieval, query decomposition, multi-hop reasoning, and tool selection are the responsibility of the **Agent that consumes** looprag, not of looprag itself. We deliberately stay a high-quality RAG **primitive**: the best possible single-call `retrieve`/`ask` (with citations + `confidence` + measurable faithfulness), and stop there. An internal RAG agent (a loop inside `ask` before responding to the host) is explicitly rejected — it would (a) duplicate orchestration the host already owns (SRP), and (b) break the M2 thesis that quality must be measurable (a bounded primitive is testable; a non-deterministic internal agent is not). M0/M1's corrective loop is a fixed-policy quality step, NOT an open-ended agent — and it stays that way. Decision recorded 2026-06-24.
- Self-RAG "retrieve-on-demand" router as a separate feature (the adaptive router is folded into M1's relevance gate; a standalone router is deferred).
- **Scope clarification (2026-07-17, added with M25):** the "no agentic orchestration" boundary above rejects a **query-time** agent (a loop inside `ask`/`retrieve` before responding, and adaptive multi-hop/tool-selection at query time). It does NOT reject an **offline content PRODUCER** — the **Wiki Agent (M25)** drafts OKF concept pages + cross-links them as a bounded, fixed-policy, async producer (like Google's OKF enrichment agent). It never runs inside the query path, so the "looprag stays a high-quality RAG primitive at query time" invariant is preserved. The producer/query-time distinction is the load-bearing line.
