# Blueprint: CRAG web-search fallback (Tavily) integration

> **Version 1.0** — `/discover-confidence` verdict recorded at the foot. Synthesizes how langgraph_crag, llama-index `corrective_rag_pack` (+ its Tavily tool + unit test), and r2r integrate a Tavily web-search fallback into a CRAG corrective flow. Headline: the web fallback is a **pure `state → state` (query → chunks) node** with a **fail-soft-to-empty** failure posture; the Tavily search API is **one endpoint** (`query → {results:[{content,url}]}`), so a `WebSearch` port (DIP) + a thin adapter (npm `@tavily/core` **or** raw `fetch` — deferred to `/deps-audit`) slots directly into the corpus-miss branch at `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts:50-52`.

## Context

M1 shipped the CRAG corrective flow. Its corpus-miss branch is parked for M3: at
`packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts:50-52`, a rewrite that
re-retrieves nothing falls back to the original chunks, commented *"the genuine corpus-miss case is
M3's web fallback"*. The `crag-self-rag-blueprint.md` (ADR D5) deferred Tavily; this blueprint
produces the concrete integration delta so `/to-plan` can design the port without re-reading the refs.

## Objective

Specify how to add a `WebSearch` port (DIP) behind a `corrective_web_fallback` flag at the corpus-miss
branch: API contract, dep decision, web→chunk shaping, merge strategy, mock/test seam, failure handling.

## Coverage Corner 1 — Integration Tests

**Q1 — llama-index's Tavily tool mock seam (the pattern to copy).** The unit test patches the SDK
client and asserts the output mapping — it never hits the network:

- `@patch("tavily.TavilyClient")` then `mock_client_instance.search.return_value = {"results": [{"content": "...", "url": "..."}]}`; the test asserts the returned `Document[]` maps `text ← result["content"]` and `extra_info.url ← result["url"]`, and that `client.search` was called with `max_results` + `search_depth="advanced"`. Citation: `.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/tests/test_tools_tavily_research.py` (`test_search`, `test_search_with_default_max_results`).
- **Takeaway for us:** the mock seam is **the port, not the HTTP client**. A unit test injects a fake `WebSearch` returning canned chunks and asserts the corrective branch adopts them; a separate integration test points the real adapter at a **stub HTTP server** (never live Tavily) — matching `.claude/rules/testing.md` (unit mocks the port; integration uses a real boundary against a stub).

**Q2 — langgraph_crag's `web_search_node` is a pure state transform (independently testable).**
`web_search(state) → state`: reads `question` + `documents`, calls `web_search_tool.invoke({"query": question})`, joins each result's `content`, wraps it in a `Document`, **appends** to `documents`, returns the new state. No hidden I/O beyond the tool call → a test mocks `web_search_tool.invoke`. Citation: `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (`web_search` node). **Takeaway:** our port should be an injectable async fn `search(query, signal) → WebChunk[]`, so the corrective function is unit-testable with a fake.

## Coverage Corner 2 — Dependencies

**Q3 — both references use the Python `tavily` SDK; the TS dep decision is deferred to `/deps-audit`.**
- llama-index: `from tavily import TavilyClient` (`.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/llama_index/tools/tavily_research/base.py:19`).
- r2r: `from tavily import TavilyClient` (lazy, inside the method) (`.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py:56`).
- r2r does **not** declare `tavily` in `py/pyproject.toml` (verified empty grep) — it is an optional/lazy import guarded by `except ImportError` (see Corner 4/Q7). This is evidence that the Tavily surface is small enough to be an **optional** dependency, not a core one.

**Rule-9 verdict for OUR TS stack (evidence, decision deferred):** the Tavily **search** API is a
single POST endpoint with an API-key + JSON body and a `{results:[{content,url}]}` response (Corner 3).
A single-endpoint API is exactly the case where a raw `fetch` adapter (zero new runtime dep) is
defensible under Rule 9. The official npm `@tavily/core` is the alternative (typed, maintained). The
**choice between `@tavily/core` and `fetch` is a plan-time `/deps-audit` call** (CVE + maintenance +
cost gate) per M3 DoD — the port interface is identical either way (D1). Lean: `fetch` unless the CVE/
maintenance signal favors the SDK.

## Coverage Corner 3 — Tools

**Q4 — the exact Tavily API contract the refs exercise.**
- **Call:** `client.search(query, max_results=6, search_depth="advanced")` (llama-index `base.py` `search`). r2r uses `client.extract(url, extract_depth="advanced")` — the **extract** endpoint (URL→content), NOT what we need; we need **search** (query→results).
- **Response shape (search):** `{"results": [{"content": <str>, "url": <str>}, ...]}` — the test's `mock_response` confirms exactly these two fields are consumed (`.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/tests/test_tools_tavily_research.py`).
- **Auth:** `api_key` → `TavilyClient(api_key=...)`; r2r sources it from `os.environ.get("TAVILY_API_KEY")` (`.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py`).
- **HTTP form (for a raw-fetch adapter):** the SDK wraps `POST https://api.tavily.com/search` with a JSON body `{api_key, query, max_results, search_depth}` — a single request. **Our port needs only `query → [{content,url}]`;** `max_results` (default 6) and `search_depth="advanced"` are the two params worth exposing as config.

## Coverage Corner 4 — Techniques

**Q5 — merge strategy: web results are CONCATENATED with surviving corpus text, not replacing it.**
- langgraph: `web_search` **appends** the joined web `Document` to the (already relevance-filtered) `documents` list, then `generate` runs over the union. Citation: `langgraph_crag.ipynb` (`web_search` + graph edges `transform_query → web_search_node → generate`).
- llama-index pack: keeps `relevant_text` (surviving corpus) and `search_text` (Tavily) as **two separate strings** carried by `QueryEvent(relevant_text, search_text)`, then builds a `SummaryIndex` over BOTH before answering. Citation: `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` (`TextExtractEvent`/`QueryEvent` events + workflow step list).
- **Takeaway:** merge = **append** web chunks to whatever corpus chunks survived. At OUR corpus-miss branch the surviving set is **empty** by definition (`reRetrieved.length === 0`), so "append" reduces to "use the web chunks" — the simplest correct case.

**Q6 — trigger condition + web-result→chunk shaping.**
- **Trigger:** langgraph `decide_to_generate` routes to the web branch when `web_search == "Yes"`, set in `grade_documents` whenever ANY doc grades `"no"`. In OUR flow the equivalent trigger is already located and stricter: the corpus-miss point at `corrective-retrieve.ts:50-52` where the graded-irrelevant + rewrite + re-retrieve still yields **zero** chunks. Citation: `langgraph_crag.ipynb` (`grade_documents`, `decide_to_generate`).
- **Shaping:** each Tavily result `{content, url}` becomes a chunk with `text ← content`, `source ← url`. langgraph joins all results into ONE `Document`; the pack keeps them as text. **For us:** map each result to one `ScoredChunk` (text=content, a synthetic score, source metadata=url) so citations survive — closer to r2r, which builds one `WebPageSearchResult` per result with `title/link=url`, `snippet=content` and **truncates content > 100_000 chars**. Citation: `.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py` (result loop + truncation).

**Q7 — failure handling: fail-soft to EMPTY on every failure (missing key, import, any exception).**
r2r is the production pattern: `api_key = os.environ.get("TAVILY_API_KEY")`; if missing →
`logger.warning(...)` + return **empty** result; `except ImportError` → `logger.error` + empty;
`except Exception as e` → `logger.error(f"Error during Tavily search: {e}")` + empty. llama-index's
`extract` similarly returns `[]` when `response.get("results", [])` is empty. Citation:
`.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py` (the
try/except returning `AggregateSearchResult()` empty on every error path).
**Takeaway:** our adapter fail-softs to `[]` on timeout / 5xx / rate-limit / empty / missing-key; the
corrective branch then falls back to the original (empty) corpus set — the web fallback **never fails
the answer**, exactly matching the existing corrective fail-soft posture (`corrective-retrieve.ts:54-59`).

## Cross-cutting Comparison

| Dimension | langgraph_crag | llama-index (pack + tool) | r2r | → looprag M3 |
|---|---|---|---|---|
| Node shape | `web_search(state)→state`, pure | workflow `@step` events | `async execute()` tool | `WebSearch.search(query,signal)→WebChunk[]` port (DIP) |
| Tavily call | `TavilySearchResults(k=3).invoke({query})` | `client.search(query,max_results,search_depth)` | `client.extract(url)` (not needed) | `search(query,max_results,search_depth="advanced")` |
| Response fields used | `content` | `content`, `url` | `raw_content`, `url` | `content`→text, `url`→source |
| Merge | append web `Document` to filtered docs | concat `relevant_text` + `search_text` | collector aggregate | append web chunks (corpus empty at our branch) |
| Failure posture | (notebook — none) | empty→`[]` | **fail-soft to empty on ALL errors** | fail-soft to `[]` → corpus fallback |
| Dep | `langchain_community` Tavily tool | `tavily` SDK | `tavily` SDK (lazy/optional) | `@tavily/core` vs `fetch` — `/deps-audit` |
| Mock seam | mock `web_search_tool.invoke` | `@patch("tavily.TavilyClient")` | env + import guard | inject fake `WebSearch` port |

## ADRs

### D1 — A `WebSearch` port (DIP), adapter calls Tavily

**Decision:** the domain declares `interface WebSearch { search(query, signal?) → Promise<ScoredChunk[]> }`; an infrastructure adapter implements it against Tavily. Injected into `PipelineDeps` like the M1 `grader`/`rewriter` ports.
**Rationale:** mirrors the proven M1 port shape (`architecture.md` DIP boundary); the corrective function stays unit-testable with a fake (Q1/Q2 mock seam). **Alternatives:** call Tavily inline in `corrective-retrieve.ts` (rejected — untestable, couples domain to an HTTP SDK, violates `architecture.md`).

### D2 — Fail-soft to empty (borrow r2r's production posture)

**Decision:** the adapter returns `[]` on missing key / timeout / 5xx / rate-limit / empty / import error, logging with context; it never throws into the corrective flow.
**Rationale:** r2r's exact pattern (`tavily_extract.py` try/except→empty) + our existing corrective fail-soft (`corrective-retrieve.ts:54-59`) — a web hiccup degrades to corpus, never fails the answer (`error-handling.md` — recoverable external-I/O). **Alternatives:** propagate web errors (rejected — a flaky external API would fail answers that the corpus alone could still serve).

### D3 — Wire at the corpus-miss branch; web chunks ARE the result there

**Decision:** at `corrective-retrieve.ts:50-52`, when `reRetrieved.length === 0` AND `opts.corrective_web_fallback === true` AND a `webSearch` port is injected, return the web chunks (mapped `content→text`, `url→source`); else keep today's behavior (return original chunks).
**Rationale:** the surviving corpus set is empty by definition of the branch, so the langgraph "append" merge reduces to "use web" (Q5). Keeps the change to one branch, bounded (one web call, no loop). **Alternatives:** a new graph/stage (rejected — stages-not-graph ADR from the CRAG blueprint; KISS).

### D4 — Dep decision deferred to `/deps-audit` (`@tavily/core` vs `fetch`)

**Decision:** the plan runs `/deps-audit` on `@tavily/core`; the port interface is identical for an SDK or a raw-`fetch` adapter, so the choice is a CVE/cost/maintenance call, leaning `fetch` (Rule 9, single endpoint) unless the audit favors the SDK.
**Rationale:** Q3/Q4 — one endpoint, two response fields; both refs treat Tavily as optional. **Alternatives:** mandate `@tavily/core` now (rejected — M3 DoD requires the CVE gate first).

### D5 — Off by default: flag + config, fail-closed to corpus

**Decision:** gated by `opts.corrective_web_fallback` (default false) + `LOOPKNOWLEDGE_TAVILY_API_KEY`. Missing key → port not wired → branch no-ops to today's corpus fallback.
**Rationale:** M3 DoD "off by default"; no key = no external call = no cost/leak (fail-closed). **Alternatives:** on by default (rejected — surprise cost + external dep for every corpus-miss).

## Recommendations for the project

1. Add `WebSearch` port (domain) + a Tavily adapter (infra) — `search(query, {maxResults, searchDepth:'advanced'}, signal) → ScoredChunk[]`, fail-soft to `[]` (D1, D2).
2. Wire the port at `corrective-retrieve.ts:50-52` behind `corrective_web_fallback` + `LOOPKNOWLEDGE_TAVILY_API_KEY` (D3, D5).
3. Run `/deps-audit` on `@tavily/core`; decide SDK vs `fetch` (D4); the plan pins the version + CVE status.
4. Tests: unit mocks the port (Q1 seam); integration hits a **stub HTTP server** (never live Tavily); failure scenarios cover timeout / 5xx / rate-limit / empty / missing-key → each degrades to corpus (Q7 + `cycle-plan` failure-scenarios contract).
5. Map each Tavily result to one `ScoredChunk` (text=content, source=url, synthetic score) so answer citations survive (Q6, r2r shape).
6. Eval (M2 harness): measure grounded-answer rate on **corpus-miss** questions with the flag on vs off — the M3 DoD "web fallback improves grounded-answer rate" gate.

## Blocked questions (if any)

None — all 7 research questions answered with resolvable citations.

## Halt-loop progress (audit trail)

- Q1 done — mock seam = `@patch("tavily.TavilyClient")` (llama-index test).
- Q2 done — `web_search(state)→state` pure node (langgraph).
- Q3 done — both refs use Python `tavily` SDK; TS dep-vs-fetch deferred to `/deps-audit` (D4).
- Q4 done — `search(query,max_results,search_depth) → {results:[{content,url}]}`; auth `TAVILY_API_KEY`.
- Q5 done — merge = append web chunks to surviving corpus (empty at our branch).
- Q6 done — trigger = zero relevant after rewrite; shape each result → chunk (content/url).
- Q7 done — fail-soft to empty on every failure (r2r production pattern).

## Related

- `crag-self-rag-blueprint.md` (ADR D5 deferred this; Q4 Tavily dep; Rec #7).
- Integration point: `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts:50-52`.
- Rules: `architecture.md` (DIP port), `testing.md` (mock seam), `error-handling.md` (fail-soft), Rule 9 (dep-vs-fetch).

---

**`/discover-confidence` verdict:** SHIPPABLE_WITH_CAVEATS (89) — 2026-07-02. All hard dimensions 100% (research_coverage, blueprint_completeness); reference_citations 100% (no fabricated paths); only a cosmetic `soft_floor_citation_density_low`. Ready to feed `/to-plan`.
