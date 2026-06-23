---
slug: crag-corrective
milestone_id: M1
created_at: 2026-06-23
goal: Add an opt-in corrective flag that grades retrieval relevance and rewrites+re-retrieves once when the retrieved chunks are not relevant to the question.
---

# Plan: CRAG corrective — relevance-gate + query-rewrite (`corrective`) — M1

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 keep original chunks when the re-retrieve returns empty; EC-2 gate the whole corrective block on both grader+rewriter to avoid a wasted grade call; EC-3 added as a RED test; EC-4 documented) — Add an opt-in `corrective` flag to the answer pipeline (CRAG). Before generation, an injectable relevance grader judges whether the retrieved chunks are relevant to the question; when they are not, an injectable `QueryRewriter` rewrites the question and the pipeline re-retrieves **once**, then generates from the (improved) chunks. Reuses the `Grader` port shipped in M0 (extended with `gradeRelevance`) and the existing retriever/reranker — **zero new runtime dependencies**. Wired through `POST /v1/answers` + `/v1/answers/stream` + the SDK + OpenAPI, mirroring the `rerank`/`self_check` flags. Composes with `self_check` (corrective fixes retrieval pre-generation; self_check grades the answer post-generation). Implements M1 of `ROADMAP.md`, grounded in the discovery blueprint `crag-self-rag` (SHIPPABLE_WITH_CAVEATS 89).

## Goal

> Enable `/v1/answers` callers to opt into corrective retrieval so that an answer built on irrelevant chunks triggers one query-rewrite + re-retrieve before generation, measured by `pnpm -r test` green with stub unit tests asserting: relevant chunks → no rewrite; irrelevant chunks → exactly one rewrite + re-retrieve; corrective failure → fall back to the original chunks (fail-soft).

## Context

CRAG (Corrective RAG) closes the gap M0 left open: M0's self-check grades the ANSWER (post-generation) but a bad retrieval still feeds generation. The blueprint (its relevance-gate, query-rewrite and stages-not-graph ADRs; blueprint § T1 CRAG flow) prescribes: retrieve → grade relevance → if not relevant, rewrite the query + re-retrieve (internal; the web fallback is the deferred M3). The relevance grader reuses M0's `Grader` port (`packages/core/src/domain/graders/types.ts`); the rewrite is a new small `QueryRewriter` port. Both are LLM-backed via the already-injected `LlmProvider` (Unbreakable Rule 9 — borrow the technique, not LangGraph). Bounded to one rewrite+re-retrieve (no loop) and fail-soft (a corrective failure never fails the answer).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/graders/types.ts` | ~45 | `28eefc2` | `Grader` port (groundedness) + `GraderError` | add `gradeRelevance(question, chunks)` to `Grader`; keep `gradeGroundedness` |
| `packages/core/src/domain/graders/llm-grader.ts` | ~70 | `28eefc2` | LLM groundedness grader | add `gradeRelevance` impl (verbatim relevance prompt, yes/no parse); reuse the anchored parser |
| `packages/core/src/domain/graders/stub-grader.ts` | ~40 | `28eefc2` | deterministic stub | add `gradeRelevance` (configurable `relevant`/`relevanceSequence`) |
| `packages/core/src/domain/graders/llm-grader.test.ts` | ~90 | `28eefc2` | grader RED tests | add `gradeRelevance` cases (yes/no/empty/anchored) |
| `packages/core/src/domain/query-rewriter/types.ts` (NEW) | 0 | — | (NEW) `QueryRewriter` port + reuse `GraderError`? no — `QueryRewriterError` | DIP boundary |
| `packages/core/src/domain/query-rewriter/llm-query-rewriter.ts` (NEW) | 0 | — | (NEW) `createLlmQueryRewriter(llmProvider)` — transform_query prompt | reuses existing `LlmProvider`; no new dep |
| `packages/core/src/domain/query-rewriter/stub-query-rewriter.ts` (NEW) | 0 | — | (NEW) `createStubQueryRewriter({rewritten})` | deterministic; no I/O |
| `packages/core/src/domain/query-rewriter/index.ts` (NEW) | 0 | — | (NEW) barrel | exports port + factories |
| `packages/core/src/domain/query-rewriter/llm-query-rewriter.test.ts` (NEW) | 0 | — | (NEW) RED tests | — |
| `packages/core/src/domain/pipeline/types.ts` | ~134 | `28eefc2` | `PipelineDeps`, `AnswerOptions` | add `corrective?: boolean` to `AnswerOptions`; add `rewriter?: QueryRewriter` to `PipelineDeps` |
| `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts` (NEW) | 0 | — | (NEW) corrective retrieval: queryImpl → gradeRelevance → rewrite+re-retrieve once | bounded once; fail-soft to original chunks |
| `packages/core/src/domain/pipeline/_internal/corrective-retrieve.test.ts` (NEW) | 0 | — | (NEW) RED tests | — |
| `packages/core/src/domain/pipeline/answer.ts` | ~130 | `28eefc2` | `answerImpl` | call `correctiveRetrieve(deps, q, opts)` instead of `queryImpl` (no-op when corrective off) |
| `packages/core/src/domain/pipeline/answer-stream.ts` | ~80 | `28eefc2` | `answerStreamImpl` | same swap to `correctiveRetrieve` |
| `packages/core/src/domain/pipeline/answer.test.ts` | `(current)` | `28eefc2` | answer unit tests | add corrective integration cases (rewrite fires / not) |
| `packages/core/src/index.ts` | `(current)` | `(current)` | core barrel | (subpath export only) |
| `packages/core/package.json` | `(current)` | `6f1590a` | exports map | add `./query-rewriter` export |
| `packages/api/src/server/providers/query-rewriter-selection.ts` (NEW) | 0 | — | (NEW) `selectQueryRewriter({explicit?, llmProvider})` | mirrors `grader-selection.ts` |
| `packages/api/src/server/providers/query-rewriter-selection.test.ts` (NEW) | 0 | — | (NEW) selection unit tests | explicit wins; default builds llm rewriter |
| `packages/api/src/server/handlers/answers.ts` | `(current)` | `28eefc2` | `/v1/answers` + `AnswerRequestSchema` | add `corrective` to schema (default false) + OpenAPI; pass into `pipeline.answer` |
| `packages/api/src/server/handlers/answers-stream.ts` | `(current)` | `28eefc2` | `/v1/answers/stream` | add `corrective` to schema + `AnswerStreamRequest`; pass into `pumpAnswerStream`→`answerStream` |
| `packages/api/src/server/app.ts` | `(current)` | `28eefc2` | `CreateAppOptions` + `buildPipelineDeps` | add `rewriter?` option; `selectQueryRewriter(...)` reusing the hoisted `llmProvider`; pass to `createAnswerPipeline` |
| `packages/sdk/src/types.ts` | `(current)` | `6f1590a` | SDK `AnswerParams` | add `corrective?: boolean` |
| `packages/api/tests/contract/answers-corrective.contract.test.ts` (NEW) | 0 | — | (NEW) corrective threads to pipeline | — |
| `packages/sdk/src/resources/answers.test.ts` | `(current)` | `6f1590a` | SDK answers tests | add: create sends corrective |
| `CHANGELOG.md` | `(current)` | `6f1590a` | public contract | `[Unreleased] § Added` entry |
| `ROADMAP.md` | `(current)` | `4f1bbae` | milestone tracker | post-merge: `cycle-release` flips `## M1 — [ ]` → `[x]` (plan carries `milestone_id: M1`) |

### Current callers / dependents

- **Symbol:** `queryImpl` (`packages/core/src/domain/pipeline/query.ts:17`) — called by `answerImpl` + `answerStreamImpl` (+ `pipeline.query`). `correctiveRetrieve` wraps it (calls it 1–2×); `queryImpl` itself is unchanged.
- **Symbol:** `Grader` (`packages/core/src/domain/graders/types.ts`, M0) — gains `gradeRelevance`; existing `gradeGroundedness` callers (M0 self-check) unaffected.
- **Symbol:** `answerImpl`/`answerStreamImpl` (`pipeline/answer.ts`, `answer-stream.ts`) — swap `queryImpl(...)` → `correctiveRetrieve(...)`; default-off path identical.
- **Symbol:** `PipelineDeps` (`pipeline/types.ts`) — gains optional `rewriter?`; absent → corrective is a no-op (relevance gate still runs if grader present, but with no rewriter it cannot rewrite → keeps original chunks).
- **Symbol:** `createAnswerPipeline` (`pipeline/index.ts`) — forwards full deps (incl. `rewriter`) to the impls (same factory-threading verified in M0).
- **Symbol:** `buildPipelineDeps` (`app.ts`) — the hoisted `llmProvider` (M0) now also backs `selectQueryRewriter`.
- **External (other repos):** SDK `AnswerParams` (public) gains an optional field — additive, backward-compatible.

### Domain glossary

- **relevance gate** — a binary judgment: are the retrieved chunks relevant enough to answer the question? (CRAG's "evaluate retrieval" / Self-RAG ISREL, applied set-level to bound cost.)
- **query rewrite** — the CRAG `transform_query` step: reformulate the question to retrieve better chunks.
- **corrective retrieve** — retrieve → grade relevance → (if not relevant) rewrite + re-retrieve once → return the best chunks.
- **bounded once** — at most one rewrite + one re-retrieve; never a loop (Unbreakable Rule 8).
- **fail-soft** — a grader/rewriter failure falls back to the original retrieved chunks; corrective never fails the answer.

### Architecture boundaries affected

- Extends the M0 `Grader` domain port (additive method) and adds a sibling `QueryRewriter` domain port — both DIP, injected at the composition root (`app.ts`), stubbable. No graph framework (blueprint stages-not-graph ADR; Unbreakable Rule 9).
- `correctiveRetrieve` lives in `pipeline/_internal/` (pipeline orchestration), depends on the retriever + grader + rewriter ports only. No infra/HTTP leak.

## Prior Art & Related Work

- **Internal blueprint** `.claude/knowledge-base/discoveries/blueprints/crag-self-rag-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89) — implements blueprint § T1 (CRAG decision flow), § T3-a (relevance prompt), the relevance-gate + query-rewrite ADR, the stages-not-graph ADR, and the defer-web-fallback ADR (M3). Referenced as "blueprint § X" per-task.
- **Reference projects** (read-only): `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (grade_documents + transform_query nodes), `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` (relevance eval + transform_query).
- **Internal precedent:** M0 `self-rag-self-check` (`.claude/knowledge-base/plans/self-rag-self-check-plan.md`) — the `Grader` port + `selectGrader` + flag-threading pattern this milestone mirrors.

## Objective

- [ ] Sub-goal 1 — `Grader.gradeRelevance` (LLM binary, verbatim relevance prompt) + stub
- [ ] Sub-goal 2 — `QueryRewriter` port + LLM rewriter + stub, exported from `@usetheo/rag/query-rewriter`
- [ ] Sub-goal 3 — `correctiveRetrieve` helper: relevance gate → bounded one rewrite + re-retrieve → fail-soft to original chunks
- [ ] Sub-goal 4 — `corrective` flag on `AnswerOptions` + `answerImpl`/`answerStreamImpl` use `correctiveRetrieve`
- [ ] Sub-goal 5 — `corrective` wired on `POST /v1/answers` + `/v1/answers/stream` + OpenAPI + the SDK
- [ ] Sub-goal 6 — deterministic stub tests prove the gate/rewrite/bounded/fail-soft behavior; zero new runtime deps

## ADRs

### D1 — Set-level relevance gate (one grader call), not per-chunk

**Decision:** `gradeRelevance(question, chunks)` judges the retrieved set ONCE ("are these chunks relevant enough to answer?") rather than grading each chunk with its own LLM call.

**Rationale:** per-chunk LLM grading is N calls per request (cost/latency blow-up). A single set-level call captures CRAG's "is the retrieval good?" decision at 1 LLM call, reusing M0's `Grader` port. The reranker already provides per-chunk ordering; per-chunk LLM relevance is a future stricter mode (blueprint relevance-gate ADR notes the reranker as the cheap signal).

**Alternatives considered:** per-chunk LLM grade + filter (rejected — N calls, cost); reranker-score threshold only (rejected for M1 — absolute score thresholds are fragile across embedding models; the LLM set-grade is more robust and reuses the Grader keystone). The reranker-threshold mode remains a future option.

**Consequences:** 1 extra LLM call when `corrective=true`; the gate is coarse (set-level) but cheap and reuses M0.

### D2 — Bounded one rewrite + re-retrieve; internal only (web fallback deferred to M3)

**Decision:** on a "not relevant" verdict, rewrite the query once and re-retrieve once, then proceed with whatever that returns. No loop. No web fallback (that is M3, which needs Tavily — a new dep).

**Rationale:** blueprint defer-web-fallback ADR + Unbreakable Rule 8 (bounded retries). One internal re-retrieve covers the "ambiguous query" case with zero new deps.

**Alternatives considered:** loop until relevant (rejected — cost/latency runaway); web fallback now (rejected — new dep + cost before demand is proven, deferred to M3).

**Consequences:** corrective adds at most 1 grade + 1 rewrite + 1 re-retrieve LLM/IO; the "corpus genuinely lacks the answer" case is improved but not solved until M3.

### D3 — Corrective is fail-soft and opt-in; composes with `self_check`

**Decision:** `corrective` defaults false. When true and the grader/rewriter throws (non-abort), `correctiveRetrieve` returns the ORIGINAL retrieved chunks — corrective never fails the answer. `corrective` and `self_check` are independent flags that compose.

**Rationale:** corrective is a best-effort retrieval improvement; an outage must not break answering (Unbreakable Rule 8). Opt-in respects cost + existing behavior. Abort propagates (rejects) like M0.

**Alternatives considered:** fail the answer on corrective error (rejected — turns an enhancement into an outage surface); default-on (rejected — silently adds LLM cost for every caller).

**Consequences:** adopting `corrective` costs extra LLM calls (documented); a corrective failure degrades to "answer from the original chunks".

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `corrective=true` adds ≥1 grade LLM call + (on miss) a rewrite call + a re-retrieve | Medium | Opt-in (default off); bounded once; documented; M2 eval quantifies cost/benefit | maintainer |
| Set-level relevance is coarse — may pass a partially-relevant set or rewrite an already-good one | Medium | Verbatim CRAG relevance prompt; M2 eval tunes; per-chunk strict mode is a future option (D1) | maintainer |
| Rewrite may drift from user intent (reformulated query retrieves off-topic) | Medium | Bounded to one re-retrieve; fail-soft keeps original chunks if re-retrieve returns nothing better; the rewrite prompt instructs intent-preservation | maintainer |
| A no-LLM (stub) deployment can't really grade/rewrite → corrective no-ops via fail-soft | Low | Documented (mirrors M0); M2 eval runs against a real provider | maintainer |

## Unresolved Questions

- Q1 — Should a re-retrieve that returns FEWER/worse chunks be discarded in favor of the originals? **Resolved at plan time:** M1 keeps the re-retrieved set (CRAG trusts the rewrite); a "keep best of both" heuristic is deferred to M2 once eval data exists (YAGNI).
- Q2 — Should `corrective` imply `rerank` (rerank the re-retrieved set)? **Resolved:** no — flags stay orthogonal; the caller composes `corrective` + `rerank` explicitly.

## Dependencies

This plan adds **zero new runtime dependencies**. The relevance grader + query rewriter reuse the existing `LlmProvider`; re-retrieve reuses the existing retriever. New external deps (e.g. a web-search tool) are explicitly M3 scope.

| Package | Version | Scope | Rule 9 justification |
|---|---|---|---|
| (none new) | — | — | Relevance gate + rewrite implemented against the existing `LlmProvider` port; retrieval reuses the existing retriever. Web fallback (Tavily) is deferred to M3 with its own `/deps-audit`. |

## Dependency Graph

```
Phase 1 (Grader.gradeRelevance + QueryRewriter port) ──▶ Phase 2 (correctiveRetrieve + pipeline wiring)
                                                                  │
                                                                  ▼
                                                          Phase 3 (API + SDK wiring: corrective flag, selectQueryRewriter)
                                                                  │
                                                                  ▼
                                                          Phase 4 (Integration validation)
```

Phase 1 blocks Phase 2 (correctiveRetrieve uses both ports). Phase 3 needs Phase 2. Phase 4 last.

---

## Phase 1: Relevance grader + QueryRewriter port

**Objective:** add the set-level relevance verdict to the M0 `Grader` and a new `QueryRewriter` port (LLM + stub).

### T1.1 — `Grader.gradeRelevance` (set-level) + stub

#### Objective
Extend the `Grader` port with `gradeRelevance(question, chunks): Promise<boolean>`; implement it in `createLlmGrader` (verbatim relevance prompt, anchored yes/no parse — reuse the M0 parser) and `createStubGrader` (configurable `relevant` / `relevanceSequence`).

#### Why this step (action + reasoning)
1. **What this step does** — adds the relevance verdict the corrective gate keys on, reusing the M0 grader.
2. **Why it is necessary now** — `correctiveRetrieve` (Phase 2) calls `gradeRelevance`; reusing the existing `Grader` keystone (blueprint relevance-gate ADR) avoids a second grader port.

#### Evidence
M0 `Grader` at `packages/core/src/domain/graders/types.ts`; blueprint § T3-a (relevance prompt) + `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (grade_documents). The anchored parser at `packages/core/src/domain/graders/llm-grader.ts` (M0, commit `28eefc2`).

#### Files to edit
```
packages/core/src/domain/graders/types.ts — add gradeRelevance to Grader
packages/core/src/domain/graders/llm-grader.ts — implement gradeRelevance (RELEVANCE_SYSTEM_PROMPT)
packages/core/src/domain/graders/stub-grader.ts — add gradeRelevance (configurable)
packages/core/src/domain/graders/llm-grader.test.ts — RED tests for gradeRelevance
```

#### Deep file dependency analysis
- `types.ts` Grader gains a method (all impls must implement it — both ours do). `llm-grader.ts` reuses `parseBinary` + adds `RELEVANCE_SYSTEM_PROMPT`. `stub-grader.ts` adds the method. Downstream: `correctiveRetrieve` (Phase 2).

#### Deep Dives
- `gradeRelevance(question, chunks)`: empty chunks → `false` (nothing to be relevant). Else messages [system: relevance prompt + "respond with only yes or no", user: `Question: {question}\n\nRetrieved documents:\n{chunks.text joined}`], generate → anchored yes/no parse → boolean; ungradeable → `GraderError`.
- Verbatim relevance prompt (blueprint § T3-a): "You are a grader assessing relevance of retrieved documents to a user question. If the documents contain keyword(s) or semantic meaning related to the question, grade them as relevant. Give a binary score 'yes' or 'no'."
- Invariant: pure read + 1 LLM call. Edge cases: empty chunks, verbose reply (anchored parse handles), LLM throws.

#### Pseudo-code / Signatures
```pseudocode
gradeRelevance(question, chunks, opts):
  if chunks.length === 0: return false
  msgs = [system(RELEVANCE_PROMPT), user(`Question: ${question}\n\nRetrieved documents:\n${facts(chunks)}`)]
  res = await llm.generate(msgs, {signal})
  v = parseBinary(res.text)        # reuse M0 anchored parser
  if v === null: throw new GraderError('ungradeable relevance reply')
  return v
# Example
input:  question="capital of France", chunks=[{text:"Paris is France's capital"}] ; llm→"yes"
output: true
```

#### Tasks
1. Add `gradeRelevance` to the `Grader` interface.
2. Implement it in `createLlmGrader` (RELEVANCE_SYSTEM_PROMPT + reuse parseBinary).
3. Implement it in `createStubGrader` (`relevant` default true + `relevanceSequence`).

#### TDD
```
RED:     test_grade_relevance_true_on_yes() — stub LLM "yes" → true
RED:     test_grade_relevance_false_on_no() — "no" → false
RED:     test_grade_relevance_empty_chunks_false() — [] → false, no LLM call
RED:     test_grade_relevance_anchored_parse() — "no, although it mentions yes" → false
RED:     test_stub_grade_relevance_configurable() — createStubGrader({relevant:false}).gradeRelevance(...) → false
GREEN:   Implement gradeRelevance
REFACTOR: extract shared prompt-build if it clarifies
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
The relevance grade awaits a single LLM call and threads `opts.signal`; no shared state across calls. Cancellation propagation: an aborted signal passed to `gradeRelevance` propagates to `generate()` (asserted with an abort-aware stub LlmProvider). No race surface beyond per-call locals.

#### Acceptance Criteria
- [ ] yes/no/empty/anchored parse correct for `gradeRelevance`; ungradeable → `GraderError`
- [ ] stub `gradeRelevance` configurable + deterministic
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- --coverage` ≥ 90% on `graders/` (parse paths 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/graders/*.ts` each ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; files ≤ 500 lines

### T1.2 — `QueryRewriter` port + LLM rewriter + stub

#### Objective
Create `packages/core/src/domain/query-rewriter/` with a `QueryRewriter` port (`rewrite(question, opts?): Promise<string>`), `createLlmQueryRewriter(llmProvider)` (CRAG transform_query prompt), `createStubQueryRewriter({rewritten})`, `QueryRewriterError`; export `@usetheo/rag/query-rewriter`.

#### Why this step (action + reasoning)
1. **What this step does** — the CRAG `transform_query` capability as an injectable port.
2. **Why it is necessary now** — `correctiveRetrieve` (Phase 2) calls `rewrite` on a "not relevant" verdict; SRP keeps rewrite separate from grading (blueprint stages-not-graph ADR).

#### Evidence
blueprint § T1 (transform_query) + `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (transform_query node) + `.claude/knowledge-base/references/llama-index/docs/examples/workflow/corrective_rag_pack.ipynb` (DEFAULT_TRANSFORM_QUERY_TEMPLATE). `LlmProvider.generate` at `packages/core/src/domain/llm-providers/types.ts`.

#### Files to edit
```
packages/core/src/domain/query-rewriter/types.ts — NEW: QueryRewriter port + QueryRewriterError
packages/core/src/domain/query-rewriter/llm-query-rewriter.ts — NEW: createLlmQueryRewriter
packages/core/src/domain/query-rewriter/stub-query-rewriter.ts — NEW: createStubQueryRewriter
packages/core/src/domain/query-rewriter/index.ts — NEW: barrel
packages/core/src/domain/query-rewriter/llm-query-rewriter.test.ts — RED tests first
packages/core/package.json — add ./query-rewriter export
```

#### Deep file dependency analysis
- All NEW; depend only on `LlmProvider`. `package.json` gains the subpath. Downstream: `correctiveRetrieve` (Phase 2) + `selectQueryRewriter` (Phase 3).

#### Deep Dives
- `rewrite(question, opts?)`: messages [system: transform_query prompt ("Rewrite the question to improve retrieval; preserve the user's intent; output only the rewritten question."), user: question], generate → trim → return. Empty/blank reply → throw `QueryRewriterError` (caller fail-soft).
- Invariant: pure + 1 LLM call; returns a non-empty string or throws. Edge cases: blank reply, LLM throws, identical rewrite (allowed — re-retrieve may still differ if non-deterministic; bounded once regardless).

#### Pseudo-code / Signatures
```pseudocode
rewrite(question, opts):
  msgs = [system(TRANSFORM_QUERY_PROMPT), user(question)]
  res = await llm.generate(msgs, {signal})
  out = res.text.trim()
  if out === '': throw new QueryRewriterError('empty rewrite')
  return out
# Example
input:  "tell me about it" ; llm→"What is the capital of France?"
output: "What is the capital of France?"
```

#### Tasks
1. Define `QueryRewriter` + `QueryRewriterError`.
2. Implement `createLlmQueryRewriter`.
3. Implement `createStubQueryRewriter`.
4. Barrel + `./query-rewriter` export.

#### TDD
```
RED:     test_llm_rewriter_returns_trimmed_rewrite() — stub LLM "  new q  " → "new q"
RED:     test_llm_rewriter_throws_on_empty() — blank reply → QueryRewriterError
RED:     test_stub_rewriter_returns_configured() — createStubQueryRewriter({rewritten:'x'}).rewrite('q') → 'x'
GREEN:   Implement the port + impls
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
`rewrite` awaits a single LLM call, threads `opts.signal`; no shared state. Cancellation propagation: aborted signal propagates to `generate()` (asserted via abort-aware stub). No race surface beyond per-call locals.

#### Acceptance Criteria
- [ ] trimmed rewrite returned; blank → `QueryRewriterError`; stub configurable
- [ ] Pass: coverage ≥ 90% on `query-rewriter/`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/query-rewriter/*.ts` each ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; files ≤ 500 lines

---

## Phase 2: correctiveRetrieve + pipeline wiring

**Objective:** the corrective retrieval helper + thread `corrective` through the answer pipeline.

### T2.1 — `correctiveRetrieve` helper

#### Objective
Implement `correctiveRetrieve(deps, question, opts)`: `queryImpl` → if `opts.corrective && deps.grader`: `gradeRelevance`; if not relevant AND `deps.rewriter`: `rewrite` → `queryImpl(rewritten)` once → return that set; fail-soft to the original chunks on grader/rewriter error; re-throw abort.

#### Why this step (action + reasoning)
1. **What this step does** — the CRAG correction loop, bounded + fail-soft, in one testable helper.
2. **Why it is necessary now** — both `answerImpl` and `answerStreamImpl` need it; centralizing avoids duplication (blueprint stages-not-graph ADR — plain function, no graph).

#### Evidence
`packages/core/src/domain/pipeline/query.ts:17` (`queryImpl`); blueprint § T1 flow; M0 fail-soft/abort precedent (`answer.ts`, commit `28eefc2`).

#### Files to edit
```
packages/core/src/domain/pipeline/types.ts — add corrective? to AnswerOptions; rewriter? to PipelineDeps
packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts — NEW: the helper
packages/core/src/domain/pipeline/_internal/corrective-retrieve.test.ts — RED tests first
```

#### Deep file dependency analysis
- `types.ts` gains `corrective?` (AnswerOptions) + `rewriter?` (PipelineDeps). `corrective-retrieve.ts` imports `queryImpl` + the `Grader`/`QueryRewriter` types via deps. Downstream: `answer.ts`, `answer-stream.ts` (T2.2).

#### Deep Dives
- Flow: `const chunks = await queryImpl(...)`; gate on `opts.corrective && deps.grader && deps.rewriter` (EC-2 — skip grading when no rewriter to act on it); try `gradeRelevance` → if not relevant: `rewrite` → `queryImpl(rewritten)` → adopt it only if non-empty (EC-1), else keep original; catch: re-throw abort, else fail-soft to original.
- Bounded: exactly one `rewrite` + one re-`queryImpl`. Invariant: corrective off OR missing grader/rewriter → returns `queryImpl` result unchanged (byte-identical). Edge cases: grader throws (fail-soft → original), rewriter throws (fail-soft → original), re-retrieve returns [] (EC-1: keep original non-empty set), abort (re-throw).

#### Pseudo-code / Signatures
```pseudocode
async correctiveRetrieve(deps, question, opts): ScoredChunk[]
  const chunks = await queryImpl(deps, question, opts)
  # EC-2: skip the whole block (incl. the grade LLM call) when corrective is off
  # OR either port is missing — grading is wasted if we cannot act on the verdict.
  if (opts.corrective !== true || deps.grader === undefined || deps.rewriter === undefined) return chunks
  try:
    const relevant = await deps.grader.gradeRelevance(question, chunks, sig(opts))
    if (!relevant):
      const rewritten = await deps.rewriter.rewrite(question, sig(opts))
      const re = await queryImpl(deps, rewritten, opts)   # bounded: one re-retrieve
      return re.length > 0 ? re : chunks                  # EC-1: keep original if rewrite found nothing
  catch e:
    if isAbort(e): throw e
    # fail-soft → original chunks
  return chunks
# Example
input:  corrective=true; grader says "not relevant"; rewriter→"better q"; re-retrieve→[better chunks]
output: [better chunks]
```

#### Tasks
1. Add `corrective?` (AnswerOptions) + `rewriter?` (PipelineDeps).
2. Implement `correctiveRetrieve` (gate → bounded rewrite+re-retrieve → fail-soft → re-throw abort).

#### TDD
```
RED:     test_corrective_relevant_no_rewrite() — grader relevant → returns original chunks, rewriter NOT called, queryImpl called once
RED:     test_corrective_irrelevant_rewrites_and_requeries() — grader not relevant → rewriter called once, queryImpl called twice, returns re-retrieved chunks
RED:     test_corrective_bounded_once() — even if re-retrieved set also "irrelevant", NO second rewrite (queryImpl called exactly twice)
RED:     test_corrective_empty_reretrieve_keeps_original() — (EC-1) rewrite → re-retrieve yields [] → returns the ORIGINAL non-empty chunks
RED:     test_corrective_no_rewriter_skips_grading() — (EC-2) grader present but no rewriter → gradeRelevance NOT called, original chunks returned
RED:     test_corrective_off_is_passthrough() — corrective false → single queryImpl, grader/rewriter never called
RED:     test_corrective_grader_throws_failsoft() — grader throws → original chunks returned, no error
RED:     test_corrective_rewriter_throws_failsoft() — rewriter throws → original chunks returned, no error
RED:     test_corrective_abort_rejects() — aborted signal in grader → rejects (not swallowed)
GREEN:   Implement correctiveRetrieve
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
`correctiveRetrieve` is sequential `await`s (retrieve → grade → maybe rewrite → re-retrieve); no shared state beyond locals. Cancellation propagation: `opts.signal` threads into `gradeRelevance`, `rewrite`, and both `queryImpl` calls; an abort mid-correction re-throws (asserted by `test_corrective_abort_rejects`). No concurrent writers.

#### Acceptance Criteria
- [ ] relevant → no rewrite; irrelevant → exactly one rewrite + re-retrieve; bounded (no loop); off → passthrough; grader/rewriter throw → fail-soft to original; abort → reject
- [ ] Pass: coverage ≥ 90% on `corrective-retrieve.ts` (branches 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; file ≤ 500 lines

### T2.2 — `answerImpl` + `answerStreamImpl` use `correctiveRetrieve`

#### Objective
Swap the `queryImpl(deps, question, opts)` call in both `answerImpl` and `answerStreamImpl` for `correctiveRetrieve(deps, question, opts)`. Default-off → identical behavior.

#### Why this step (action + reasoning)
1. **What this step does** — activates corrective retrieval for both answer endpoints.
2. **Why it is necessary now** — the helper (T2.1) is inert until the answer flow calls it; this is the integration point the API flag (Phase 3) toggles.

#### Evidence
`packages/core/src/domain/pipeline/answer.ts` (calls `queryImpl` at the top of the try); `answer-stream.ts` (calls `queryImpl` before `buildMessages`). Both commit `28eefc2`.

#### Files to edit
```
packages/core/src/domain/pipeline/answer.ts — const chunks = await correctiveRetrieve(deps, question, opts)
packages/core/src/domain/pipeline/answer-stream.ts — same swap
packages/core/src/domain/pipeline/answer.test.ts — add corrective integration cases
```

#### Deep file dependency analysis
- `answer.ts`/`answer-stream.ts` import `correctiveRetrieve` (T2.1) and replace the single `queryImpl` call. The rest (buildMessages → generate → self_check) is unchanged. Downstream: handlers (Phase 3).

#### Deep Dives
- One-line swap each: `const chunks = await correctiveRetrieve(deps, question, opts);` (was `queryImpl`). `correctiveRetrieve` calls `queryImpl` internally, so when `corrective` is off the call path is identical (one `queryImpl`). Invariant: existing answer/self_check tests stay green. Edge case: corrective + self_check both on → corrective fixes chunks, then generate, then self_check grades — both compose.

#### Tasks
1. Swap `queryImpl` → `correctiveRetrieve` in `answerImpl`.
2. Swap in `answerStreamImpl`.

#### TDD
```
RED:     test_answer_corrective_rewrites_when_irrelevant() — answerImpl with corrective + stub grader(not relevant) + stub rewriter → answer built from re-retrieved chunks
RED:     test_answer_corrective_off_unchanged() — corrective false → single retrieval, identical to today
RED:     test_answer_corrective_composes_with_self_check() — corrective + self_check both on → chunks corrected AND confidence set
GREEN:   Swap the calls
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests
(none — single-threaded). The swap delegates to `correctiveRetrieve` whose concurrency posture is covered in T2.1; `answerImpl` itself adds no new shared state.

#### Acceptance Criteria
- [ ] corrective rewrites+re-retrieves when irrelevant; off → identical; composes with self_check
- [ ] all existing answer/answer-stream tests stay green
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test -- --coverage` ≥ 90% on changed lines
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag typecheck` zero errors
- [ ] Pass: size — `wc -l packages/core/src/domain/pipeline/answer.ts packages/core/src/domain/pipeline/answer-stream.ts` each ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green; typecheck + lint clean; files ≤ 500 lines

---

## Phase 3: API + SDK wiring

**Objective:** expose `corrective` on both answer endpoints + OpenAPI + SDK; inject the rewriter at the composition root.

### T3.1 — API wiring: `corrective` flag + `selectQueryRewriter` + `createApp`

#### Objective
Add `corrective` to `AnswerRequestSchema` (+ stream schema + OpenAPI), pass it into `pipeline.answer`/`answerStream`, and inject a `QueryRewriter` via a new `selectQueryRewriter` (mirrors `selectGrader`, reusing the hoisted `llmProvider`) + a `rewriter?` `CreateAppOptions`.

#### Why this step (action + reasoning)
1. **What this step does** — makes corrective reachable over HTTP with the rewriter wired at the composition root.
2. **Why it is necessary now** — the pipeline behavior (Phase 2) is inert until the API toggles it and injects a rewriter (mirrors M0's `selectGrader`).

#### Evidence
M0 wiring precedent: `grader-selection.ts`, `app.ts buildPipelineDeps` (hoisted `llmProvider` at `28eefc2`), `handlers/answers.ts` (`self_check` threading), `answers-stream.ts`.

#### Files to edit
```
packages/api/src/server/providers/query-rewriter-selection.ts — NEW: selectQueryRewriter({explicit?, llmProvider})
packages/api/src/server/providers/query-rewriter-selection.test.ts — RED tests
packages/api/src/server/handlers/answers.ts — corrective in schema + OpenAPI + pass to pipeline.answer
packages/api/src/server/handlers/answers-stream.ts — corrective in schema + AnswerStreamRequest + pass through
packages/api/src/server/app.ts — rewriter? in CreateAppOptions; selectQueryRewriter in buildPipelineDeps; pass to createAnswerPipeline
packages/api/tests/contract/answers-corrective.contract.test.ts — NEW: corrective threads to pipeline
```

#### Deep file dependency analysis
- `query-rewriter-selection.ts` NEW (mirrors `grader-selection.ts`); default `createLlmQueryRewriter(llmProvider)`. `answers.ts`/`answers-stream.ts` add the flag + pass-through. `app.ts` wires `selectQueryRewriter` using the same hoisted `llmProvider` (M0) and passes `rewriter` into `createAnswerPipeline`.

#### Deep Dives
- `selectQueryRewriter({explicit, llmProvider})`: `explicit ?? (llmProvider ? createLlmQueryRewriter(llmProvider) : undefined)`.
- `AnswerRequestSchema`: add `corrective: z.boolean().default(false)` (+ `oz.boolean().optional()` in OpenAPI + a note in the 200 description).
- Invariant: `corrective` default false → existing API behavior unchanged; rewriter built from the same `llmProvider`.

#### Tasks
1. Create `selectQueryRewriter` + test.
2. Add `corrective` to both request schemas + OpenAPI + descriptions.
3. Pass `corrective` into `pipeline.answer`/`answerStream`.
4. Add `rewriter?` to `CreateAppOptions`; wire `selectQueryRewriter` in `buildPipelineDeps`; pass to `createAnswerPipeline`.

#### TDD
```
RED:     test_select_query_rewriter_explicit_wins() — explicit returned
RED:     test_select_query_rewriter_default_builds_llm() — with llmProvider → a QueryRewriter
RED:     test_answers_corrective_threads_to_pipeline() — POST /v1/answers {corrective:true} → answerOpts[0].corrective === true
RED:     test_answers_corrective_default_off() — POST without corrective → corrective === false
RED:     test_answers_stream_corrective_threads() — POST /v1/answers/stream {corrective:true} → streamOpts[0].corrective === true
GREEN:   Implement selection + wiring
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `corrective` accepted on both endpoints (default false); threads to pipeline opts; unchanged when off
- [ ] `selectQueryRewriter` mirrors `selectGrader` (explicit wins; default LLM rewriter)
- [ ] Pass: coverage ≥ 90% on `query-rewriter-selection.ts` + changed handler branches
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] Pass: size — every changed file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green; typecheck + lint clean; files ≤ 500 lines

### T3.2 — SDK: `corrective` param + CHANGELOG

#### Objective
Add `corrective?: boolean` to the SDK `AnswerParams`; add a unit test; add the CHANGELOG entry.

#### Why this step (action + reasoning)
1. **What this step does** — lets SDK users opt into corrective retrieval.
2. **Why it is necessary now** — M1 DoD includes the SDK + CHANGELOG (Unbreakable Rule 6).

#### Evidence
`packages/sdk/src/types.ts` `AnswerParams` (M0 added `self_check`); the M0 SDK test precedent in `answers.test.ts`.

#### Files to edit
```
packages/sdk/src/types.ts — AnswerParams.corrective?
packages/sdk/src/resources/answers.test.ts — RED test (corrective passes through)
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- `types.ts` additive optional field — backward-compatible. `answers.test.ts` extends existing tests.

#### Deep Dives
- `AnswerParams` gains `corrective?: boolean`. Invariant: additive, optional.

#### Tasks
1. Add `corrective?` to `AnswerParams`.
2. Test pass-through; CHANGELOG entry.

#### TDD
```
RED:     test_sdk_answers_create_sends_corrective() — client.answers.create({...,corrective:true}) → body has corrective:true
GREEN:   Add the field
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `corrective` sent in the request body
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/types.ts` ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `Grader.gradeRelevance` + stub (Sub-goal 1) | T1.1 | extend M0 Grader |
| 2 | `QueryRewriter` port + LLM + stub (Sub-goal 2) | T1.2 | new `@usetheo/rag/query-rewriter` |
| 3 | `correctiveRetrieve` gate→rewrite→re-retrieve, bounded, fail-soft (Sub-goal 3) | T2.1 | new pipeline helper |
| 4 | `corrective` on AnswerOptions + answer/answer-stream use it (Sub-goal 4) | T2.1, T2.2 | swap queryImpl→correctiveRetrieve |
| 5 | `corrective` on /v1/answers + /stream + OpenAPI (Sub-goal 5) | T3.1 | handlers + selectQueryRewriter + createApp |
| 6 | SDK `corrective` (Sub-goal 5) | T3.2 | SDK types |
| 7 | Deterministic stub tests + zero new deps (Sub-goal 6) | T1.1, T1.2, T2.1, T3.1 | stub grader/rewriter unit tests |
| 8 | Bounded once + fail-soft + abort (D2/D3) | T2.1 | correctiveRetrieve branches |
| 9 | Composes with self_check (D3) | T2.2 | corrective + self_check both on |
| 10 | CHANGELOG (Unbreakable Rule 6) | T3.2 | `[Unreleased] § Added` |

**Coverage: 10/10 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (every changed file ≤ 500 lines)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved — `corrective` defaults off; `rewriter?` optional; all additive
- [ ] Plan-specific: zero new runtime deps; bounded one rewrite+re-retrieve; fail-soft proven; default-off path byte-identical; composes with self_check
- [ ] **Runtime-metric proof** — the Goal metric (stub tests proving gate/rewrite/bounded/fail-soft) observed green in `pnpm -r test`
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The relevance grader + query rewriter perform external I/O (LLM calls); re-retrieve performs DB I/O. Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Relevance grader (`LlmProvider.generate`) | call throws (timeout/5xx) | stub grader that rejects | **fail-soft**: return the ORIGINAL retrieved chunks; no error (ADR D3) |
| Query rewriter (`LlmProvider.generate`) | call throws OR empty reply | stub rewriter that rejects / throws `QueryRewriterError` | fail-soft: return the original chunks; answer still produced |
| Re-retrieve (`retriever.retrieve`) | re-query throws (`RetrieverError`) | stub retriever throwing on the 2nd call | `RetrieverError` propagates unwrapped (a genuine retrieval outage IS an error, not corrective best-effort) — surfaced like any retrieval failure |
| Grader/rewriter | caller aborts mid-correction | `AbortSignal` aborted during `gradeRelevance`/`rewrite` | abort propagates (rejects), not swallowed as fail-soft (mirrors M0) |

## Final Phase: Integration Validation (MANDATORY)

> Runs after all phases. The plan is NOT done until this chain passes.

### Execution

```
pnpm -r test                                   # unit tests across core + api + sdk (incl. fail-soft + bounded scenarios)
pnpm --filter @usetheo/rag test -- --coverage  # coverage ≥ 90% on changed files
pnpm -r typecheck                              # zero type errors
pnpm -r lint                                   # zero lint warnings
pnpm --filter @usetheo/rag-sdk build           # dist still emits (SDK contract intact)
```

### Acceptance Criteria

- [ ] All test suites green (core + api + sdk)
- [ ] Coverage ≥ 90% on changed files (corrective branches + fail-soft 100%)
- [ ] Zero type errors; zero lint warnings
- [ ] Runtime-metric proof — corrective gate/rewrite/bounded/fail-soft stub tests green
- [ ] Failure scenarios green — every row of `## Failure scenarios` exercised

### If Validation Fails

1. Identify plan-caused failures vs pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blocking.
