# Discovery Plan: CRAG web-search fallback (Tavily) integration

> **Version 1.1** — Investigates how three reference CRAG implementations (langgraph_crag, llama-index corrective_rag_pack, r2r) integrate a Tavily web-search fallback into a corrective flow: the exact API contract, dep-vs-fetch decision (Rule 9), web↔corpus merge, mock/test seam, and failure handling. Output: a blueprint that lets `/to-plan` design a `WebSearch` port (DIP) behind a `corrective_web_fallback` flag at the corpus-miss branch of `corrective-retrieve.ts:50-52` with zero guesswork.

**Slug:** `crag-web-fallback`
**Owner:** theo-rag
**Created:** 2026-07-02
**Time budget:** 3h (per-project breakdown in ADR D1)

## Context

M1 shipped the CRAG corrective flow (`packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts`).
Its corpus-miss branch is explicitly parked for M3: at `corrective-retrieve.ts:50-52` a rewrite that
re-retrieves **nothing** falls back to the original chunks, with the code comment *"the genuine
corpus-miss case is M3's web fallback"*. The `crag-self-rag-blueprint.md` already made the **design**
decision (ADR D5 — defer Tavily; Q4 — Tavily is the only new dep; Recommendation #7 — later slice with
its own `/deps-audit`). What that blueprint did **not** produce is the **concrete integration delta**:
the exact Tavily API contract, whether a Tavily SDK is warranted vs a single-endpoint raw `fetch`
(Unbreakable Rule 9), how the references merge web results with corpus chunks, how they mock/test the
web node, and how they handle web-I/O failures. This discovery closes that delta. Respects
`.claude/rules/architecture.md` (the `WebSearch` port is a DIP boundary) and `.claude/rules/testing.md`
(the mock seam must align with our unit/integration split).

## Objective

Produce a blueprint that specifies how to add a `WebSearch` port (DIP) behind a `corrective_web_fallback`
flag at the corpus-miss branch — its API contract, dep decision, web→chunk shaping, merge strategy,
mock/test approach, and failure handling — so `/to-plan` writes the M3 plan without re-reading the refs.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] Recommendations section provides at least one concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/langgraph/` | `examples/rag/langgraph_crag.ipynb`, `examples/rag/langgraph_adaptive_rag.ipynb` | The `web_search_node` + `decide_to_generate` trigger shape |
| `.claude/knowledge-base/references/llama-index/` | `docs/examples/workflow/corrective_rag_pack.ipynb`; `llama-index-integrations/tools/llama-index-tools-tavily-research/` | The merge step + a testable Tavily client + its unit test (the mock seam) |
| `.claude/knowledge-base/references/r2r/` | `py/core/base/agent/tools/built_in/tavily_extract.py`, `py/core/base/agent/tools/built_in/web_scrape.py` | Production Tavily failure/auth patterns |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/langgraph/` (core + non-CRAG examples) | We borrow the CRAG node shape, not the graph engine (blueprint stages-not-graph ADR) |
| `.claude/knowledge-base/references/llama-index/` (the rest of the integrations) | Thousands of unrelated integrations |
| `.claude/knowledge-base/references/r2r/` (agent framework, DB providers) | Out of the web-fallback delta |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** langgraph 1h, llama-index 1.5h, r2r 0.5h.

**Rationale:** each reference contributes one corner best — langgraph = node shape + trigger; llama-index = merge + testable Tavily client + its test; r2r = production failure/auth. llama-index gets the most because it owns two corners (tests + techniques).

**Alternatives considered:** equal split (rejected — wastes budget on r2r's deep agent framework), single-ref deep-dive (rejected — no single ref covers test + merge + failure well).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants, mark the question BLOCKED with reason "Fase A exhausted" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's budget is exhausted with questions pending, mark the remaining as BLOCKED with reason "budget exhausted" and advance. If every remaining question across all projects is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` with the honest report — never `BLUEPRINT_COMPLETE` from a blocked state.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3).

**Consequences:** the halt-loop stops iterating a project when its budget is exhausted; blocked questions surface in the blueprint's `## Blocked questions` section as next-discovery seed.

### D2 — Investigation depth: notebooks read as text, not executed

**Decision:** `.ipynb` files are read via `Read`/`grep` on the JSON source cells; never executed (no kernel, no Tavily key). Python source files (`base.py`, `tavily_extract.py`) read end-to-end at the cited symbol.

**Rationale:** we extract the pattern (prompts, node wiring, API params, failure handling), not run it.

**Alternatives considered:** run the notebook (rejected — needs live keys + network, out of a read-only discovery); grep-only without reading bodies (rejected — misses the failure/merge semantics).

**Consequences:** answers are pattern + citation, never runtime output; trade-off is we cannot observe live response payloads (mitigated — the SDK source documents the response shape).

### D3 — References are Python; we borrow the contract, not the SDK (EC-2)

**Decision:** all three references use the Python `tavily` SDK; the blueprint extracts the **API contract + node shape + failure semantics** (language-agnostic), NOT the SDK. `/discover-execute` specifies the contract the TS `WebSearch` port satisfies; the TS dep decision (`@tavily/core` vs `fetch`) is deferred to `/deps-audit` in the plan.

**Rationale:** porting a Python SDK to TS would be reinvention against the wrong artifact (Rule 9); the durable artifact is the HTTP contract + semantics.

**Alternatives considered:** mandate `@tavily/core` now (rejected — dep choice needs the CVE + cost gate first, per M3 DoD).

**Consequences:** the blueprint must state the request/response contract concretely enough that either an npm SDK or a raw `fetch` adapter can satisfy the same port interface.

## Research Questions

Each question maps to a Coverage Corner (tests / deps / tools / techniques) and declares Fase A (broad map) + Fase B (deep read). Text-shape questions mark Fase A `SKIP`.

| # | Question | Corner | Reference project(s) | Fase A (broad map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does llama-index's Tavily tool test **mock** the API and assert results (the mock seam to copy)? | tests | `.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/` | `grep -nE 'patch\|Mock\|assert' tests/test_tools_tavily_research.py` | Read `tests/test_tools_tavily_research.py` + `llama_index/tools/tavily_research/base.py` | What is stubbed (`@patch("tavily.TavilyClient")`) + the asserted `Document` shape |
| Q2 | How is langgraph_crag's `web_search_node` isolated so it is independently testable (node in/out)? | tests | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` | `grep -n 'web_search' langgraph/examples/rag/langgraph_crag.ipynb` | Read the `web_search_node` cell | Node signature: state-in → state-out; where the web call sits |
| Q3 | Do the refs use a Tavily **SDK** or raw HTTP — and does a single-endpoint API justify a runtime dep vs native `fetch` (Rule 9)? | deps | `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/r2r/` | SKIP — text-shape (import lines) | Read `llama-index-integrations/tools/llama-index-tools-tavily-research/llama_index/tools/tavily_research/base.py:19` + `r2r/py/core/base/agent/tools/built_in/tavily_extract.py:56` | Both use the Python `tavily` SDK + a Rule-9 verdict for OUR TS stack (dep-vs-fetch deferred to `/deps-audit`) |
| Q4 | What is the exact Tavily API contract — endpoint, auth, request params (`query`, `max_results`, `search_depth`), response JSON shape? | tools | `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/r2r/` | SKIP — text-shape (method bodies) | Read `.../tavily_research/base.py` (`search`/`extract`) + `r2r/py/core/base/agent/tools/built_in/tavily_extract.py` | Endpoint + auth + request-param table + response field map |
| Q5 | How does corrective_rag_pack **merge** web results with corpus nodes before answering (concat / re-rank / replace)? | techniques | `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` | `grep -n 'search\|tavily\|combine\|nodes' docs/examples/workflow/corrective_rag_pack.ipynb` | Read the search + combine steps | The merge rule (e.g., append web text nodes to relevant corpus nodes) |
| Q6 | What **triggers** the web branch (exact condition) and how are web results shaped into chunk objects (text/source/score)? | techniques | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb`, `.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/web_scrape.py` | `grep -n 'decide_to_generate\|web_search' langgraph/examples/rag/langgraph_crag.ipynb` | Read `decide_to_generate` + `web_scrape.py` result mapping | Trigger predicate + web-result→chunk field mapping |
| Q7 | How do the refs handle Tavily **failures** (timeout / 5xx / rate-limit / empty) — fail-soft to corpus or propagate? | techniques | `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/r2r/` | SKIP — text-shape (try/except) | Read `.../tavily_research/base.py` + `r2r/py/core/base/agent/tools/built_in/tavily_extract.py` (try/except, defaults) | Per-failure behavior; fail-soft vs propagate evidence |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered |
| Dependencies | Q3 | Covered |
| Tools | Q4 | Covered |
| Techniques | Q5, Q6, Q7 | Covered |

**Coverage: 4/4 corners covered (100%)** — tests=2, deps=1, tools=1, techniques=3 (within 5-10 total; max 3/corner; min 1/corner). ✓

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | The `.claude/knowledge-base/references/{project}/{path}` in Fase A/B exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted (SKIP questions exempt) | After 3 empty retries, mark Qx BLOCKED "Fase A exhausted" |
| Q3 done-gate | States a **dep-vs-fetch verdict**, not just "they import tavily" | Re-iterate Q3 (1 retry) |
| Q4 done-gate | Enumerates request params + response fields | Re-iterate Q4 (1 retry) |
| Q7 done-gate | Each failure mode (timeout/5xx/rate-limit/empty) has a stated behavior | Re-iterate Q7 (1 retry) |
| Before promising complete | All 4 coverage corners have populated sections | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 7 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation points to a real `.claude/knowledge-base/references/{...}` path
- [ ] A Rule-9 dep decision (Tavily SDK vs raw `fetch`) stated as an ADR with evidence
- [ ] The web→chunk shaping + merge strategy specified concretely enough to design a `WebSearch` port
- [ ] At least one ADR section in the blueprint synthesizes decisions
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/crag-web-fallback-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules (Rule 9 for the dep decision; `architecture.md` DIP for the port; `testing.md` for the mock seam)
