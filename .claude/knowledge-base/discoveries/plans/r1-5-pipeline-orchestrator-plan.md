# Discovery Plan: R1.5 Pipeline orchestrator (ingest + query + answer)

> **Version 1.1** — Deep-research investigation into how reference projects (r2r — Python, deep RAG orchestrator with provider injection; supavec — TypeScript, lightweight controller-shape RAG) compose the end-to-end pipeline (ingest → chunk → embed → store → retrieve → generate → cite). Produces the blueprint that informs `/to-plan` for R1.5 implementation. Scope locked per CLAUDE.md pergunta #6 resolution (2026-06-04): R1.5 includes `generateAnswer()` end-to-end + `LlmProvider` DIP + 2 factories (stub + openai). Anthropic provider DEFERRED to R1.5.x.
>
> **Changelog v1.0 → v1.1 (2026-06-04):** Absorveu 7 ECs de `.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-edge-cases-2026-06-04.md`:
> - EC-1 (MUST FIX): Q1 Fase B — line range 1-200 estendida para end-to-end Read (957 LoC) com foco nos 6 entry methods (ingest_file_ingress, parse_file, augment_document_info, embed_document, store_embeddings, finalize_ingestion).
> - EC-2 (MUST FIX): Q2 Fase B — line range 60-200 estendida para 60-280 (cobre AgentFactory + RetrievalService.__init__ binding); deliverable expandido com binding-point analysis (construtor vs per-method).
> - EC-3 (SHOULD TEST): Q3 fallback checkpoint — se >50min em controllers Read sem análise, switch para Grep + targeted Read.
> - EC-4 (SHOULD TEST): r2r cumulative budget checkpoint — Q4 deve declarar focused-Read se Q1+Q2 consumiram >90min.
> - EC-5 (SHOULD TEST): Q2 deliverable separation — explicitar (a) verbatim r2r vs (b) inferred TS proposal.
> - EC-6 (DOCUMENT): ADR D5 reforçado — Q3 NÃO é re-litigation de #6.
> - EC-7 (DOCUMENT): Q5 RAGAS Python ambiguity nota explícita.

**Slug:** `r1-5-pipeline-orchestrator`
**Owner:** paulohenriquevn
**Created:** 2026-06-04
**Time budget:** 5h total (r2r 2h + supavec 1h + web 2h)

## Context

R1.4.x.2 shipped (`v0.0.0-rc.7`, commit `e744b65`) closing all retrieval-side caveats. CLAUDE.md `## Roadmap macro` R1.5 row declares the next slice as `Pipeline orchestrator (ingest + query + answer)` with Goal SMART gate `e2e_assertions_passing >= 3` covering (a) `ingest(file)` returns doc_id + chunk_count > 0, (b) `query(question)` returns top-1 chunk containing answer fact, (c) `answer(question)` returns `answer` + `citations[]` where `citations[0].chunk_id == top-1.id`.

Trigger evidence:
- R1.5 SEED plan (`.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-seed-plan.md`) v0.1 declares "BLOCKED on #6" — now resolved (commit `f22d89e`, 2026-06-04).
- CLAUDE.md "Decisões travadas → Componentes do pipeline" row LLM providers locks the DIP shape: `LlmProvider` interface + `createStubLlmProvider` + `createOpenAILlmProvider`; subpath `looprag/llm-providers`.
- R1.4 review F-tests-1 deferred to R1.5: OpenAI semantic gate end-to-end (R1.4 dogfood-gate stubbed both seed AND query; R1.5 must close).

Project rules consumed: `architecture.md` (DIP, `_internal/` convention), `testing.md` (pyramid, integration tests against real pgvector), `contracts-and-integration-tests-golden-rule.md` (NEW public contracts EXTENDED declared upfront).

## Objective

What should the produced blueprint enable us to decide?

> **For R1.5 implementation: (1) the canonical pipeline orchestrator shape — class? function? object with bound methods? — informed by r2r (heavyweight) and supavec (lightweight) precedents; (2) where the `LlmProvider` interface contract should live (`src/llm-providers/types.ts` vs `src/pipeline/types.ts`); (3) the e2e integration test pattern that exercises all 3 Goal SMART gates with a deterministic stub LLM provider; (4) which existing R1.1-R1.4 public exports the orchestrator consumes vs reuses internally.**

Measurable success criteria:

- [ ] All 8 research questions answered with citations to `.claude/knowledge-base/references/` OR allowlisted URL snapshots
- [ ] Cross-cutting comparison table populated for r2r + supavec (in-scope ref projects) AND prior_art sources
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/py/` | `core/main/services/{ingestion_service,retrieval_service}.py`, `core/main/orchestration/simple/ingestion_workflow.py`, `core/agent/rag.py`, `tests/integration/{test_retrieval,test_agent,test_ingestion}.py`, `pyproject.toml`, `docker/compose.yaml` | Deepest RAG-orchestrator analog; provider-injection pattern + integration test discipline |
| `.claude/knowledge-base/references/supavec/` | `packages/api/src/controllers/{upload-file,embeddings,search,chat}.ts`, `eval/evaluate_rag_with_ragas.py`, `packages/api/package.json` | TypeScript controller-shape RAG; Vercel AI SDK precedent (REJECTED per #6 but worth knowing the rejection cost); RAGAS evaluation pattern |
| **Web (prior_art)** | `platform.openai.com` (chat completions API), `docs.anthropic.com` (Claude messages API — future R1.5.x), `github.com/openai/openai-node` (SDK semantics) | LLM provider contract canonical sources |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/main/orchestration/hatchet/` | Hatchet-based workflow engine — heavy, not relevant for lib-pure scope |
| `.claude/knowledge-base/references/r2r/py/core/main/api/` | FastAPI routing — LoopScaleRag is a lib, no HTTP layer |
| `.claude/knowledge-base/references/r2r/py/sdk/` | Client SDK — R1.5 is lib-internal, not consumer SDK |
| `.claude/knowledge-base/references/supavec/apps/web/`, `apps/web/src/components/` | UI/Next.js frontend — out of scope for lib |
| `.claude/knowledge-base/references/supavec/supabase/` | Supabase infra — LoopScaleRag uses pg+pgvector directly |
| `.claude/knowledge-base/references/r2r/docker/compose.full.swarm.yaml` | Swarm orchestration — out of dev story scope |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |

## ADRs

Decisions about HOW to investigate this discovery.

### D1 — Time budget + stop conditions

**Decision:** r2r 2h (deepest dive — closest analog to our orchestrator shape); supavec 1h (lightweight controller pattern — quick reference); web 2h (4 prior_art questions × 30min each — LLM provider contracts + citation extraction prior art).

**Rationale:** r2r is the only reference with explicit provider-injection orchestrator + integration test discipline against real Postgres. supavec is a smaller controller-style implementation but uses Vercel AI SDK (rejected per #6) — worth quickly understanding what we rejected. Web is heavier than usual because R1.5 introduces LlmProvider interface — need authoritative chat completions API shape + citations extraction prior art.

**Cumulative LoC volume (post EC-1/EC-2 v1.1 expansion):** r2r 2h covers Q1 (957 LoC `ingestion_service.py` + 515 LoC `ingestion_workflow.py` = 1472 LoC) + Q2 (220 LoC `retrieval_service.py:60-280` + 326 LoC `rag.py` = 546 LoC) + Q4 (1084 LoC tests). Total ≈ 3102 LoC across r2r in 2h ≈ 26 LoC/min. Tight. **Mitigation:** EC-4 halt-loop checkpoint enforces Q4 focused-Read if Q1+Q2 spillover >90min. EC-3 checkpoint enforces Q3 (supavec 1h, 897 LoC) Grep-fallback if >50min spent without analysis.

**Alternatives considered:** equal split (5h/3 ≈ 1.67h each — penalizes r2r where most signal lives); r2r-only (skips supavec lightweight contrast); no web (we'd be implementing LlmProvider without canonical reference for messages/tools/structured outputs shape).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (e.g., pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next. Do NOT pad with unrelated hotspots from a different question's scope.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue with the next project (or, if last, emit the promise with the honest blocked-questions report).

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Inquebrável Rule 3). For web questions: NEVER cite a URL without writing the snapshot at `.claude/knowledge-base/discoveries/snapshots/r1-5-pipeline-orchestrator/{sha256}.md`.

**Consequences:** the halt-loop will stop iterating on a project when its budget is exhausted, even if some questions remain blocked. The blueprint will surface blocked questions explicitly in `## Blocked questions (if any)` — they become next-discovery seed.

### D2 — Investigation depth: heavy Read for orchestrator entry points; Grep elsewhere

**Decision:** For the orchestrator entry points (`r2r/.../ingestion_service.py`, `r2r/.../retrieval_service.py`, `supavec/.../chat.ts`), do FULL Read of the relevant class/function. For peripheral context (configs, deps lists, dev infra), use Grep + targeted Read of specific symbols.

**Rationale:** R1.5's central question is "what shape does our orchestrator take". The shape comes from reading orchestrator class structure end-to-end, not Grep snippets. But peripheral context (versions, scripts) is text-shape — Grep is sufficient.

**Alternatives considered:** Read everything (overshoots 5h budget — ingestion_service.py alone is 957 LoC, retrieval_service.py is 2090 LoC); Grep-only (loses the load-bearing orchestrator-shape signal — we'd see method names but miss composition pattern).

**Consequences:** Q1, Q2, Q3 do FULL Read of relevant orchestrator entry. Q5, Q6 do Grep. Q4, Q7, Q8 use WebFetch + snapshot-first discipline.

### D3 — Vercel AI SDK rejected by CLAUDE.md #6 — supavec investigation is comparative honesty

**Decision:** Even though `ai` package was REJECTED per #6 resolution, investigate supavec's Vercel AI SDK usage as comparative honesty. Document the cost-of-rejection (what abstraction we give up by implementing LlmProvider ourselves).

**Rationale:** Inquebrável Rule 3 (honestidade extrema) — pretending we didn't consider Vercel AI SDK undermines the #6 rationale. By examining how supavec uses it, the blueprint can confirm or refute the reasoning: "we lost X feature by NOT adopting `ai`; we gain Y by owning LlmProvider".

**Consequences:** Q3's deliverable includes a "What we'd gain from Vercel AI SDK and what motivates rejection" sub-section. Does not reverse #6 decision; documents it.

### D4 — Citation extraction is an explicit techniques question (Q8) not a side-effect

**Decision:** R1.5's `answer()` returns `{ answer: string, citations: Citation[] }`. Citation extraction is non-trivial — the LLM emits free text; we have to map back to chunk_ids. r2r has `extract_citations` utility (referenced in retrieval_service.py imports). Explicit Q8 investigates patterns: regex-based vs LLM-structured-output vs hybrid.

**Rationale:** The Goal SMART gate (c) requires `citations[0].chunk_id == top-1.id` — this presumes we know HOW to map LLM-emitted citations to chunk_ids. Skipping investigation = inventing the algorithm in /to-plan, which violates "answer comes from execute, not plan".

**Consequences:** Q8 spans prior_art (RAGAS faithfulness benchmark) + r2r implementation (`core/utils/__init__.py` extract_citations function). Two sub-investigations under one question.

### D5 — Vercel AI SDK as inspiration, NOT adopted (per #6) — EC-6 reinforced v1.1

**Decision:** Per CLAUDE.md #6 resolution (commit `f22d89e`, 2026-06-04), R1.5 implements `LlmProvider` interface NOT Vercel AI SDK. But Q3 investigation of supavec's AI SDK usage informs OUR interface shape (what signatures, what return types, what streaming hooks).

**Rationale:** Rule 9 ("Não reinvente") doesn't mean "always adopt"; it means "evaluate honestly". #6 resolution explicitly rejected AI SDK with rationale (consistency arquitetural + citations RAG-specific shape); Q3 validates that rationale by examining the actual API surface.

**EC-6 absorbed v1.1 — anti-relitigation lock:** During `/discover-execute`, the halt-loop investigating Q3 may produce findings that make Vercel AI SDK look attractive (e.g., multi-provider out-of-box, streaming primitives). **This investigation is COMPARATIVE not REVERSIBLE.** Blueprint's Q3 section MUST cite "Per CLAUDE.md #6 resolved 2026-06-04, AI SDK was rejected by project owner; Q3 here documents honest comparison NOT re-litigation. Recommendations for #6 reversal require strategic review with the owner, NOT a blueprint addendum." Halt-loop checkpoint enforces this (see § Halt-loop Checkpoints).

**Consequences:** Blueprint's Recommendations for Q3 include "LlmProvider.generate signature derived from chat completions canonical (Q7), with stream support deferred per Rule 11 YAGNI until R3.3". No Q3 finding may recommend `ai` package adoption as primary path; can only document what was rejected.

## Research Questions

### Coverage corner declaration (Step 3 mandatory)

Coverage corners populated (4-corner mandatory + prior_art added per cycle-discover.md v1.1):

| Corner | Questions mapped | Rationale |
|---|---|---|
| **Integration tests** | Q4, Q5 | How does r2r test end-to-end ingest+retrieval against real Postgres? How does supavec evaluate RAG quality via RAGAS? |
| **Dependencies** | Q6 | What LLM-related deps do r2r + supavec carry? Versions? `ai` package weight vs `openai` direct? |
| **Tools** | (DEFERRED via marker — see Coverage Matrix below) | LoopScaleRag is lib-pure; no dev infra introduced by R1.5. Q3 covers compose-paths as comparative side-data within techniques. |
| **Techniques** | Q1, Q2, Q3 | r2r orchestrator shape (Q1+Q2); supavec controller pattern (Q3) |
| **Prior_art (cycle-discover v1.1)** | Q7, Q8 | Canonical OpenAI chat completions contract (Q7); citation extraction algorithm + academic prior art (Q8) |

### Numbered question list

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r orchestrate ingestion (loader→chunker→embedder→vectorstore.write) end-to-end? What's the entry-point shape? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/services/ingestion_service.py`, `.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py` | **EC-1 absorbed v1.1:** Read `ingestion_service.py` end-to-end (957 LoC) com foco nos 6 entry methods load-bearing: `ingest_file_ingress` (54), `parse_file` (216), `augment_document_info` (293), `embed_document` (338), `store_embeddings` (425), `finalize_ingestion` (526) — skim outros métodos (e.g. update/list); Read `ingestion_workflow.py` end-to-end (515 LoC) | Para cada entry method: signature + return type + error model + observability hooks + downstream call sites; mapear pipeline DAG (ingest → parse → augment → embed → store → finalize) | Class diagram + signature table + return-type schema + error model + ordered DAG of the 6 entries with citations |
| Q2 | How does r2r `AgentFactory.create_agent` inject `llm_provider` + `database_provider` into RAG agents? What does the `LlmProvider`-equivalent interface look like? + Where does `llm_provider` get BOUND upstream (per-construct vs per-call)? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py:60-280` (AgentFactory + RetrievalService.__init__), `.claude/knowledge-base/references/r2r/py/core/agent/rag.py` | **EC-2 absorbed v1.1:** Read retrieval_service.py linhas 60-280 (AgentFactory.create_agent definition 67 + RetrievalService class 248 + `__init__` 249 + first 30 LoC of public methods to capture llm_provider propagation); Read rag.py fully (326 LoC) | Trace `llm_provider` parameter from factory entry into agent body — capture `.generate()` / `.acompletion()` invocation signatures + error handling. **EC-2 binding-point analysis:** identificar se `llm_provider` é attribute do RetrievalService (construtor-bound), parâmetro passado a cada método público (per-call), OR ambos. Inform R1.5 decision: Pipeline class with bound LlmProvider vs `answer(params, llmProvider)` per-call. | **EC-5 absorbed v1.1:** Deliverable must SEPARATE: (a) **Verbatim r2r observations** — Python signatures literais com `path:line` citations; (b) **Inferred TS proposal** — TypeScript-shape interface proposal mirroring r2r's `LlmProvider` API (this is INSPIRATION not direct-port; Python ABC + async semantics ≠ TS interface 1-to-1). Plus binding-point recommendation per EC-2. |
| Q3 | How does supavec compose pipeline via controllers? Specifically how does `chat.ts` use Vercel AI SDK (`generateText` / `streamText`) and what does this reveal about LlmProvider interface shape? | techniques | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/chat.ts` (full Read 169 LoC), `.claude/knowledge-base/references/supavec/packages/api/src/controllers/search.ts` (full Read 259 LoC), `.claude/knowledge-base/references/supavec/packages/api/src/controllers/embeddings.ts` (full Read 210 LoC), `.claude/knowledge-base/references/supavec/packages/api/src/controllers/upload-file.ts` (full Read 259 LoC) | Read all 4 controllers end-to-end. Map controller flow: upload-file → embeddings → search → chat | Side-by-side comparison: r2r service-class pattern (Q1) vs supavec controller-function pattern (Q3); + Vercel AI SDK API surface used → what we lose by rejecting (per D5) |
| Q4 | How does r2r structure integration tests for end-to-end RAG (seed corpus → query → assert answer + citations)? What's the test pattern we can borrow? | tests | `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` (892 LoC), `.claude/knowledge-base/references/r2r/py/tests/integration/test_agent.py` (192 LoC) | Read both fully; identify Arrange-Act-Assert structure + fixtures + how LLM responses are mocked or live-called | Map r2r test pattern to vitest+integration shape we already use (e.g., `setupCleanDb`, `getPool`, `makeChunkRow` factories from R0.3 helpers) | Test pattern with TS adaptation suggestion + fixture shape + LLM stub/live discriminator pattern |
| Q5 | How does supavec evaluate RAG quality? RAGAS metrics? End-to-end assertion shape? | tests | `.claude/knowledge-base/references/supavec/eval/evaluate_rag_with_ragas.py` (full Read) | Read fully; identify which RAGAS metrics chosen + how dataset structured + whether evaluation is in-CI or offline | Map RAGAS metrics to our `e2e_assertions_passing >= 3` Goal SMART gate — what subset would be relevant for R1.5 baseline. **EC-7 documented v1.1:** RAGAS evaluator é Python em repo TypeScript — sinal ambíguo (tooling conveniência vs preference). Blueprint Q5 section DEVE explicitar essa ambiguidade verbatim (não fazer claim "supavec prefers Python eval"). | RAGAS metrics list + their reservation status (R1.5 uses simple top-1 match; full RAGAS DEFERRED to R2.3 evaluation harness) + ambiguity note per EC-7 |
| Q6 | What LLM-related dependencies do r2r + supavec carry? `openai` direct vs `ai` (Vercel) vs `langchain`? Versions? | deps | `.claude/knowledge-base/references/r2r/py/pyproject.toml`, `.claude/knowledge-base/references/supavec/packages/api/package.json`, `.claude/knowledge-base/references/supavec/package.json` | Grep for `openai`, `anthropic`, `ai`, `langchain` in each manifest | Capture version + listing location (production vs dev vs optional) | Dependency comparison table (project × lib × version × usage location); inform our optionalDependencies strategy |
| Q7 | What's the canonical OpenAI Chat Completions API shape for `messages` + `tools` + `response_format`? What error envelope shapes (rate limit, content filter, auth)? | prior_art | platform.openai.com (chat completions), github.com/openai/openai-node (SDK type definitions) | WebSearch "OpenAI chat completions API reference messages tools" → WebFetch top result; WebFetch `github.com/openai/openai-node/blob/master/src/resources/chat/completions.ts` for canonical TS types | Snapshot both into `.claude/knowledge-base/discoveries/snapshots/r1-5-pipeline-orchestrator/{sha256}.md`; extract `ChatCompletionMessage`, `ChatCompletionTool`, error class hierarchy | Canonical interface proposals for our `LlmProvider.generate(messages: Message[], opts: GenerateOptions): Promise<Answer>` + error wrapping strategy |
| Q8 | How is citation extraction done in r2r (`extract_citations` utility) vs RAGAS faithfulness benchmark? What pattern fits our `citations[].chunk_id` Goal SMART gate? | prior_art | `.claude/knowledge-base/references/r2r/py/core/utils/__init__.py` (Grep for `extract_citations`), arxiv.org RAGAS paper | Grep `extract_citations` in r2r utils → Read function body fully; WebSearch "RAGAS faithfulness citation extraction" → WebFetch arxiv paper; snapshot | Extract algorithmic pattern (regex-based marker injection? structured output via OpenAI `response_format=json_schema`? LLM-as-judge?) | Algorithm description + recommendation: marker-based (cheap, deterministic) vs structured-output (expensive, robust); R1.5 baseline pick + R3.1 upgrade path |

**Total: 8 questions; per-corner distribution: integration tests 2, dependencies 1, tools 1, techniques 4, prior_art 2 (Q7+Q8 also count under techniques — see below).**

Note: Q3 + Q8 are dual-coded (techniques + tools/prior_art respectively). Per cycle-discover.md "Each question maps to exactly one corner" — primary mapping is what counts. Q3's primary corner is techniques (orchestrator-shape comparison); tools content (compose) is covered by inline grep within Q3. Q8's primary corner is prior_art (RAGAS academic source); techniques content (algorithm) is the deliverable shape.

## Coverage Matrix

Every Coverage Corner has at least one Research Question mapped to it.

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4, Q5 | Covered |
| Dependencies | Q6 | Covered |
| Tools | (none — see DEFER-CORNER marker below) | DEFERRED |
| Techniques | Q1, Q2, Q3 | Covered |
| Prior_art (v1.1) | Q7, Q8 | Covered |

<!-- DEFER-CORNER: tools | LoopScaleRag is a lib-pure project — no docker-compose nor dev infra introduced by R1.5 (uses existing docker-compose.yaml from R0.x). Q3 includes inline Grep for compose paths in supavec / r2r as comparative side-data within the techniques investigation, but no dedicated Q is justified per the budget cap (5-10 Qs total). Tools corner explicitly deferred until a dedicated tools-shaped slice arises (e.g., R4.x platform / R4.5 cloud runtime). -->

**Coverage: 4/5 corners covered with explicit DEFER-CORNER for tools (per cycle-discover.md v1.1 D5).** Question budget (techniques 3, tests 2, deps 1, prior_art 2 = 8 total) within 5-10 cap.

## Halt-loop Checkpoints

For `/discover-execute`: intermediate state MUST hold before the loop can mark a question DONE.

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | All `.claude/knowledge-base/references/{project}/{path}` declared in Fase A exist | Mark Qx BLOCKED with reason "path not found", continue to next |
| Before answering Q7/Q8 (web) | URL declared is in `.claude/rules/discover-web-allowlist.txt` AND snapshot already written | Skip citation; halt-loop logs allowlist gap |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| Q3 supavec controllers cross-check | `Read` returns content from all 4 controllers BEFORE writing supavec section | If any read fails, Q3 BLOCKED with reason "supavec controller file missing"; do NOT synthesize content |
| Q7 OpenAI docs snapshot | WebFetch succeeds AND snapshot hash matches OR explicitly BLOCKED if WebFetch fails > 2 retries | Q7 BLOCKED with reason "url-unfetchable" + log retry count |
| Q8 RAGAS arxiv ID known | arXiv:2309.15217 (RAGAS) OR equivalent canonical ID identified before WebFetch | If no canonical ID → Q8 BLOCKED reason "no canonical source" |
| After answering Qx | Blueprint section under Qx has at least one citation (a real reference path with `:line` suffix OR snapshot hash) | Re-iterate Qx (1 retry max) |
| Per-project time budget | Project budget not exhausted (r2r 2h / supavec 1h / web 2h) | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance to next |
| Before promising complete | All 5 coverage corners have populated sections | Refuse promise, continue iterating |
| **EC-3 (Q3 supavec budget fallback)** | Time spent on Read of 4 controllers (897 LoC total) ≤ 50min before any analysis written | If > 50min without analysis/citation produced, abandon full Read and switch to Grep + targeted Read of specific function invocations (`generateText`, `streamText`, `embedQuery`, retrieve call sites). Capture flow points only — not exhaustive coverage. |
| **EC-4 (r2r cumulative budget pre-Q4 checkpoint)** | Post EC-1 expansion, before iterating Q4: Q1 + Q2 cumulative consumed ≤ 90min of r2r 2h budget | If Q1+Q2 > 90min, Q4 MUST declare focused-Read of ONLY 2 most representative test functions in `test_retrieval.py` + `test_agent.py` (not full 1084 LoC). Capture AAA pattern + fixtures + LLM mock discriminator and stop. |
| **EC-5 (Q2 deliverable separation discipline)** | Q2 blueprint section has TWO distinct sub-sections labeled "(a) Verbatim r2r observations" and "(b) Inferred TS proposal" before promising Q2 done | Refuse Q2 done if proposal is mixed with observations (interpretive bias risk). Re-iterate Q2 with explicit (a)/(b) separation (1 retry max). |
| **EC-6 (Q3 anti-relitigation)** | Q3 blueprint section opens with the verbatim sentence: "Per CLAUDE.md #6 resolved 2026-06-04, AI SDK was rejected by project owner; Q3 here documents honest comparison NOT re-litigation." | If Q3 section recommends `ai` package adoption as primary path, Q3 BLOCKED with reason "EC-6 anti-relitigation violation"; halt-loop pauses for human review. |

## Acceptance Criteria

Observable conditions for "this discovery is done":

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All 5 coverage corners have populated sections in the blueprint (techniques, tests, deps, tools, prior_art)
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path OR a snapshot at `.claude/knowledge-base/discoveries/snapshots/r1-5-pipeline-orchestrator/{sha256}.md`
- [ ] At least 2 ADRs in the blueprint synthesize decisions taken about R1.5 implementation (e.g., orchestrator shape, LlmProvider location, e2e test pattern)
- [ ] Q7 + Q8 (prior_art) deliver Rule 9 verdicts: `ADOPT` / `REJECT (with rationale)` / `DEFER (with revisit date)` for each candidate lib mentioned
- [ ] Cross-cutting comparison table populated for r2r + supavec
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r1-5-pipeline-orchestrator-blueprint.md`

## Global Definition of Done

- [ ] All discover phases completed (plan → edge-cases → execute → confidence → optional improve)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations (path-exists check + snapshot-exists check both pass)
- [ ] Coverage Matrix 100% covered (5/5 corners)
- [ ] ADRs reference at least one principle from project rules: SOLID (DIP for LlmProvider), Rule 9 (Não reinvente — Vercel AI SDK eval), Rule 11 (YAGNI — Anthropic DEFERRED), Rule 13.5 (DIP — interface boundaries)
- [ ] Web allowlist entries added with inline rationale if Q7/Q8 cited new domains (likely platform.openai.com, github.com — already allowlisted)
- [ ] Snapshots committed to `.claude/knowledge-base/discoveries/snapshots/r1-5-pipeline-orchestrator/` (commit-tracked audit trail)
