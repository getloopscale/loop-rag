# Discovery Plan: Corrective RAG (CRAG) + Self-Reflective RAG (Self-RAG)

> **Version 1.0** — Investigate how the canonical CRAG and Self-RAG reference implementations grade retrieved documents, critique generated answers, and take corrective action — so we can design a `Grader` port + corrective/self-reflective pipeline stages for `@usetheo/rag` WITHOUT adopting LangGraph (we implement the *technique*, not the framework — Unbreakable Rule 9). In scope: **langgraph** reference notebooks (canonical CRAG/Self-RAG/Adaptive flows + the exact grading prompts), **llama-index** `corrective_rag_pack.ipynb` (a second CRAG lineage), and **r2r** (agentic RAG in a production framework — orchestration + deps + test datapoint). The blueprint decides: which grading signals to reuse (our cross-encoder reranker already scores relevance), the grading-prompt design, decision thresholds, the orchestration shape (plain pipeline stages vs a graph), and the hard dependency on an evaluation harness (R2.3) to prove the technique reduces hallucination.

**Slug:** `crag-self-rag`
**Owner:** paulohenriquevn
**Created:** 2026-06-23
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

The RAG core ships retrieve (vector/keyword/hybrid+RRF) → optional cross-encoder rerank → generate (rc.32/rc.34). It has NO critique/correction loop: bad-but-retrieved documents flow straight into generation (hallucination risk), and the existing `Answer.confidence` (`high|medium|low`, `packages/core/src/contract/answer/answer.ts:18`) is unset. CRAG adds a relevance grade → corrective action (query rewrite / external fallback); Self-RAG adds reflection (retrieve-on-demand, document-relevance, groundedness/utility critique) with a regenerate loop. Crucially, we already own half of CRAG's "evaluate documents" step — the reranker (`packages/core/src/domain/rerankers/index.ts`) produces per-doc relevance scores. This discovery extracts the grading-prompt design + decision flow from the references so a TS port reuses what we have. Project rules in scope: `.claude/rules/architecture.md` (DIP — Grader is an injectable port; NO graph-framework dependency), `.claude/rules/testing.md` (the critique steps must be deterministically testable via a stub grader, and measured via an eval harness).

## Objective

Produce a blueprint that lets us decide the concrete design of corrective + self-reflective RAG for `@usetheo/rag`: the `Grader` port surface, the grading prompts/thresholds, the corrective/reflective stage flow, the orchestration shape (stages vs graph), the new dependencies (if any), and the evaluation-harness dependency.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for langgraph / llama-index / r2r
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/langgraph/` | `examples/rag/langgraph_crag.ipynb`, `langgraph_self_rag.ipynb`, `langgraph_adaptive_rag.ipynb` | Canonical CRAG/Self-RAG/Adaptive flows + the exact binary grader prompts |
| `.claude/knowledge-base/references/llama-index/` | `docs/examples/workflow/corrective_rag_pack.ipynb` | A second CRAG lineage (different framework) — contrast the grading + corrective design |
| `.claude/knowledge-base/references/r2r/` | `py/core/agent/base.py`, `py/tests/integration/test_retrieval.py` | Agentic RAG in a production framework — orchestration shape, deps, and how retrieval/critique is tested |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/langgraph/` (the library `libs/` source) | We study the reference NOTEBOOKS (technique), not LangGraph's engine — we are NOT adopting the framework |
| `.claude/knowledge-base/references/llama-index/` (everything except the CRAG notebook) | One representative CRAG pack is enough; the rest is unrelated integrations |
| `.claude/knowledge-base/references/r2r/` (web/frontend/docs) | Only the agent + retrieval test are relevant |
| `.claude/knowledge-base/references/*/dist/`, `build/`, `node_modules/`, `.git/`, `*.lock` | Build artifacts / VCS internals |
| `.claude/knowledge-base/references/{openai-node,stripe-node,bullmq,pg-boss,inngest-js,anythingllm}/` | Not RAG-critique designs; out of scope for this discovery |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** langgraph: 3h (canonical — the grading prompts + 3 flows), llama-index: 1.5h (second CRAG lineage), r2r: 1.5h (orchestration + deps + tests).

**Rationale:** the langgraph notebooks are the de-facto reference for both techniques and carry the exact prompts/thresholds, so deepest dive. llama-index gives a contrasting CRAG design. r2r answers the production-orchestration + deps + testing corners.

**Alternatives considered:** langgraph-only (rejected — loses the cross-framework contrast that separates technique from framework idiom); cloning the original Self-RAG author repo (rejected — research code, the langgraph notebook distills it more readably).

**Stop condition — per question (mandatory):** when a question's Fase A returns empty after 3 query-variant retries, mark it BLOCKED with reason "Fase A exhausted" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** when a project's budget is exhausted with questions pending, mark them BLOCKED "budget exhausted" and continue; if every remaining project is in the same state, emit `<promise>BLUEPRINT_BLOCKED</promise>`.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3).

**Consequences:** the halt-loop stops on budget exhaustion; blocked questions surface explicitly as next-discovery seed.

### D2 — Notebooks are text-shape; read cells directly

**Decision:** the `.ipynb` references are JSON; read the source cells (prompts, graph nodes, conditional edges) directly — Fase A may be a `grep`/scan over the notebook JSON for prompt strings + node names, Fase B reads the surrounding cell.

**Rationale:** the value is in the prompt text + the decision flow, which live in code/markdown cells. KISS — no notebook execution.

**Consequences:** citations point at the notebook path (the section/cell is identified in prose); line numbers within a notebook JSON are noisy, so cite the file + the cell's identifying string.

### D3 — Borrowed patterns must respect our locked boundaries

**Decision:** every pattern proposed for adoption is evaluated against `architecture.md` (DIP — Grader as an injectable port; NO graph-framework dependency; corrective/reflective steps are composable pipeline stages behind opt-in flags like `rerank` is today) and `testing.md` (stub-grader determinism + eval-harness measurement). A pattern that requires LangGraph is recorded as "rejected — conflicts with Rule 9 / our pipeline design".

**Rationale:** Rule 9 means borrow the *technique* (grading prompts, decision flow), not adopt a heavy Python-first graph framework into our TS pipeline.

**Consequences:** the Recommendations are filtered through our own architecture, not a transcription of LangGraph idioms.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — locate) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is CRAG's decision flow — how are retrieved docs graded, and which corrective action (proceed / query-rewrite / external-or-web fallback) fires on which verdict (correct / ambiguous / incorrect)? | techniques | `.claude/knowledge-base/references/langgraph/`, `.claude/knowledge-base/references/llama-index/` | Scan `langgraph/examples/rag/langgraph_crag.ipynb` + `llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` for `grade`, `web_search`, `transform_query`, `binary_score` node/edge names | Read the grade node + the conditional edges + the corrective nodes in both; capture the verdict→action mapping | Decision-flow table: verdict → action, per project, with `path` citations + a normalized flow for our pipeline |
| Q2 | What does Self-RAG reflect on — the retrieve-on-demand decision, document-relevance (ISREL), groundedness/support (ISSUP), utility (ISUSE) — and how does the regenerate loop work? | techniques | `.claude/knowledge-base/references/langgraph/` | Scan `langgraph/examples/rag/langgraph_self_rag.ipynb` for `grade_generation`, `hallucination`, `useful`, `decide_to_generate`, `transform_query` | Read each grade node + the loop edges; capture the 3 critique checks + the regenerate/give-up termination | The 4 reflection checks (retrieve?/ISREL/ISSUP/ISUSE) + the loop termination, with citations |
| Q3 | What are the EXACT grading prompts + score parsing/thresholds (binary yes/no graders) used for doc-relevance, hallucination/groundedness, and answer-utility — and the adaptive retrieve-or-not router? | techniques | `.claude/knowledge-base/references/langgraph/` | Scan `langgraph_crag.ipynb`, `langgraph_self_rag.ipynb`, `langgraph_adaptive_rag.ipynb` for the system-prompt strings + `binary_score` / structured-output schemas | Read each grader prompt + its structured-output parsing | Verbatim-cited prompt templates + output schema (yes/no) + any threshold, ready to adapt to our LLM provider |
| Q4 | What runtime dependencies do the reference impls require (LLM grader model, web-search tool e.g. Tavily, vectorstore) — and which can we satisfy with what we already have (cross-encoder reranker as relevance grader, OpenAI LLM)? | deps | all three | SKIP Fase A (text/import-shape) — scan the notebooks' install/import cells + `r2r/py/core/agent/base.py` imports | Read each import/pip cell + the r2r agent's tool deps | Dependency table per project (grader model, web tool, store) + a "what WE already have vs what's NEW" column |
| Q5 | What is the orchestration shape — a LangGraph `StateGraph` (nodes + conditional edges + shared state) vs a plain sequential loop — and can the same control flow be expressed with our injectable pipeline stages WITHOUT a graph framework? | tools | `.claude/knowledge-base/references/langgraph/`, `.claude/knowledge-base/references/r2r/` | Scan `langgraph_crag.ipynb` for `StateGraph`, `add_node`, `add_conditional_edges`, the `GraphState` typeddict; scan `r2r/py/core/agent/base.py` for the agent loop | Read the graph build + state definition; read r2r's loop | Orchestration comparison (graph vs loop vs our stages) + a sketch of the equivalent stage flow in our pipeline |
| Q6 | How do the references TEST / evaluate the grading + critique steps (stubbed graders? eval datasets? a faithfulness metric?) — what does this imply for our deterministic stub-grader tests AND the evaluation-harness (R2.3) dependency? | tests | `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/langgraph/` | Scan `r2r/py/tests/integration/test_retrieval.py` for retrieval/critique assertions; scan the notebooks for any eval/metric cell | Read the r2r retrieval tests + any notebook eval section | Testing approach per project + a recommendation for our stub-grader determinism + whether R2.3 (faithfulness metric) is a hard prerequisite |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question count: 6 (within 5–10; techniques 3 = max; deps/tools/tests 1 each = min). No corner empty.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | each `.claude/knowledge-base/references/{project}/{path}` declared in the question exists | mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 retries attempted | after 3 empty retries, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | blueprint section under Qx has ≥ 1 citation | re-iterate Qx (1 retry max) |
| Mid-loop sanity | ≥ 1 citation per 200 words of blueprint prose | add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | project budget (D1) not exhausted | when exhausted, mark remaining Qx BLOCKED "budget exhausted"; advance |
| Before promising complete | all 4 coverage corners populated + ≥ 1 ADR synthesizes a decision | refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] ≥ 1 ADR synthesizes a decision (Grader port shape, grading-prompt design, stages-vs-graph, eval-harness dependency)
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one project rule — D1/D2 invoke KISS, D3 invokes Rule 9 (Não Reinvente) + `architecture.md` (DIP) + `testing.md` (stub determinism + eval)
