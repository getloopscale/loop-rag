# Discovery Plan: r4-api-answers — POST /v1/answers full-RAG MVP

> **Version 1.0** — investigates how three SOTA RAG runtimes (R2R, LlamaIndex, AnythingLLM) shape their HTTP answer endpoints, citation extraction, LLM provider DI, error mapping, and integration test patterns. Output: a technical blueprint that informs `/to-plan r4-api-answers` (R4.1.5, non-streaming `POST /v1/answers` consuming `looprag`'s `pipeline.answer`). Streaming SSE is **out of scope** (deferred to R4.1.5.x per ROADMAP).

**Slug:** `r4-api-answers`
**Owner:** paulohenriquevn
**Created:** 2026-06-07
**Time budget:** 90min total (R2R 40min, LlamaIndex 30min, AnythingLLM 20min)

## Context

R4.1.4 Retrievals shipped as `v0.0.0-rc.13` (2026-06-07). The lib's `pipeline.answer` is DONE since R1.5 (`v0.0.0-rc.8`): it composes `queryImpl → buildMessages → llmProvider.generate → extractCitations` and returns an `Answer` validated by `AnswerSchema` (`packages/rag/src/core/answer/answer.ts:25-35` — `{id, status, answer, citations[], retrieved_chunks, trace_id, ...}`). R4.1.5 must expose this over HTTP via Hono+Zod following the same pattern as `/v1/retrievals`:

- Schema reuse: import lib's `AnswerSchema` + `CitationSchema` instead of inventing parallel types (avoid F-api-2 class regression).
- LLM provider DI: extend `createApp({llmProvider?})` slot per ROADMAP § R4.1.5; default to OpenAI when `OPENAI_API_KEY` set, stub otherwise (mirrors `selectEmbedder` extracted at `packages/api/src/server/_internal/embedder-selection.ts` in rc.13).
- Error mapping: LLM provider failures must translate to typed HTTP errors (503 + Retry-After for rate limits / transient; 422 for prompt construction; 400 for empty question).

Open questions (CLAUDE.md): #6 was resolved at R1.5 (LLM provider DIP + 2 factories). Remaining: how do SOTA peers handle (a) streaming-vs-non-streaming dual surface in the same endpoint, (b) prompt template ownership (lib vs api), (c) integration testing with real LLMs (cost containment), (d) citation marker formats (we use `[shortId]` 7-8 char cuid2 suffix per R1.5 ADR D3).

Project rules consulted (Step 0):
- `.claude/rules/architecture.md § 2 (DIP)` — api depends on `LlmProvider` interface; concrete provider injected via `createApp` (mirror retrievals slice rc.13 pattern).
- `.claude/rules/testing.md § 2 Pyramid` — contract tests with stub LLM (deterministic); integration test against real pgvector + stub LLM (cheap, reproducible); real-OpenAI smoke is dogfood territory (s004 placeholder per ROADMAP gates table).
- `.claude/rules/discover-blueprint-golden-rule.md` — every citation in the blueprint MUST resolve to a real `.claude/knowledge-base/references/` path; zero fabricated citations.
- **Unbreakable Rule 9** — reuse `pipeline.answer` from lib; ZERO LLM call reimplementation in api.
- **Unbreakable Rule 11 (YAGNI)** — no streaming (R3.3 + R4.1.5.x), no multi-turn conversation state (out of scope for first answer endpoint), no agent loop (R2R has it; we deliberately don't — see CLAUDE.md positioning).

## Objective

What should the produced blueprint enable us to decide?

> **"How should `POST /v1/answers` be shaped to leverage `pipeline.answer` end-to-end while staying faithful to the slice ADRs (LLM provider DIP, schema reuse, error classification, integration test pattern) — what to borrow from R2R/LlamaIndex/AnythingLLM and what to deliberately reject?"**

Measurable success criteria for the blueprint:

- [ ] All 7 research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table across all 3 in-scope reference projects
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/main/api/v3/retrieval_router.py`, `py/core/main/services/retrieval_service.py`, `py/shared/api/models/retrieval/responses.py`, `py/tests/unit/retrieval/test_citations.py` | Most mature open-source RAG HTTP API (FastAPI). The retrieval_router exposes `/retrieval/rag` POST that mirrors our R4.1.5 contract. test_citations.py (1010 lines) is the gold standard for citation extraction testing. |
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/response_synthesizers/`, `llama-index-core/llama_index/core/query_engine/citation_query_engine.py`, `llama-index-core/tests/query_engine/test_citation_query_engine.py` | Citation-first query engine — explicit `[citation_N]` markers + response synthesis abstraction. Reference for how to validate markers map back to chunks. |
| `.claude/knowledge-base/references/anythingllm/` | `server/endpoints/chat.js`, `server/utils/chats/` (non-stream paths only) | JS/Node implementation closest to our Hono+Node stack. POST endpoint shape, error handling, content-type negotiation. |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/agent/` | Agent loop — out of scope (CLAUDE.md positioning: LoopScaleRag is infrastructure, NOT an agent runtime; agent layer belongs to LoopZero/LoopScaleCloud) |
| `.claude/knowledge-base/references/r2r/py/core/main/api/v3/conversations_router.py` | Multi-turn conversation state — deferred (R4.1.x backlog, not R4.1.5 MVP) |
| `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/agent/` | Same as r2r/agent — out of scope |
| `.claude/knowledge-base/references/anythingllm/server/endpoints/chat.js` streaming paths (`/stream-chat`) | Streaming SSE deferred to R4.1.5.x per ROADMAP (depends on R3.3 lib) |
| `.claude/knowledge-base/references/inngest-js/`, `.claude/knowledge-base/references/bullmq/`, `.claude/knowledge-base/references/pg-boss/` | Queue infra — not relevant to synchronous answer endpoint |
| `.claude/knowledge-base/references/*/build/`, `dist/`, `.venv/`, `node_modules/` | Build artifacts |

## ADRs

### ADR D1 — Time budget per project

**Decision:** R2R 40min · LlamaIndex 30min · AnythingLLM 20min. **Total 90min.**

**Why:** R2R is the closest analog (POST `/v3/retrieval/rag` mirrors what we're building); it deserves the largest budget. LlamaIndex's citation_query_engine is the citation-extraction gold standard but its query engine abstraction is more general — 30min for focused dive. AnythingLLM is JS-shaped (closest to our Hono+Node stack) but its scope is broader (chat UI app) so only relevant non-stream paths matter — 20min.

**Alternatives rejected:**
- Equal 30min each: R2R deserves more given direct analog.
- 60/20/10: too little budget for LlamaIndex citation patterns.

### ADR D2 — Streaming deliberately out of scope

**Decision:** Skip all `/stream-chat` / `/rag streaming` / `aresponse_async` paths. Focus only on synchronous `POST → 200 + JSON` shape.

**Why:** R4.1.5 plan ADR (preview from ROADMAP) says non-streaming MVP; streaming SSE goes to R4.1.5.x slice. Investigating streaming now scopes the blueprint to a slice that doesn't ship yet.

**Alternatives rejected:**
- Investigate both now for "future-proofing" — violates YAGNI; budget bloat.
- Only investigate streaming (jump ahead) — R4.1.5 must ship before R4.1.5.x; needs synchronous blueprint first.

### ADR D3 — Investigate FastAPI / Python patterns even though we ship Hono / TypeScript

**Decision:** R2R + LlamaIndex are Python (FastAPI / sync defs). Worth investigating because the API shape (Zod ⇔ Pydantic, request body validation, error envelope) translates cleanly to Hono+Zod.

**Why:** R2R is the most mature open-source RAG HTTP API in the field. Its endpoint contract + error patterns are battle-tested across thousands of production users. The patterns translate; only the syntax differs.

**Alternatives rejected:**
- Skip R2R because Python: loses the most valuable reference.
- Investigate only AnythingLLM (JS): too narrow; AnythingLLM is a chat UI app, not a pure RAG API.

### ADR D4 — Skip citation algorithm comparison (use R1.5 ADR D3 decision as-is)

**Decision:** The lib's `extractCitations` already implements marker-based extraction (`[shortId]` 7-8 char cuid2 suffix per R1.5 ADR D3). The blueprint will NOT re-litigate the marker format; it WILL document what other projects use for awareness only.

**Why:** R1.5 already shipped + dogfooded the marker convention. Changing it now would breaking-change the lib API for one slice's convenience (violates Unbreakable Rule 9: don't reinvent the wheel we already built). The discovery questions can document peer formats but recommendations MUST honor the existing marker contract.

**Alternatives rejected:**
- Open the marker format up for re-investigation: scope creep + lib API drift risk.

### ADR D5 — Skip embedding/retrieval re-investigation

**Decision:** `pipeline.answer` calls `queryImpl` internally (which uses our R1.4 `createVectorRetriever`). The retrieval portion is settled by R4.1.4 rc.13. Discovery does NOT re-investigate retrieval patterns; it ONLY investigates the answer-generation tail (prompt construction, LLM call, citation extraction, error mapping, response envelope).

**Why:** Retrieval slice just shipped; re-investigating wastes budget on settled territory.

**Alternatives rejected:**
- Holistic RAG pipeline re-investigation: budget bloat; the lib already implements the orchestrator.

## Research questions

7 questions across 4 corners. Min 1 per corner, max 3 per corner, total in [5,10] range per `discover-plan-golden-rule § 3`.

### Q1 — Coverage corner: Techniques (R2R answer flow)

**Question:** How does R2R structure its `/v3/retrieval/rag` endpoint's non-streaming branch? Specifically: (a) request body shape (Pydantic model), (b) which service method does the router delegate to, (c) what does that service do step-by-step (retrieval → prompt → LLM → citations → response), (d) where is the citation marker format defined, (e) what error classes does it surface and what HTTP codes do they map to?

**Method:**
- `Read .claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` lines 241-450 (the `rag` route definition + handler)
- `Read .claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py` (the `rag` service method)
- `Read .claude/knowledge-base/references/r2r/py/shared/api/models/retrieval/responses.py` (response model)

**Expected answer shape:** Table with columns `step | r2r artifact | line | observation` capturing each of the 5 sub-points (a–e).

### Q2 — Coverage corner: Techniques (LlamaIndex citation marker validation)

**Question:** How does LlamaIndex's `CitationQueryEngine` (a) inject citation markers into the LLM prompt, (b) parse markers back from the LLM response, (c) validate each marker maps to a real source node, (d) handle the empty-citation case (LLM emits no markers)?

**Method:**
- `Read .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/query_engine/citation_query_engine.py` (full file — ~200 LoC)
- `Read .claude/knowledge-base/references/llama-index/llama-index-core/tests/query_engine/test_citation_query_engine.py` (test cases pin the contract)

**Expected answer shape:** 4-row table mapping each sub-point (a–d) to `llama-index path:line | snippet | comparison to our lib's extractCitations approach`.

### Q3 — Coverage corner: Techniques (AnythingLLM HTTP error mapping in JS)

**Question:** How does AnythingLLM's non-stream chat endpoint (a) validate the incoming POST body, (b) handle LLM provider exceptions (rate limit, auth failure, transient network), (c) shape the error JSON envelope (`{type, message, code}` vs `{error, detail}` vs typed exception)?

**Method:**
- `Read .claude/knowledge-base/references/anythingllm/server/endpoints/chat.js` (focus on lines that DON'T involve SSE/`stream`)
- `Grep -rn "throw\|catch\|status\|response.status" .claude/knowledge-base/references/anythingllm/server/utils/chats/` for non-stream paths

**Expected answer shape:** 3-row table mapping sub-points to AnythingLLM path:line + envelope shape, with a 4th row stating our recommended envelope shape (must align with rc.13 retrievals contract `{error, detail}`).

### Q4 — Coverage corner: Tests (R2R integration test pattern for citation extraction)

**Question:** How does R2R's `test_citations.py` (1010 lines!) structure citation tests? Specifically: (a) does it mock the LLM or use a stub provider, (b) does it test against real Postgres or in-memory, (c) what edge cases does it pin (empty corpus, LLM emits invalid marker, marker references deleted chunk, multiple markers in single sentence)?

**Method:**
- `Read .claude/knowledge-base/references/r2r/py/tests/unit/retrieval/test_citations.py` (file is 1010 lines — read with `head -300` + `grep "def test"`)
- `Grep -n "def test_" .claude/knowledge-base/references/r2r/py/tests/unit/retrieval/test_citations.py`

**Expected answer shape:** Test inventory table (~30-50 rows): `test_name | what it asserts | mock/real shape | edge case category`. Highlight the 5 most relevant tests for our R4.1.5 contract test surface.

### Q5 — Coverage corner: Dependencies (R2R + LlamaIndex LLM provider abstractions)

**Question:** What runtime dependencies do R2R + LlamaIndex pull in for LLM provider abstraction? Specifically: (a) does R2R use `litellm` (a unified provider gateway) or per-provider SDKs directly, (b) does LlamaIndex have a `BaseLLM` abstraction and how minimal is it, (c) does either ship retry/backoff logic at the provider layer or expect the caller to handle?

**Method:**
- `Read .claude/knowledge-base/references/r2r/py/pyproject.toml` (or `requirements.txt`) — grep for `litellm`, `openai`, `anthropic`
- `Read .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/llms/llm.py` (BaseLLM)
- `Find .claude/knowledge-base/references/r2r -name "*.py" -path "*llm*"` to locate provider abstraction

**Expected answer shape:** Comparison table — `project | abstraction | retry strategy | provider list | dep cost`. Cross-reference our `LlmProvider` interface at `packages/rag/src/llm-providers/types.ts`.

### Q6 — Coverage corner: Tools (R2R + AnythingLLM API test commands)

**Question:** What test commands do R2R + AnythingLLM expose for exercising the answer endpoint? Specifically: (a) does R2R have a CLI / SDK that wraps `POST /retrieval/rag` (Python + TS shown in OpenAPI docs), (b) does AnythingLLM have a curl reference / Postman collection, (c) what's the minimum dev loop (compose up → seed data → POST question → verify response)?

**Method:**
- `Grep -n "curl\|client.retrieval\|axios\|fetch" .claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` (R2R embeds curl/JS/Python examples in OpenAPI docstrings)
- `Grep -rn "POST /workspace.*chat" .claude/knowledge-base/references/anythingllm/README* docs/ 2>/dev/null`
- `Read .claude/knowledge-base/references/r2r/docker-compose.yml` (or `.env.example`) for the local dev story

**Expected answer shape:** Tools table — `project | dev_compose_path | minimum test command | observability hook`. Recommend our test command for `r4-api-answers` slice based on the precedent.

### Q7 — Coverage corner: Integration tests (R2R + LlamaIndex non-stream answer flow)

**Question:** How do R2R + LlamaIndex test their non-streaming RAG endpoint end-to-end? Specifically: (a) does R2R have a `tests/integration/` directory and what does the rag-flow test look like, (b) does LlamaIndex test the full query → answer pipeline against a real LLM or mock, (c) what's the cost containment strategy (stub LLM, recorded responses, gated by env var)?

**Method:**
- `Find .claude/knowledge-base/references/r2r/py/tests -name "*.py" -path "*integration*"` and grep for `rag` / `retrieval`
- `Find .claude/knowledge-base/references/llama-index/llama-index-core/tests -name "*.py"` filter for query_engine tests
- `Grep -n "MockLLM\|StubLLM\|recorded\|cassette" .claude/knowledge-base/references/{r2r,llama-index} -r`

**Expected answer shape:** Integration test pattern table — `project | test file | cost-containment technique | what's mocked vs real`. Recommend our R4.1.5 integration test architecture.

## Coverage Matrix

| # | Question | Corner | Method | Project | Expected answer shape |
|---|---|---|---|---|---|
| Q1 | R2R `/v3/retrieval/rag` non-stream flow (5 sub-points) | Techniques | Read 3 files | r2r | 5-row table |
| Q2 | LlamaIndex CitationQueryEngine (4 sub-points) | Techniques | Read 2 files | llama-index | 4-row table |
| Q3 | AnythingLLM non-stream chat error mapping (3 sub-points) | Techniques | Read 1 + grep | anythingllm | 4-row table |
| Q4 | R2R test_citations.py inventory | Tests | Read + grep | r2r | 30-50-row test inventory |
| Q5 | LLM provider deps (litellm vs SDKs) | Dependencies | 2 Reads + 1 find | r2r + llama-index | Comparison table |
| Q6 | API test commands + dev loop | Tools | Greps + Reads | r2r + anythingllm | Tools table |
| Q7 | Integration test cost-containment | Integration tests | Finds + greps | r2r + llama-index | Pattern table |

**Coverage:** 7/7 (100%); 4/4 corners (1 Integration / 1 Dependencies / 1 Tools / 3 Techniques). Min 1 per corner satisfied. Within 5-10 question budget.

## Halt-loop checkpoints

For `/discover-execute`, before marking a sub-task DONE:

- Q1 — DONE when the 5-row table is populated with file:line citations for each sub-point.
- Q2 — DONE when the 4-row table cites lines from `citation_query_engine.py` AND `test_citation_query_engine.py`.
- Q3 — DONE when the 3 sub-points are answered + the recommended envelope shape is reconciled against rc.13 retrievals contract.
- Q4 — DONE when ≥ 5 most-relevant tests are surfaced from test_citations.py with their assertion summaries.
- Q5 — DONE when the comparison table has rows for both R2R + LlamaIndex AND a cross-reference to our `LlmProvider` interface.
- Q6 — DONE when the dev-loop command is reproducible (the blueprint reader could run it).
- Q7 — DONE when each project's cost-containment technique is documented AND a recommendation for our slice is made.

Honest BLOCKED report (rather than false COMPLETE) if any cited path doesn't resolve, per `discover-execute § Step 7 post-promise sanity check`.

## Acceptance Criteria

- [ ] All 7 research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Every citation resolves to an on-disk file (Step 7 sanity check passes)
- [ ] All 4 coverage corners populated (Tests/Deps/Tools/Techniques)
- [ ] Cross-cutting comparison table covers all 3 in-scope projects per question (where applicable)
- [ ] Recommendations section: ≥ 1 concrete decision proposal per research question
- [ ] At least 1 ADR section in the blueprint covering decisions taken during synthesis
- [ ] Blueprint length ≥ 800 words (avoids the citation-density-low soft cap from rc.13 retrievals discovery)

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`:
- `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- Zero hard caps triggered (no empty corners, no fabricated citations)
- The blueprint informs `/to-plan r4-api-answers` with concrete ADR-grade recommendations for: (1) request schema reuse vs slice override, (2) LLM provider DI seam shape, (3) error mapping classes (LlmProviderError → HTTP), (4) citation extraction reuse (extract from lib OR re-validate in handler), (5) integration test cost-containment strategy.

## Cross-references

- Upstream context: `packages/api/ROADMAP.md § R4.1.5`, `CLAUDE.md § Fase 4`
- Lib component (DONE): `packages/rag/src/pipeline/answer.ts` (R1.5 rc.8); `packages/rag/src/core/answer/answer.ts` (Answer + Citation schemas); `packages/rag/src/llm-providers/` (LlmProvider DIP + stub + OpenAI factories)
- Sibling slice precedent: `.claude/knowledge-base/plans/r4-api-retrievals-plan.md` (slug shape + ADRs to emulate); `packages/api/src/server/handlers/retrievals.ts` (handler structure to mirror)
- Cycle SoT: `.claude/rules/cycle-discover.md`
- Golden rules consumed: `.claude/rules/discover-blueprint-golden-rule.md`, `.claude/rules/discover-plan-golden-rule.md`
