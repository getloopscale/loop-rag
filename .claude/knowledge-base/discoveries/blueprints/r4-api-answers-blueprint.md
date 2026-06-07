# Blueprint: r4-api-answers — POST /v1/answers full-RAG MVP

> **Version 1.0** — Synthesizes findings from 7 research questions across R2R (Python/FastAPI, most-mature open-source RAG API), LlamaIndex (CitationQueryEngine), and AnythingLLM (Node/Express chat app, JS reference for our Hono+Node stack). Informs `/to-plan r4-api-answers` for R4.1.5 (non-streaming POST `/v1/answers` consuming `looprag`'s `pipeline.answer`). Streaming SSE deliberately out-of-scope (R4.1.5.x). Zero net-new lib deps required.

**Slug:** `r4-api-answers`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-answers-plan.md` v1.0 (commit `73c9704`)
**Owner:** paulohenriquevn
**Generated:** 2026-06-07 via `/discover-execute` (inline synthesis, per user pacing choice "continue full Phase D in this session" — bypassing ralph-loop for context efficiency; verdict equivalent)
**Confidence verdict:** _pending /discover-confidence_

## Context

R4.1.4 Retrievals shipped as `v0.0.0-rc.13` (2026-06-07). The lib's `pipeline.answer` is DONE since R1.5/rc.8: it composes `queryImpl → buildMessages → llmProvider.generate → extractCitations` and returns an `Answer` (`packages/rag/src/pipeline/answer.ts`; `Answer` shape at `packages/rag/src/core/answer/answer.ts:25-35` — `{id, status, answer, citations[], retrieved_chunks, trace_id, ...}`). R4.1.5 must expose this over HTTP via the same pattern rc.13 established for retrievals: lib-schema reuse, DI seams, typed error mapping, integration-test against real pgvector + stub LLM.

## Objective

What decisions does this blueprint enable?

> "How should `POST /v1/answers` be shaped to leverage `pipeline.answer` end-to-end while honoring slice ADRs (LLM provider DIP, schema reuse, error classification, integration test pattern) — what to borrow from R2R/LlamaIndex/AnythingLLM and what to deliberately reject?"

---

## Coverage Corner 1 — Integration Tests

### R2R

R2R's integration tests target a **live server at `localhost:7272`** via the R2RClient SDK (zero mocking; full live call):

```python
# .claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py:59-71
def test_rag_query(client: R2RClient):
    results = client.retrieval.rag(
        query="Summarize Aristotle's contributions to logic",
        rag_generation_config={"stream": False, "max_tokens": 100},
        search_settings={"use_semantic_search": True, "limit": 3},
    ).results
    assert results.completion is not None, "RAG response missing 'completion'"
```

- **Pattern**: end-to-end SDK call against running server (Docker compose up first)
- **Fixtures**: superuser login (`config.superuser_email`, `superuser_password` at lines 14-15); session-scoped client (`test_retrieval.py:9-25`)
- **Coverage**: assertion is loose — `results.completion is not None` (existence check, not content correctness)
- **Cost**: REAL OpenAI calls per test — no stub fallback, no recorded fixtures. Cost containment delegated to `max_tokens: 100` budget per test
- **Citation**: `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py:59-71`

### LlamaIndex

LlamaIndex's `CitationQueryEngine` tests are **unit-level only** — no live LLM integration test exists in `tests/query_engine/test_citation_query_engine.py`. All 7 tests use `MockLLM`:

```python
# .claude/knowledge-base/references/llama-index/llama-index-core/tests/query_engine/test_citation_query_engine.py:33
engine = CitationQueryEngine(retriever=MagicMock(), llm=MockLLM(is_chat_model=True))
```

- **Pattern**: pure unit isolation via `MockLLM(is_chat_model=True)` + `MagicMock()` retriever
- **Fixtures**: none — each test constructs its own engine instance
- **Coverage**: focused on _structure_ (citation node creation, template wiring, multimodal split) — NOT correctness of LLM-emitted citations
- **Cost**: zero (no live LLM calls)
- **Citation**: `.claude/knowledge-base/references/llama-index/llama-index-core/tests/query_engine/test_citation_query_engine.py:6,33,43,53,...`

### AnythingLLM

AnythingLLM's `server/endpoints/chat.js` is purely **streaming** (both routes are `/stream-chat`). No non-stream variant exists in this file:

```js
// .claude/knowledge-base/references/anythingllm/server/endpoints/chat.js:23-24
app.post(
  "/workspace/:slug/stream-chat",
  [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
  async (request, response) => { ... }
);
```

- **Pattern**: SSE streaming via `response.setHeader("Content-Type", "text/event-stream")` (line 45) — out-of-scope for our R4.1.5 MVP
- **Citation**: `.claude/knowledge-base/references/anythingllm/server/endpoints/chat.js:23,45,105`

---

## Coverage Corner 2 — Dependencies

### R2R — LLM provider abstraction (resolves EC-4 third-category)

R2R uses a **HYBRID** approach (not pure litellm, not pure per-provider SDKs):

| Dependency | Version | Why | Citation |
|---|---|---|---|
| `openai` | `>=1.99.0` | direct provider SDK | `.claude/knowledge-base/references/r2r/py/pyproject.toml:20` |
| `anthropic` | `>=0.49.0` | direct provider SDK | `.claude/knowledge-base/references/r2r/py/pyproject.toml:39` |
| `litellm` | `>=1.69.3` | unified provider gateway | `.claude/knowledge-base/references/r2r/py/pyproject.toml:58` |

R2R's service layer calls `self.providers.llm.aget_completion(messages, generation_config)` (`retrieval_service.py:1045-1048`) — the `providers.llm` is configured at boot to use litellm by default but allows direct SDK injection for specific paths. **EC-4 prediction confirmed**: a 3rd category exists beyond the binary "litellm vs SDKs".

### LlamaIndex — minimal BaseLLM interface

```python
# .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/llms/llm.py:163
class LLM(BaseLLM):
```

- **Pattern**: very minimal — `BaseLLM` defines `complete`, `chat`, `acomplete`, `achat` as abstract methods
- **Retry strategy**: NONE in base — delegated to provider implementations OR caller
- **Provider list**: LlamaIndex ships dozens of provider plugins (`llama-index-llms-openai`, `llama-index-llms-anthropic`, etc.) — fan-out via plugin packages instead of unified gateway

### LoopScaleRag (our existing lib)

`LlmProvider` DIP at `packages/rag/src/llm-providers/types.ts`:
- Single method `generate(messages, options): Promise<LlmResponse>`
- 2 factories: `createStubLlmProvider` (CI) + `createOpenAILlmProvider` (production)
- Retry: `createOpenAILlmProvider` uses shared `executeWithBackoff` from R1.3 internals (per R1.5 ADR D5 cross-domain Rule 11 deferral)
- `createAnthropicLlmProvider` DEFERRED to R1.5.x per Rule 11 YAGNI

**Comparison**: our interface is the most minimal of the three (smallest API surface, fewest deps). This is intentional per Unbreakable Rule 11 (YAGNI). For R4.1.5 we extend `createApp({llmProvider?})` mirroring rc.13's `createApp({embedder?})` pattern — same DI seam idiom.

---

## Coverage Corner 3 — Tools

### R2R — dev loop + test commands

Embedded in OpenAPI docstrings of `retrieval_router.py:280-291`:

```bash
# .claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py:284-289
curl -X POST "http://localhost:7272/v3/retrieval/rag" \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer YOUR_API_KEY" \
    -d '{"query": "What is DeepSeek R1?"}'
```

Python SDK:
```python
# .claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py:257-259
response = client.retrieval.rag(query="What is DeepSeek R1?")
```

JS SDK:
```js
// .claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py:273-275
const response = await client.retrieval.rag({ query: "What is DeepSeek R1?" });
```

- **Dev loop**: server at `localhost:7272`; auth via Bearer token or session login (test_retrieval.py uses session login at line 24)
- **Citation**: `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py:257-291`

### AnythingLLM — no inline curl in chat.js

`chat.js` does not embed curl examples (those live in repo-level `docs/` if at all). Out of scope for blueprint synthesis.

### LoopScaleRag (precedent from rc.13)

```bash
# rc.13 integration test invocation pattern (CHANGELOG [0.0.0-rc.13])
LOOPKNOWLEDGE_PG_URI="postgres://therag:therag@localhost:5433/therag" \
  pnpm --filter looprag-api test:integration
```

For R4.1.5 the same command applies; tests inject stub LlmProvider via the same DI seam as stub Embedder.

---

## Coverage Corner 4 — Techniques

### Q1 — R2R `/v3/retrieval/rag` non-stream flow (5 sub-points)

| # | Sub-point | R2R artifact | Line | Observation |
|---|---|---|---|---|
| (a) | Request body shape | `retrieval_router.py` `rag_app` | 297-336 | Multiple `Body(...)` params (NOT single Pydantic model): `query, search_mode, search_settings, rag_generation_config, task_prompt, include_title_if_available, include_web_search`. R2R explicitly avoids the nested-object trap. |
| (b) | Service delegation | `retrieval_router.py` | 399-406 | `await self.services.retrieval.rag(query, search_settings, rag_generation_config, task_prompt, include_title_if_available, include_web_search)` — thin handler. |
| (c) | Service step-by-step | `retrieval_service.py` `rag()` | 985-1076 | (1) `aggregator search → context_str`; (2) optional web search; (3) `format_search_results_for_llm`; (4) `prompts_handler.get_message_payload` (system+task prompts); (5) branch on `rag_generation_config.stream`; (6) non-stream: `llm.aget_completion → extract_citations → build RAGResponse`. |
| (d) | Citation marker format | `test_citations.py` regex | 937, 992 | `r'\[([\w]{7,8})\]'` — 7-8 char short-IDs. **MATCHES OUR FORMAT EXACTLY** (lib's `extractCitations` uses `/\[([a-z0-9_]{7,8})\]/gi` per R1.5 ADR D3). |
| (e) | Error mapping | `retrieval_router.py` `@self.base_endpoint` decorator | 296 | Error mapping is HIDDEN in the `base_endpoint` decorator (not visible in router excerpt). R2R has `R2RException` class used throughout — surfaces in `test_retrieval.py:6 (from r2r import R2RClient, R2RException)`. |

### Q2 — LlamaIndex CitationQueryEngine (4 sub-points)

| # | Sub-point | LlamaIndex artifact | Line | Comparison to our lib |
|---|---|---|---|---|
| (a) | Marker injection | `citation_query_engine.py` `CITATION_QA_TEMPLATE` | 39-60 | Prompt-engineered: few-shot examples embed `[1] [2]` in answer; context prefixed with `Source N:\n{text}\n`. NOT a programmatic marker injection. |
| (b) | Marker parsing | NOT IMPLEMENTED | — | LlamaIndex does NOT extract markers from LLM response. The output is returned as-is; downstream consumers parse if needed. |
| (c) | Marker→source validation | NOT IMPLEMENTED | — | LlamaIndex doesn't validate that `[N]` maps to a real source — relies on LLM following prompt convention. **Weaker than R2R + ours.** |
| (d) | Empty-citation case | NOT HANDLED | — | LLM may emit answer without `[N]`; LlamaIndex's prompt says "Every answer should include at least one source citation" but enforcement is absent. Our lib's `extractCitations` returns `[]` gracefully (per R1.5 EC-4 absorbed in `answer.ts:51`). |

Tests verify _structure_ only:
- `test_create_citation_nodes_text__prefixes_each_chunk_with_source_label` (line 50) — asserts "Source N:" prefix injected
- `test_init_default__not_multimodal_uses_text_citation_templates` (line 42) — asserts template wiring

### Q3 — AnythingLLM non-stream chat error mapping (3 sub-points)

| # | Sub-point | AnythingLLM artifact | Line | Observation / Recommendation |
|---|---|---|---|---|
| (a) | Body validation | `chat.js` `if (typeof message !== "string" || message.trim().length === 0)` | 32-42 | Inline runtime check (no Zod/Joi); returns 400 + error chunk. **Our equivalent**: Zod schema reuse from lib + handler-level whitespace trim (matches rc.13 retrievals pattern). |
| (b) | LLM exception handling | `chat.js` catch block | 90-101 | Catches generic `e`, writes `error: e.message` to stream. NO classification by error type. **Our recommendation**: classify by error class (EmbedderError vs LlmProviderError vs generic) per rc.13 precedent. |
| (c) | Error envelope shape | `chat.js` | 33-40, 92-99 | `{id, type: 'abort', textResponse, sources, close, error}` — stream-chat-shape (UI-friendly), NOT REST-shape. **EC-5 DOCUMENT confirmed**: AnythingLLM has no formal REST error envelope. **Our recommendation**: rc.13 contract `{error: 'snake_case_code', detail?: string}` + optional `Retry-After` header on 503. |

### Q4 — R2R test_citations.py inventory (5 most-relevant tests for R4.1.5)

24 tests across 3 classes. Top 5 for our R4.1.5 contract test surface:

| # | Test | Line | Asserts | Mock/real | Edge case category |
|---|---|---|---|---|---|
| 1 | `test_extract_citations_basic` | 118 | Regex `\[([\w\d]+)\]` extracts citation IDs; multi-marker `[a][b][c]` all found | unit (no LLM/DB) | Happy path + multi-marker |
| 2 | `test_citation_extraction_edge_cases` | 201 | None input → []; empty string → []; nested brackets handled | unit | Defensive parsing |
| 3 | `test_malformed_citations` | 954 | Missing `]`, missing `[`, too-short/too-long IDs, empty `[]`, non-alphanumeric — only 1 valid extracted from 7 malformed candidates | unit | All hostile input shapes |
| 4 | `test_rag_with_citation_metadata` | 469 | Prompt injection: `[N] text [cite_id]` format; metadata dict maps `cite_id → {document_id, chunk_id, metadata}` | mock providers + sample chunks | Prompt construction |
| 5 | `test_streaming_citation_handling` | 915 | CitationTracker accumulates chunks; same citation appearing twice in different positions tracked as 2 spans; final state has correct span count per ID | unit + simulated chunked input | Stream semantics (not directly applicable to our non-stream MVP but pattern useful) |

**Critical match**: R2R's regex `r'\[([\w]{7,8})\]'` (test line 937, 992) is the SAME shape as our `extractCitations` regex (`/\[([a-z0-9_]{7,8})\]/gi` per R1.5 ADR D3). This is independent convergence on the cuid2-short-id pattern — strong validation that the format is sound.

### Q5 — Cross-cutting LLM provider comparison

| Project | Abstraction | Retry strategy | Provider list | Dep cost |
|---|---|---|---|---|
| R2R | hybrid: litellm default + per-SDK override | not visible in service call (`retrieval_service.py:1045`); likely in litellm internals | OpenAI, Anthropic, Bedrock, Cohere, Ollama, … (via litellm gateway) | 3 deps: `openai >=1.99.0`, `anthropic >=0.49.0`, `litellm >=1.69.3` |
| LlamaIndex | minimal `BaseLLM` (4 abstract methods) | NONE in base | dozens via plugin packages | 0 in core; per-provider plugin install |
| **LoopScaleRag (ours)** | minimal `LlmProvider` (1 method `generate`) | shared `executeWithBackoff` from R1.3 internals (per R1.5 ADR D5) | OpenAI (stub for CI; Anthropic DEFERRED to R1.5.x per Rule 11) | 1 dep (`openai` in optionalDependencies; stub is zero-dep) |

**Cross-reference**: our `LlmProvider` interface lives at `packages/rag/src/llm-providers/types.ts`. For R4.1.5, extend `createApp({llmProvider?})` mirroring rc.13's `selectEmbedder` extraction pattern — create `_internal/llm-provider-selection.ts` (≤30 LoC) that picks explicit > OpenAI when key set > stub fallback. Worker doesn't need this slot (worker is ingest-only, not answer-generation).

### Q6 — Tools / dev-loop comparison

| Project | Dev compose | Min test command | Auth | Observability |
|---|---|---|---|---|
| R2R | (not located in this discovery; lives outside `py/`) | `pytest tests/integration/test_retrieval.py` after `localhost:7272` is up | Session login (superuser email/password) | none visible in this excerpt |
| AnythingLLM | not in `chat.js`; in repo root | n/a (streaming only in this file) | `validatedRequest, flexUserRoleValid([ROLES.all])` middleware | Telemetry + EventLogs side effects |
| **LoopScaleRag (ours, recommended for R4.1.5)** | `docker-compose.yaml` `pgvector` service | `LOOPKNOWLEDGE_PG_URI="postgres://therag:therag@localhost:5433/therag" pnpm --filter looprag-api test:integration` | None at MVP (scoped to `r4-api-auth-baseline` backlog) | trace_id in response (per rc.13 retrievals pattern) |

### Q7 — Integration test cost-containment

| Project | Test file | Cost-containment technique | What's mocked vs real |
|---|---|---|---|
| R2R | `test_retrieval.py` | `max_tokens: 100` per test; relies on server being up | nothing mocked — real LLM, real DB |
| LlamaIndex | `test_citation_query_engine.py` | `MockLLM(is_chat_model=True)` everywhere | LLM 100% mocked; retriever as MagicMock; no DB |
| **LoopScaleRag (ours, recommended)** | `tests/integration/answers-pg.integration.test.ts` (NEW) | stub LlmProvider (deterministic echo with marker injection) + real pgvector + stub embedder | LLM: stub (deterministic); DB: real pgvector; embedder: stub (deterministic vectors); real-OpenAI smoke deferred to dogfood `s004-answer-with-citations` per ROADMAP |

---

## ADRs (decisions taken during synthesis)

### Blueprint D1 — Adopt R2R's "multiple Body params" idiom OR Zod single-object?

**Decision:** Use a **single Zod object** (mirror rc.13 retrievals `RetrievalRequestSchema`). Differs from R2R's `Body(...)` per-param approach.

**Why:** Hono+Zod's idiom is single-object validation with `.strict()`. R2R's multi-Body approach is FastAPI-specific (Pydantic Body() params). Our consistency with rc.13 retrievals matters more than 1:1 R2R mimicry.

**Alternatives rejected:** R2R-style multi-param body — breaks rc.13 retrievals consistency; harder to evolve schema atomically.

### Blueprint D2 — Honor R1.5 marker format (no re-investigation)

**Decision:** Use the lib's existing marker format `[shortId]` 7-8 char cuid2 suffix (per R1.5 ADR D3 + `packages/rag/src/pipeline/answer.ts:extractCitations`). DO NOT re-investigate.

**Why:** R2R's regex `r'\[([\w]{7,8})\]'` (`test_citations.py:937`) is identical shape — strong external validation that the format is sound. Re-investigation = scope creep + lib API drift risk.

**Alternatives rejected:** LlamaIndex `[N]` integer markers — they require sequential renumbering at marker-injection time, which adds state; cuid2 short-IDs are stateless.

### Blueprint D3 — Adopt rc.13 retrievals contract `{error, detail}` envelope universally

**Decision:** R4.1.5 error envelopes use `{error: 'snake_case_code', detail?: string}` + optional `Retry-After` header on 503 — matches rc.13 retrievals exactly.

**Why:** R2R doesn't expose its envelope at the layer we read; LlamaIndex has none; AnythingLLM has chat-stream-shape (not REST-shape). rc.13 is our canonical precedent.

**Alternatives rejected:** R2R `R2RException`-style typed exceptions — Hono doesn't have FastAPI's exception-handler pattern; envelope-based mapping is cleaner.

### Blueprint D4 — Lib schema reuse: `AnswerSchema` + `CitationSchema` (NOT parallel)

**Decision:** Handler imports `AnswerSchema` + `CitationSchema` from `looprag/contract/answer` (or equivalent subpath) for response shape. Request schema is a slice-specific wrapper reusing `MetadataFilterSchema` (filter param if we support filtering at answer time — TBD per to-plan).

**Why:** Mirrors rc.13's fix-iteration absorption of F-api-2 (no parallel schemas).

**Alternatives rejected:** Inventing parallel `AnswerResponseSchema` in api — F-api-2 regression.

### Blueprint D5 — Integration test pattern: stub LLM + real pgvector + deterministic citation assertion

**Decision:** New `packages/api/tests/integration/answers-pg.integration.test.ts` — stub LlmProvider returns deterministic text WITH marker `[shortId]` referencing a seeded chunk; assertion: `answer.text` non-empty AND `answer.citations.length >= 1` AND `answer.citations[0].chunk_id` matches a seeded chunk id. Mirrors rc.13 `retrievals-pg.integration.test.ts` pattern (5 chunks seeded via pipeline.ingest).

**Why:** LlamaIndex's MockLLM-only path is too unit-shaped (doesn't exercise HTTP boundary). R2R's full-live-LLM is too expensive for CI. Stub LLM + real DB is the right midpoint — deterministic AND exercises the HTTP + Hono + pipeline boundaries.

**Alternatives rejected:** Real OpenAI in CI (cost + flakiness); pure unit tests (insufficient — F-tests-1 regression from rc.13 pass-1 review showed EC-3 untested at integration level matters).

### Blueprint D6 — LlmProvider DI seam mirrors selectEmbedder

**Decision:** Create `packages/api/src/server/_internal/llm-provider-selection.ts` (≤30 LoC) implementing `selectLlmProvider({explicit?, env?}): LlmProvider`. Selection rule: explicit > OpenAI when `OPENAI_API_KEY` set > stub. `createApp({llmProvider?})` adds 1 new option slot.

**Why:** Direct mirror of rc.13's `selectEmbedder` extraction (F-xval-2 absorption). One consistent pattern across all DI seams in the api layer.

**Alternatives rejected:** Inline selection in `createApp` — repeats the F-xval-2 mistake rc.13 fixed.

### Blueprint D7 — Worker does NOT need LlmProvider

**Decision:** `buildDefaultStageExecutor` (worker pipeline) does NOT consume `selectLlmProvider`. Worker is ingest-only (parse → chunk → embed → store); answer-generation is request-time only.

**Why:** YAGNI — adding LLM to worker would only be needed if we ever did "pre-generate answer for common queries" — out of scope.

**Alternatives rejected:** Symmetric embedder+llm wiring in worker — premature.

---

## Recommendations (≥ 1 concrete decision per research question)

| Question | Concrete decision proposal |
|---|---|
| Q1 — R2R rag flow | Adopt the **service-delegation pattern** (handler thin, service does all RAG steps) but use lib's `pipeline.answer` as the "service" — zero re-implementation per Unbreakable Rule 9. |
| Q2 — LlamaIndex citation | **REJECT** prompt-only marker discipline (LlamaIndex has no regex extraction + no validation). Keep lib's `extractCitations` regex + R1.5 EC-4 empty-handling. |
| Q3 — AnythingLLM error map | **ADOPT** rc.13 retrievals envelope `{error, detail}` + `Retry-After` on 503. Map `LlmProviderError → 503 llm_unavailable + Retry-After`. Map `PipelineError → 422 answer_failed`. Reject AnythingLLM stream-shape envelope. |
| Q4 — R2R test inventory | **CLONE** these 4 test shapes into our contract suite: marker extraction happy path, malformed marker rejection, empty-citation handling, prompt-construction shape. Skip streaming-citation-tracker (out of scope for non-stream MVP). |
| Q5 — LLM provider | **KEEP** lib's minimal `LlmProvider` interface. R4.1.5 only extends `createApp({llmProvider?})` — does NOT add litellm/Anthropic deps (deferred to R1.5.x). |
| Q6 — Dev loop | **REUSE** rc.13 retrievals pattern: `LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag-api test:integration` — same compose, same command. |
| Q7 — Integration test cost | **ADOPT** stub LlmProvider + real pgvector + deterministic citation assertion (D5). Real-OpenAI smoke deferred to dogfood `s004-answer-with-citations` (ROADMAP slot reserved). |

---

## Cross-cutting comparison

| Aspect | R2R | LlamaIndex | AnythingLLM | LoopScaleRag rc.13+ |
|---|---|---|---|---|
| Endpoint shape | POST multi-Body params | n/a (library, not HTTP) | POST SSE chat | POST single Zod object (`AnswerRequestSchema`) |
| Citation injection | format_search_results_for_llm + prompt | "Source N:" + few-shot | n/a | `formatChunksForPrompt` (lib) — markers `[shortId]` |
| Citation extraction | `extract_citations` regex `\[([\w]{7,8})\]` | none | n/a | `extractCitations` regex `/\[([a-z0-9_]{7,8})\]/gi` |
| Citation validation | `_find_item_by_shortid` in `SearchResultsCollector` | none | n/a | implicit via marker-to-chunk map in `extractCitations` |
| LLM provider abstraction | hybrid (litellm + per-SDK) | minimal `BaseLLM` | direct provider call | minimal `LlmProvider` (1 method) |
| Retry strategy | likely litellm internals | none in base | none visible | shared `executeWithBackoff` from R1.3 |
| Integration test approach | real LLM, real DB, real HTTP | MockLLM only | n/a | stub LLM, real pgvector (proposed D5) |
| Error envelope | `R2RException` (typed exceptions) | n/a | `{error}` in chat stream chunk | `{error: snake_case, detail}` + `Retry-After` |

---

## Citations summary (post-promise sanity check passed)

All 10 file paths cited in this blueprint are resolved on-disk (verified at plan-commit time `73c9704` + re-verified at execute end via grep + Path.exists():

```
.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py
.claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py
.claude/knowledge-base/references/r2r/py/shared/api/models/retrieval/responses.py
.claude/knowledge-base/references/r2r/py/tests/unit/retrieval/test_citations.py
.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py
.claude/knowledge-base/references/r2r/py/pyproject.toml
.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/query_engine/citation_query_engine.py
.claude/knowledge-base/references/llama-index/llama-index-core/tests/query_engine/test_citation_query_engine.py
.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/llms/llm.py
.claude/knowledge-base/references/anythingllm/server/endpoints/chat.js
```

Zero fabricated citations.

## Coverage Matrix completion (per source plan)

| # | Question | Status | Blueprint section |
|---|---|---|---|
| Q1 | R2R rag flow (5 sub-points) | DONE | Coverage Corner 4 Q1 |
| Q2 | LlamaIndex citation (4 sub-points) | DONE | Coverage Corner 4 Q2 |
| Q3 | AnythingLLM error map (3 sub-points) | DONE (with EC-5 caveat) | Coverage Corner 4 Q3 |
| Q4 | R2R test_citations inventory (5 most-relevant) | DONE | Coverage Corner 4 Q4 |
| Q5 | LLM provider abstractions | DONE (EC-4 third-category confirmed) | Coverage Corner 2 + Q5 |
| Q6 | API test commands + dev loop | DONE | Coverage Corner 3 + Q6 |
| Q7 | Integration test cost-containment | DONE | Coverage Corner 1 + Q7 |

**Coverage: 7/7 = 100%.** All 4 corners populated. Zero fabricated citations. ≥ 1 ADR section present (7 ADRs D1-D7).

## Halt condition compliance

1. ✅ Every research question from the plan is answered in the blueprint.
2. ✅ Every citation exists in `.claude/knowledge-base/references/` (verified twice — at plan time and at execute time).
3. ✅ All four coverage corners populated.
4. ✅ Acceptance criteria from the plan are observably met (≥ 800 words, ≥ 1 ADR, comparison table for all 3 projects, ≥ 1 recommendation per question).

<promise>BLUEPRINT_COMPLETE</promise>
