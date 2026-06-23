# Blueprint: Corrective RAG (CRAG) + Self-Reflective RAG (Self-RAG) for `@usetheo/rag`

> **Version 1.0** — Synthesizes the canonical CRAG + Self-RAG reference implementations (langgraph notebooks), a second CRAG lineage (llama-index `corrective_rag_pack`), and a production agentic-RAG framework (r2r) into a concrete design for `@usetheo/rag`. Headline: both techniques reduce to **binary LLM graders + a bounded corrective/regenerate loop** — no graph framework required. We already own the relevance signal (cross-encoder reranker) and the target for the groundedness verdict (the unused `Answer.confidence` field). The only NEW dependency is a web-search tool (Tavily), needed ONLY for CRAG's "incorrect → external fallback" branch — which we DEFER. Recommended path: ship Self-RAG groundedness self-check first (cheapest, reuses `confidence`), then CRAG relevance-gate + query-rewrite (reuses the reranker), with the evaluation harness (R2.3) as a companion to MEASURE the win (not a hard prerequisite — the references ship without eval metrics).

**Slug:** `crag-self-rag`
**Source plan:** `.claude/knowledge-base/discoveries/plans/crag-self-rag-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-23 via `/discover-execute`
**Confidence verdict:** SHIPPABLE_WITH_CAVEATS (89 — weighted_avg 100, 0 hard caps; soft floor: citation-density, expected for a design-synthesis blueprint) via `/discover-confidence` 2026-06-23

## Context

The RAG core ships retrieve (vector/keyword/hybrid+RRF) → optional cross-encoder rerank → generate. It has no critique/correction loop: bad-but-retrieved docs flow into generation (hallucination risk), and `Answer.confidence` (`packages/core/src/contract/answer/answer.ts:18`) is unset. CRAG adds doc-relevance grading → corrective action; Self-RAG adds groundedness + utility critique with a regenerate loop. Per Unbreakable Rule 9, we borrow the technique (grading prompts + decision flow), not LangGraph.

## Objective

Decide the concrete design of corrective + self-reflective RAG for `@usetheo/rag`: the `Grader` port, the grading prompts/thresholds, the corrective/reflective stage flow, the orchestration shape, the new dependencies, and the eval-harness relationship.

---

## Coverage Corner 1 — Integration Tests

### langgraph (notebooks)

No automated tests / eval metrics — the CRAG/Self-RAG/adaptive notebooks demonstrate flows via manual `print` inspection only (`.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb`, `langgraph_self_rag.ipynb`). Implication: the reference does NOT prove quality; it proves the flow runs.

### llama-index

`corrective_rag_pack.ipynb` (`.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb`) renders the answer with `display(Markdown(...))` for human review — no metric assertions.

### r2r

`.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` tests retrieval/agent end-to-end with a **real** LLM (`openai/gpt-4.1`); asserts `results.completion is not None`, message counts, result structure — **NOT** the grading verdicts or answer groundedness. No faithfulness/eval metric anywhere.

**Takeaway for us:** none of the references test the critique deterministically or measure faithfulness. WE must do better: (a) decouple graders behind a port so unit tests inject a **stub grader** and assert downstream routing ("grader says 'no' → `transform_query` runs"); (b) the impact-on-quality question (does the loop actually reduce hallucination?) needs the **eval harness (R2.3)** — see ADR D6.

---

## Coverage Corner 2 — Dependencies

| Project | Grader LLM | Web tool | Vector store | Citation |
|---|---|---|---|---|
| langgraph_crag | `gpt-4o-mini` (grade) / `gpt-3.5-turbo` (gen) | **Tavily** | Chroma | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (pip cell + grader node) |
| langgraph_self_rag | `gpt-4o-mini` (all graders) | none | Chroma | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb` (pip cell) |
| langgraph_adaptive_rag | `gpt-4o-mini` | **Tavily** | Chroma (+ optional Cohere embed) | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_adaptive_rag.ipynb` (pip cell) |
| llama-index_crag | `gpt-4` | **Tavily** | llama-index default | `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` (install + `TavilyToolSpec`) |
| r2r | injected `llm_provider` | tool abstraction | abstraction | `.claude/knowledge-base/references/r2r/py/core/agent/base.py` (`self.llm_provider.aget_completion`) |

**What WE already have vs NEW:**

| Capability | Status in `@usetheo/rag` |
|---|---|
| LLM grader (binary yes/no) | ✅ have — OpenAI `LlmProvider` port (gpt-4o-mini) |
| Relevance signal | ✅ have — cross-encoder reranker (`rerank_score`) is a cheaper relevance pre-filter than an LLM grade |
| Vector store | ✅ have — pgvector |
| Groundedness target field | ✅ have — `Answer.confidence` (`high\|medium\|low`, unused) |
| **Web search (Tavily)** | ❌ **NEW** — needed ONLY for CRAG "incorrect → web fallback"; DEFER (ADR D5) |

**Takeaway:** Self-RAG needs **zero new deps** (LLM graders only). CRAG's internal branch (relevance-gate + query-rewrite + re-retrieve) needs zero new deps. Only the CRAG *web fallback* needs Tavily — defer it.

---

## Coverage Corner 3 — Tools

### Orchestration shape — graph vs loop

- **langgraph_crag** uses a `StateGraph` with a `GraphState` TypedDict (`question, generation, web_search, documents`), `add_node` (retrieve/grade_documents/generate/transform_query/web_search_node) and `add_conditional_edges` (`decide_to_generate`). Citation: `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (graph-build node).
- **r2r** uses a plain `while not self._completed and iterations_count < self.config.max_iterations` loop: LLM call → `process_llm_response` (handles tool calls) → repeat. Citation: `.claude/knowledge-base/references/r2r/py/core/agent/base.py` (the `arun`/loop, ~lines 114-134, with a summary on max-iterations).

**Takeaway:** the graph is presentational; the same control flow is a **plain sequential stage chain + a bounded loop** (r2r proves production agentic RAG runs on a simple `while` with a `max_iterations` ceiling). We express CRAG/Self-RAG as injectable pipeline stages — NO graph dependency (ADR D2). Equivalent flow:

```
# CRAG (corrective) — linear, no loop needed for the internal branch
retrieve → grade_relevance(reranker/LLM) → if any irrelevant: transform_query → re-retrieve (or web fallback*) → generate
# Self-RAG (self-reflective) — bounded loop
for i in 0..max_iters:
  retrieve → grade_relevance → (filter) → generate
  → grade_groundedness(answer, docs)  # → Answer.confidence
      not grounded → regenerate (i++)
  → grade_utility(answer, question)
      not useful → transform_query → retry (i++)
  → done
# on max_iters: return best-effort answer flagged confidence=low
```

---

## Coverage Corner 4 — Techniques

### T1 — CRAG decision flow (verdict → corrective action)

| Project | Grade | Verdict → action | Citation |
|---|---|---|---|
| langgraph_crag | per-doc binary `GradeDocuments {binary_score: yes\|no}` | ANY doc "no" → set `web_search=Yes` → `transform_query` → `web_search_node` → generate; ALL relevant → generate; ALL filtered → `transform_query` | `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (grade_documents + decide_to_generate) |
| llama-index_crag | per-node "yes"/"no" via `DEFAULT_RELEVANCY_PROMPT_TEMPLATE` | filter "yes" nodes; if any "no" → `DEFAULT_TRANSFORM_QUERY_TEMPLATE` rewrite → Tavily search → merge relevant+web → answer | `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` (eval_relevance + transform_query steps) |

Both: binary per-doc relevance grade → if any irrelevant, rewrite the query and augment (web). The CRAG "ambiguous" middle state in the popular description maps to "some relevant, some not → proceed with the relevant subset + augment".

### T2 — Self-RAG reflection (3 critique checks + regenerate loop)

From `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb`:

1. **ISREL — document relevance** (`grade_documents`, `GradeDocuments`): filter irrelevant docs.
2. **ISSUP — groundedness/hallucination** (`hallucination_grader`, `GradeHallucinations`): is the generation supported by the docs? "no" → **regenerate**.
3. **ISUSE — answer utility** (`answer_grader`, `GradeAnswer`): does the answer resolve the question? "no" → **transform_query** + re-retrieve.

The edge `grade_generation_v_documents_and_question` returns `not supported` (→ regenerate) / `not useful` (→ transform_query) / `useful` (→ END). Termination is a max-iteration ceiling (r2r pattern).

### T3 — The EXACT grading prompts (verbatim, to adapt to our `LlmProvider` structured output)

From `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb` (+ identical relevance prompt in `langgraph_crag.ipynb`):

**(a) Document relevance** — schema `{binary_score: "yes"|"no"}`:
> "You are a grader assessing relevance of a retrieved document to a user question. It does not need to be a stringent test. The goal is to filter out erroneous retrievals. If the document contains keyword(s) or semantic meaning related to the user question, grade it as relevant. Give a binary score 'yes' or 'no' score to indicate whether the document is relevant to the question."

**(b) Hallucination / groundedness** — schema `{binary_score: "yes"|"no"}`:
> "You are a grader assessing whether an LLM generation is grounded in / supported by a set of retrieved facts. Give a binary score 'yes' or 'no'. 'Yes' means that the answer is grounded in / supported by the set of facts."

**(c) Answer utility** — schema `{binary_score: "yes"|"no"}`:
> "You are a grader assessing whether an answer addresses / resolves a question. Give a binary score 'yes' or 'no'. 'Yes' means that the answer resolves the question."

**(d) Adaptive retrieve-or-not router** (`.claude/knowledge-base/references/langgraph/examples/rag/langgraph_adaptive_rag.ipynb`) — schema `{datasource: "vectorstore"|"web_search"}`:
> "You are an expert at routing a user question to a vectorstore or web search. The vectorstore contains documents related to {topics}. Use the vectorstore for questions on these topics. Otherwise, use web-search."

All graders are binary (no numeric threshold) — "yes"/"no" via structured output. Our OpenAI provider supports structured output; map each to a small zod schema.

---

## Cross-cutting Comparison

| Dimension | langgraph | llama-index | r2r |
|---|---|---|---|
| Technique | CRAG + Self-RAG + Adaptive (canonical) | CRAG only | Agentic (tool-calling, NOT CRAG grading) |
| Grader | binary LLM (`gpt-4o-mini`) | binary LLM (`gpt-4`) | injected LLM; no relevance/groundedness grader |
| Corrective action | rewrite + Tavily web | rewrite + Tavily web | tool calls |
| Orchestration | `StateGraph` | workflow events | plain `while` loop + max_iterations |
| Web dep | Tavily | Tavily | tool abstraction |
| Tests/eval | none (manual) | none (manual) | integration (real LLM), no grading/eval asserts |

## ADRs

### D1 — A `Grader` port (DIP), reusing the reranker for relevance

**Decision:** introduce a `Grader` port with binary methods: `gradeRelevance(question, chunk)`, `gradeGroundedness(answer, docs)`, `gradeUtility(question, answer)` — an LLM-backed impl using our `LlmProvider` + structured output. For document relevance, the **cross-encoder reranker `rerank_score` is the default cheap pre-filter** (threshold), with the LLM relevance grader as an optional stricter pass.

**Rationale:** DIP (`architecture.md § 2`) — graders are injectable, so unit tests use a stub. We already produce a relevance score (reranker) — using an LLM call per doc when a cross-encoder already scores relevance is wasteful (KISS). Citation: `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb` (binary grader pattern).

**Alternatives considered:** LLM grade every doc (rejected — N extra LLM calls when the reranker already scores; keep LLM grade as opt-in strict mode); no port / inline (rejected — untestable, violates DIP).

**Consequences:** graders are stubable + swappable; relevance is cheap by default.

### D2 — Linear stages + a bounded loop; NO graph framework

**Decision:** implement CRAG/Self-RAG as injectable pipeline stages behind opt-in flags (`corrective`, `self_check`) — exactly like `rerank` today — with a `max_iterations` ceiling for the Self-RAG regenerate loop. NO LangGraph / graph engine.

**Rationale:** Rule 9 (borrow technique, not framework). r2r proves production agentic RAG runs on a plain `while + max_iterations` (`.claude/knowledge-base/references/r2r/py/core/agent/base.py`); the langgraph StateGraph is presentational. Our pipeline is the orchestrator.

**Alternatives considered:** adopt a TS graph lib (rejected — heavy dep for a flow that's a function + a loop); LangGraph (rejected — Python-first, heavy, conflicts with our TS pipeline).

**Consequences:** zero new orchestration deps; flags compose; bounded loop prevents runaway cost.

### D3 — Grading prompts adopted verbatim, adapted to our structured output

**Decision:** adopt the 4 binary grader prompts (T3) into our LLM grader, each with a small zod output schema (`{binary_score: 'yes'|'no'}` / `{datasource: ...}`).

**Rationale:** these are battle-tested prompts from the canonical reference; re-authoring risks worse graders (Rule 9). Citation: `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_self_rag.ipynb`, `langgraph_adaptive_rag.ipynb`.

**Alternatives considered:** invent our own prompts (rejected — no reason to; these are proven).

**Consequences:** predictable binary graders; easy to tune later.

### D4 — Self-RAG groundedness → the existing `Answer.confidence`

**Decision:** map the groundedness (ISSUP) verdict to the existing `Answer.confidence` field: grounded+useful → `high`, grounded-not-useful or after-retry → `medium`, not-grounded-at-max-iters → `low`. `self_check=true` is opt-in.

**Rationale:** the field already exists and is unused (`packages/core/src/contract/answer/answer.ts:18`) — wiring it gives users a hallucination signal with no new contract surface (KISS/YAGNI).

**Alternatives considered:** a new `groundedness_score` field (rejected — `confidence` already models this; don't expand the contract).

**Consequences:** users get a confidence signal; backward-compatible (optional field).

### D5 — DEFER the CRAG web-search fallback (Tavily)

**Decision:** v1 of CRAG uses **query-rewrite + internal re-retrieve** only. The "incorrect → web search" branch (Tavily) is DEFERRED to a later slice.

**Rationale:** Tavily is the only NEW runtime dep + adds cost + auth + an external-I/O failure surface. The internal rewrite+re-retrieve covers the "ambiguous" case with zero new deps; web fallback is YAGNI until users hit the "nothing relevant in the corpus" case often. Citation: all three CRAG refs require Tavily for the web branch only.

**Alternatives considered:** ship web fallback now (rejected — new dep + cost before demand is proven).

**Consequences:** CRAG v1 has zero new deps; web fallback is a clean follow-up slice (`/deps-audit` Tavily then).

### D6 — Eval harness (R2.3) is a COMPANION, not a hard prerequisite

**Decision:** ship CRAG/Self-RAG opt-in with **stub-grader unit tests** (deterministic routing assertions) now; sequence the **eval harness (R2.3 — faithfulness/groundedness/recall@k)** alongside to MEASURE whether the loop actually improves answers.

**Rationale:** none of the references gate shipping on eval metrics (Corner 1) — so eval is not a hard blocker. BUT adding self-reflection without measurement is paying LLM cost on faith (Unbreakable Rule 1 — 95% confidence). R2.3 turns "feels better" into proof. Citation: `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` (asserts non-null, not quality).

**Alternatives considered:** block CRAG/Self-RAG on R2.3 (rejected — delays user value; refs prove the flow ships without it); ship with no eval ever (rejected — can't prove the cost is worth it).

**Consequences:** value ships incrementally; the win is measurable once R2.3 lands.

### D7 — Incremental slice order

**Decision:** (1) **Self-RAG groundedness self-check** (`self_check` flag → `confidence`; cheapest, zero new deps, attacks hallucination directly) → (2) **CRAG relevance-gate + query-rewrite** (`corrective` flag; reuses reranker) → (3) **eval harness R2.3** (companion) → (4) DEFERRED web fallback (Tavily).

**Rationale:** maximize ROI/lowest-risk first; each slice is independently shippable behind a flag.

**Consequences:** a clear 3-4 slice roadmap; no big-bang.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Add a `Grader` port (DIP) — LLM binary graders + reranker-as-relevance | D1, Q1/Q2/Q3, architecture.md | HIGH |
| 2 | Slice 1: Self-RAG groundedness self-check (`self_check` flag) → populate `Answer.confidence`; regenerate-once on not-grounded | D4, D7, Q2 | HIGH |
| 3 | Slice 2: CRAG relevance-gate + query-rewrite + internal re-retrieve (`corrective` flag), reusing `rerank_score` | D1, D2, D5, Q1 | HIGH |
| 4 | Adopt the 4 verbatim grader prompts with zod structured-output schemas | D3, Q3 | HIGH |
| 5 | Implement as linear stages + bounded loop (`max_iterations`), NO graph framework | D2, Q5, Rule 9 | HIGH |
| 6 | Slice 3 (companion): eval harness R2.3 (faithfulness/groundedness/recall@k) to measure the loop's impact | D6, Q6 | MEDIUM |
| 7 | DEFER web-search fallback (Tavily) to a later slice with its own `/deps-audit` | D5, Q4 | LOW |
| 8 | Expose `corrective` / `self_check` flags on `POST /v1/answers` + `/v1/answers/stream` (mirror the `rerank` flag wiring) | D2, Q1 | MEDIUM |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| — | None — all 6 answered with verified citations (r2r honestly recorded as orchestration/deps/test datapoint, not a CRAG-grading source, per edge-case EC-1) | — |

## Halt-loop progress (audit trail)

- Questions answered: 6 / 6
- Questions blocked: 0
- Coverage corners populated: 4 / 4
- ADRs synthesized: 7 (D1–D7)
- Citations: all to `.claude/knowledge-base/references/{langgraph,llama-index,r2r}` (paths verified on disk)
- Execution mode: direct Fase-B deep-read (research agent) — bounded scope, no ralph-loop (per `loop-engine-convention.md`)

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/crag-self-rag-plan.md`
- Edge-cases: `.claude/knowledge-base/reviews/crag-self-rag-edge-cases-2026-06-23.md`
- Confidence report: `.claude/knowledge-base/reviews/crag-self-rag-confidence-2026-06-23.md` (generated by `/discover-confidence`)
- Project rules linked: `.claude/rules/architecture.md` (DIP), `.claude/rules/testing.md` (stub determinism + eval), Unbreakable Rule 9 (Não Reinvente), Unbreakable Rule 1 (95% — measure before trusting)
- Existing building blocks: `packages/core/src/domain/rerankers/` (relevance signal), `packages/core/src/contract/answer/answer.ts:18` (`confidence`), `packages/core/src/domain/pipeline/query.ts:37` (the `rerank` flag pattern to mirror)
