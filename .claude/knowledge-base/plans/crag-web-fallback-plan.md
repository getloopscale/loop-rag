---
slug: crag-web-fallback
milestone_id: M3
created_at: 2026-07-02
goal: Add a Tavily web-search fallback at the CRAG corpus-miss branch, behind a flag, off by default.
---

# Plan: CRAG web-search fallback (Tavily) at the corpus-miss branch

> **Version 1.1** — Extend the M1 CRAG corrective flow with a web-search fallback: when a rewrite + re-retrieve still returns **zero** chunks (genuine corpus-miss), optionally query Tavily and answer from the web results instead of giving up. Delivered as a `WebSearch` port (DIP) + a native-`fetch` Tavily adapter (zero new runtime deps), wired at `corrective-retrieve.ts:50-52`, gated by a `corrective_web_fallback` flag + `THEORAG_TAVILY_API_KEY`, off by default, fail-soft to corpus on any web failure. **v1.1** absorbs the edge-case review: EC-1 (search with the original question), EC-2 (cache-key discrimination + a `web_fallback_used` runtime metric — new T2.3), EC-3 (per-result adapter resilience).

## Goal

> "Enable RAG answer callers to fall back to a Tavily web search when the corpus yields nothing relevant, so that corpus-miss questions get grounded answers instead of empty ones, measured by the M3 corpus-miss eval (`web-fallback.eval.test.ts`) showing a higher grounded-answer rate with the flag ON than OFF, and the full new unit + integration suite green."

## Context

M1 shipped the CRAG corrective flow (`packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts`).
Its corpus-miss branch is parked for M3: at line 50-52 a rewrite that re-retrieves nothing falls back to
the original chunks, commented *"the genuine corpus-miss case is M3's web fallback"*. The blueprint at
`.claude/knowledge-base/discoveries/blueprints/crag-web-fallback-blueprint.md` (SHIPPABLE_WITH_CAVEATS 89)
researched how langgraph_crag, llama-index `corrective_rag_pack`, and r2r integrate Tavily: the fallback
is a pure `query → chunks` node with a **fail-soft-to-empty** posture, and the Tavily search API is a
single endpoint. This plan implements that delta. The ROADMAP M3 milestone (`ROADMAP.md § M3`) was
`DEFERRED until demand proven`; it is now consciously activated.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts` | 61 | `fe110cf` (2026-06-23) | The CRAG corrective loop (grade → rewrite → re-retrieve once) | Bounded (one re-retrieve, no loop); fail-soft on grader/rewriter error; abort + RetrieverError/RerankerError still propagate (lines 19-24, 54-59) |
| `packages/core/src/domain/pipeline/types.ts` | 147 | `2fb0414` (2026-07-02) | `PipelineDeps` + `AnswerOptions` contracts | Existing optional deps (`grader?`, `rewriter?`) + flags (`self_check?`, `corrective?`) unchanged; new members are OPTIONAL (existing callers compile) |
| `packages/core/src/domain/web-search/types.ts` (NEW) | 0 | — | (WebSearch port + WebSearchError — mirrors `graders/types.ts`, `query-rewriter/types.ts`) | — |
| `packages/core/src/domain/web-search/tavily-web-search.ts` (NEW) | 0 | — | (native-fetch Tavily adapter) | — |
| `packages/core/src/domain/web-search/stub-web-search.ts` (NEW) | 0 | — | (test stub — mirrors `stub-query-rewriter.ts`) | — |
| `packages/core/src/domain/web-search/index.ts` (NEW) | 0 | — | (subpath barrel — mirrors `query-rewriter/index.ts`) | — |
| `packages/core/package.json` | 105 | `2fb0414` (2026-07-02) | Package manifest + subpath exports | The `./query-rewriter` export block (lines 80-83) is the mirror for a new `./web-search` block |
| `packages/api/src/server/providers/web-search-selection.ts` (NEW) | 0 | — | (env → WebSearch selector — mirrors `query-rewriter-selection.ts`) | — |
| `packages/api/src/server/app.ts` | 536 | `785baca` (2026-07-01) | Composition root: `buildPipelineDeps` assembles `PipelineDeps` (lines 286-327) | Injection is additive; pipeline still builds when webSearch is undefined |
| `packages/api/src/server/handlers/answers.ts` | 339 | `2fb0414` (2026-07-02) | POST /v1/answers handler: parses flags (lines 66-70), OpenAPI (118), passes to AnswerOptions (187-188, 210-211) | `corrective_web_fallback` defaults false → existing requests unchanged |
| `packages/api/src/server/handlers/answers-stream.ts` | 259 | `2fb0414` (2026-07-02) | POST /v1/answers (SSE) — mirrors answers.ts flag flow | Same default-false invariant |
| `packages/core/src/domain/caches/answer-cache.ts` | 95 | `ca185e3` (2026-06-24) | `answerCacheKey` + `AnswerCacheKeyInput` — the answer-cache key hash (includes `corrective`, `self_check`, `modelTag` at lines 37-73) | A new answer-affecting param MUST enter both the interface (37) AND the canonical hash (73) or cache serves cross-param answers (EC-2) |
| `packages/api/src/server/store/analytics-sink.ts` | 100 | `e6b0559` (2026-06-24) | `QueryEvent` privacy-clean analytics shape (`corrective?` at line ~20) | Privacy invariant: only typed aggregate fields, NO raw query/answer text |
| `packages/core/src/domain/eval/web-fallback.eval.test.ts` (NEW) | 0 | — | (M2 eval delta: grounded-answer rate ON vs OFF on corpus-miss) | — |

### Current callers / dependents

- **Symbol:** `correctiveRetrieve(deps, question, opts)` in `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts`
  - **Callers (production):** `packages/core/src/domain/pipeline/answer.ts:46`, `packages/core/src/domain/pipeline/answer-stream.ts` (both pass `opts` straight through — the new flag flows without signature change)
  - **Callers (tests):** the pipeline answer/answer-stream test suites
  - **External (public API consumed by other repos):** no — `_internal/` is package-private
- **Symbol:** `PipelineDeps` / `AnswerOptions` in `packages/core/src/domain/pipeline/types.ts`
  - **Callers (production):** `packages/api/src/server/app.ts:286-327` (assembles deps), `answers.ts` / `answers-stream.ts` (build AnswerOptions)
  - **External:** `PipelineDeps` is consumed by the api package; adding an OPTIONAL member is backward-compatible
- **Symbol:** subpath export pattern — `packages/core/src/domain/query-rewriter/index.ts` (4 lines) + `package.json:80-83` is the exact template for the new `web-search` subpath

### Domain glossary

- **corpus-miss** — the CRAG state where grade=irrelevant, the rewrite runs, and re-retrieve still returns zero chunks (the corpus genuinely has nothing). The trigger for the web fallback.
- **fail-soft** — an error path that degrades gracefully (returns empty / original chunks) instead of throwing; the corrective flow already does this for grader/rewriter errors.
- **WebSearch port** — the DIP boundary this plan adds: the domain declares the interface, an infra adapter (Tavily) satisfies it, tests inject a stub.
- **ScoredChunk** — the retrieval result shape (`packages/core/src/contract/chunk/scored-chunk.ts`): `{id: chk_…, text, score, index, document_id, document_name, metadata, …}`.

### Architecture boundaries affected

Per `.claude/rules/architecture.md`: this plan adds ONE new DIP boundary — `WebSearch` (domain interface in `domain/web-search/types.ts`, adapter in the same package). The domain (`corrective-retrieve.ts`) depends on the interface, never on Tavily or `fetch` directly (composition root in `app.ts` injects the concrete adapter). No inner→outer import is introduced. The adapter is the only place that touches external HTTP.

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/crag-web-fallback-blueprint.md`, the blueprint's "Coverage Corner 4 — Techniques" section (merge = append web chunks; trigger = zero relevant after rewrite) and the blueprint's "Coverage Corner 1 — Integration Tests" section (mock the port, not the HTTP client).
- **Reference projects:** `.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py` (fail-soft-to-empty on every failure + 100k content truncation); `.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/llama_index/tools/tavily_research/base.py` (the `search(query,max_results,search_depth="advanced") → {results:[{content,url}]}` contract); `.claude/knowledge-base/references/langgraph/examples/rag/langgraph_crag.ipynb` (`web_search` as a pure state transform).
- **In-repo pattern to mirror:** the `QueryRewriter` port + `createLlmQueryRewriter` adapter + `createStubQueryRewriter` + subpath barrel (`packages/core/src/domain/query-rewriter/`), and the `selectQueryRewriter` provider (`packages/api/src/server/providers/query-rewriter-selection.ts`).

## Objective

- [ ] A `WebSearch` port + `WebSearchError` in `domain/web-search/types.ts`, mirroring the grader/rewriter ports.
- [ ] A native-`fetch` Tavily adapter (`createTavilyWebSearch`) — zero new runtime deps — that maps `{content,url}` → `ScoredChunk`, fail-soft to `[]`, honors an AbortSignal, truncates over-long content.
- [ ] A `createStubWebSearch` + `web-search` subpath barrel + `package.json` `./web-search` export.
- [ ] `PipelineDeps.webSearch?` + `AnswerOptions.corrective_web_fallback?` wired at `corrective-retrieve.ts:50-52`.
- [ ] `selectWebSearch({env})` (THEORAG_TAVILY_API_KEY → adapter, else undefined) wired into `app.ts`; the flag parsed + passed through in `answers.ts` + `answers-stream.ts`, off by default.
- [ ] The `corrective_web_fallback` flag discriminates the answer cache key (EC-2) and a `web_fallback_used` runtime metric is recorded in analytics (wiring-triad observability).
- [ ] An M2 corpus-miss eval showing grounded-answer rate ON > OFF.
- [ ] `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` READY_TO_MERGE.

## ADRs

### D1 — A `WebSearch` port (DIP), adapter injected at the composition root

**Decision:** `interface WebSearch { search(query: string, opts?: { maxResults?: number; searchDepth?: 'basic'|'advanced'; signal?: AbortSignal }): Promise<ScoredChunk[]> }` in `domain/web-search/types.ts`; the adapter lives in the same package; `app.ts` injects it into `PipelineDeps.webSearch?`.
**Rationale:** mirrors the proven M1 grader/rewriter ports (`.claude/rules/architecture.md` DIP boundary); keeps `corrective-retrieve.ts` unit-testable with a stub (the blueprint's "Coverage Corner 1" section).
**Alternatives considered:** call Tavily inline in `corrective-retrieve.ts` (rejected — couples the domain to HTTP, untestable, violates architecture.md).
**Consequences:** one new interface + one adapter; the corrective function gains one optional dependency.

### D2 — Native `fetch`, ZERO new runtime dependency (resolves blueprint's deferred dep question)

**Decision:** the adapter calls `POST https://api.tavily.com/search` with native `fetch` (Node ≥20 per `packages/core/package.json` engines) + a Zod schema on the response; NO `@tavily/core` dependency.
**Rationale:** the Tavily search API is a single endpoint consuming two response fields (the blueprint's "Coverage Corner 3 — Tools" section); the parsimony ladder rung 2 (native platform feature) + Unbreakable Rule 9 make a 1-endpoint SDK a redundant dependency. Zero deps → zero CVE surface → the M3 `/deps-audit` DoD is satisfied trivially (no dep to audit).
**Alternatives considered:** add `@tavily/core` (rejected — a maintained dep + CVE surface for one POST call; the roadmap M3 line anticipated "the only new dep", but Rule 9 supersedes that anticipation — documented as a conscious, honest deviation); use `axios` (rejected — redundant dep, `fetch` is native).
**Consequences:** we own the request/response contract (one small Zod schema); if Tavily changes its API we update one adapter. `/deps-audit` reports "no new runtime dependency introduced".

### D3 — Wire at the corpus-miss branch; web chunks ARE the result there

**Decision:** at `corrective-retrieve.ts:50-52`, replace `return reRetrieved.length > 0 ? reRetrieved : chunks;` with: adopt `reRetrieved` when non-empty; else, when `opts.corrective_web_fallback === true` AND `deps.webSearch` is present, return `await deps.webSearch.search(question, { signal })` if it yields ≥ 1 chunk; else the existing `chunks`.
**Rationale:** the surviving corpus set is empty by definition of this branch, so the langgraph "append" merge reduces to "use web" (the blueprint's "Coverage Corner 4" section); bounded (one web call, no loop), consistent with the CRAG stages-not-graph decision. **Query choice (EC-1):** the web search uses the **original `question`**, NOT the `rewritten` query — a rewrite is tuned for **vector similarity**, whereas web engines answer natural-language questions better; this is a conscious divergence from langgraph (which searches with the transformed query).
**Alternatives considered:** a new pipeline stage/graph (rejected — over-engineering, KISS); fall back on ANY irrelevance not just zero-chunk (rejected — would web-search even when the corpus has partial matches; the roadmap scopes it to genuine corpus-miss).
**Consequences:** one branch changes; the web call only ever fires on true corpus-miss with the flag on and a key configured.

### D4 — Fail-soft to empty on every web failure (borrow r2r's production posture)

**Decision:** the adapter returns `[]` on timeout / 5xx / 429 / network error / empty results / non-JSON, logging with context; it NEVER throws into the corrective flow. A `WebSearchError` type exists for callers that want it, but the adapter itself fail-softs.
**Rationale:** r2r's exact pattern (`tavily_extract.py` try/except → empty) + the existing corrective fail-soft (`corrective-retrieve.ts:54-59`) + `.claude/rules/error-handling.md` (external-I/O timeout is recoverable) — a flaky web API must never fail an answer the corpus could not serve anyway.
**Alternatives considered:** propagate web errors like RetrieverError (rejected — a corpus-miss answer is best-effort; a Tavily 503 turning into a 500 for the user is strictly worse than "no web results").
**Consequences:** web failures are invisible to the caller (degrade to corpus/empty) but observable via a log line + the eval metric.

### D5 — Off by default: flag + config, fail-closed to corpus when unconfigured

**Decision:** gated by `AnswerOptions.corrective_web_fallback` (default false) AND `THEORAG_TAVILY_API_KEY` (via `selectWebSearch`). Missing key → `selectWebSearch` returns undefined → `deps.webSearch` absent → the branch no-ops to today's corpus fallback.
**Rationale:** M3 DoD "off by default"; no key = no external call = no cost/leak (fail-closed, `.claude/rules/architecture.md`). Mirrors `selectQueryRewriter`/`selectGrader` optional-return pattern.
**Alternatives considered:** on-by-default when a key is present (rejected — surprise per-answer cost + external call; the flag must be an explicit caller opt-in).
**Consequences:** three independent conditions must all hold for a web call (flag on + key set + genuine corpus-miss), so the blast radius is minimal.

### D6 — Map each Tavily result to one ScoredChunk with a synthetic id + source metadata

**Decision:** each `{content, url}` → `ScoredChunk { id: newId('chk'), text: content (truncated at 100k), score: <descending synthetic>, index: -1, document_id: 'web', document_name: url, metadata: { source: 'web', url } }`.
**Rationale:** the answer citation path (`_internal/citations.ts`) needs a valid `chk_`-shaped id (`packages/core/src/contract/_shared/id.ts` generator) and a document name; `index: -1` is allowed by `ScoredChunkSchema` (`min(-1)`); r2r builds one result-object per web result (the blueprint's "Coverage Corner 4" section), preserving per-source attribution over langgraph's single-blob join.
**Alternatives considered:** join all results into one chunk like langgraph (rejected — loses per-source citation); reuse the retrieved document_id (rejected — there is none, it is a corpus-miss).
**Consequences:** web chunks are first-class ScoredChunks; downstream answer synthesis + citations work unchanged.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Web fallback adds per-answer external cost + latency on corpus-miss | Medium | Off by default; three gates (flag + key + true corpus-miss); one bounded call, no loop (D3, D5) | api |
| Web answers can be lower quality / less trustworthy than corpus | Medium | Source metadata (`document_name = url`, `metadata.source='web'`) so callers can distinguish web citations; eval measures grounded-answer rate before enabling (D6, T3.1) | core |
| **Prompt-injection**: untrusted web content flows into LLM answer synthesis like trusted corpus chunks — an adversarial page could steer the answer | Medium | Off by default + per-request opt-in; every web chunk tagged `metadata.source='web'` so the consuming Agent can distinguish/guard it; hardening the answer is the Agent's responsibility (theo-rag is a primitive, not an orchestrator). Documented in the `WebSearch` port SECURITY NOTE. | consumer |
| We own the Tavily HTTP contract (no SDK) — a Tavily API change breaks the adapter | Low | One small Zod schema fails loudly + fail-soft to `[]` on non-conforming response; single adapter to update (D2, D4) | core |
| A slow/hanging Tavily call could stall an answer | Low | AbortSignal + a request timeout; fail-soft to corpus on timeout (D4, T1.2 failure scenarios) | core |

## Unresolved Questions

- Q1 — What request timeout is right for the Tavily call? Plan default: 8s (bounded well under typical answer SLAs); revisit if the eval shows truncated results. Resolved at T1.2 with a configurable default.
- Q2 — Should web chunks flow through the reranker before synthesis? For M3 scope: no — the branch fires only when the corpus set is empty, so there is nothing to re-rank against; web chunks go straight to synthesis (D3). Revisit if a future milestone merges web + partial-corpus.

## Dependency Graph

```
Phase 1 (core: port + adapter + wire) ──▶ Phase 2 (api: select + flag flow) ──▶ Phase 3 (eval)
        │                                                                              │
        └──────────────────────────────────────────────────────────────────────────▶ Final Phase
```

Phase 1 is the blocker (the port + branch must exist before the api can inject it). Phase 2 depends on Phase 1's `WebSearch` type + `PipelineDeps.webSearch?`. Phase 3 depends on both (it drives the full flow). Final Phase runs last.

---

## Phase 1: Core — WebSearch port, Tavily adapter, corpus-miss wiring

**Objective:** add the `WebSearch` DIP boundary + a fail-soft native-`fetch` Tavily adapter, and wire it at the corpus-miss branch behind the new flag.

### T1.1 — WebSearch port + WebSearchError

#### Objective
Declare the domain interface + typed error, mirroring the grader/rewriter ports.

#### Why this step (action + reasoning)
1. **What this step does** — creates `domain/web-search/types.ts` with `WebSearch`, `WebSearchOptions`, and `WebSearchError`.
2. **Why it is necessary now** — the branch (T1.4) and the adapter (T1.2) both depend on this interface; per D1 the domain must own it before any adapter exists.

#### Evidence
The exact shape mirrors `packages/core/src/domain/query-rewriter/types.ts:1-30` (port + `RewriteOptions` + `QueryRewriterError`) and `packages/core/src/domain/graders/types.ts` (fail-soft error doc). the blueprint's "Coverage Corner 1 — Integration Tests" section specifies an injectable async fn.

#### Files to edit
```
packages/core/src/domain/web-search/types.ts (NEW) — WebSearch port + WebSearchOptions + WebSearchError
packages/core/src/domain/web-search/types.test.ts (NEW) — RED: type-level + WebSearchError shape assertions
```

#### Deep file dependency analysis
- New file; depends only on `../../contract/chunk/scored-chunk.js` (`ScoredChunk`). No downstream yet (T1.2/T1.4 will import it).

#### Deep Dives
- `WebSearch.search(query: string, opts?: WebSearchOptions): Promise<ScoredChunk[]>`; `WebSearchOptions = { maxResults?: number; searchDepth?: 'basic'|'advanced'; signal?: AbortSignal }`.
- `WebSearchError extends Error` with `name='WebSearchError'` + `cause`, mirroring `QueryRewriterError`. Invariant: the ADAPTER fail-softs (D4); the error type exists for completeness/testability.

#### Pseudo-code / Signatures
```pseudocode
export interface WebSearchOptions { maxResults?: number; searchDepth?: 'basic'|'advanced'; signal?: AbortSignal }
export interface WebSearch { search(query: string, opts?: WebSearchOptions): Promise<ScoredChunk[]> }
export class WebSearchError extends Error { name = 'WebSearchError'; cause: unknown }
```

#### Tasks
1. Create `domain/web-search/types.ts` with the interface + options + error.
2. Add `types.test.ts` asserting `WebSearchError` name/cause + that a stub satisfies `WebSearch`.

#### TDD
```
RED:     web_search_error_carries_name_and_cause() — new WebSearchError('x', e).name === 'WebSearchError'
RED:     a_stub_conforms_to_WebSearch() — const s: WebSearch = { async search() { return [] } } compiles + returns []
GREEN:   implement types.ts
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- web-search/types
```

#### Concurrency tests (only when applicable)

(none — single-threaded)


#### Acceptance Criteria
- [ ] `WebSearch`, `WebSearchOptions`, `WebSearchError` exported
- [ ] Pass: lint/typecheck zero warnings on changed files — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
- [ ] Pass: size — file ≤ 500 lines — `wc -l <changed-file>` ≤ 500#### DoD
- [ ] Tests green — `pnpm --filter @usetheo/rag test -- web-search/types`
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings### T1.2 — Tavily adapter (native fetch, fail-soft, ScoredChunk mapping)

#### Objective
Implement `createTavilyWebSearch(config)` that calls Tavily via native `fetch`, maps results → `ScoredChunk[]`, and fail-softs to `[]`.

#### Why this step (action + reasoning)
1. **What this step does** — creates the infra adapter satisfying `WebSearch`, with a Zod response schema, timeout/abort, content truncation, and the D6 mapping.
2. **Why it is necessary now** — it is the concrete `WebSearch` the composition root injects; per D2 it uses native `fetch` (zero deps).

#### Evidence
Contract from `.claude/knowledge-base/references/llama-index/llama-index-integrations/tools/llama-index-tools-tavily-research/llama_index/tools/tavily_research/base.py:23-44` (`search(query, max_results, search_depth="advanced") → {results:[{content,url}]}`). Fail-soft + truncation from `.claude/knowledge-base/references/r2r/py/core/base/agent/tools/built_in/tavily_extract.py` (try/except → empty; 100k truncation). Id generator `packages/core/src/contract/_shared/id.ts:21` (`${prefix}_${createId()}`).

#### Files to edit
```
packages/core/src/domain/web-search/tavily-web-search.ts (NEW) — createTavilyWebSearch + Zod schema + mapping + fail-soft
packages/core/src/domain/web-search/tavily-web-search.test.ts (NEW) — RED: mapping, fail-soft (5xx/429/timeout/empty/bad-json), abort
```

#### Deep file dependency analysis
- Imports `WebSearch`/`WebSearchOptions` (T1.1), `ScoredChunk` + the id generator (`contract/_shared/id.ts`). Downstream: `web-search-selection.ts` (T2.1) constructs it.
- The test injects a fake `fetch` (dependency-injected via config) so no live network — matching the blueprint's "Coverage Corner 1" section (mock the boundary, not live Tavily).

#### Deep Dives
- Config: `{ apiKey: string; baseUrl?: string; timeoutMs?: number; fetchImpl?: typeof fetch }` — `fetchImpl` defaults to global `fetch`; injectable for tests (DIP for the HTTP boundary).
- Request: `POST {baseUrl}/search` body `{ api_key, query, max_results, search_depth }`, `AbortSignal` = caller signal OR a `timeoutMs` timer (whichever fires first).
- Response Zod: `{ results: Array<unknown> }`; each item is validated **per-result** (`{content:string,url:string}`) and invalid items are **filtered out**, keeping the valid ones (EC-3 — one malformed result must NOT drop all, mirroring r2r's per-result loop). Only a totally non-conforming top-level body (no `results` array) → `[]` (fail-soft, D4).
- Mapping (D6): each result → `ScoredChunk` with `id=newId('chk')`, `text=truncate(content,100_000)`, `score` descending from 1.0, `index=-1`, `document_id='web'`, `document_name=url`, `metadata={source:'web',url}`.
- Invariant: NEVER throw — every failure path returns `[]` (D4). Preserve caller AbortSignal: if already aborted, return `[]` without a request.

#### Pseudo-code / Signatures
```pseudocode
function createTavilyWebSearch(cfg): WebSearch
  return { async search(query, opts):
    if opts?.signal?.aborted: return []
    try:
      signal = combineSignals(opts?.signal, timeout(cfg.timeoutMs ?? 8000))
      res = await (cfg.fetchImpl ?? fetch)(cfg.baseUrl + '/search',
              { method:'POST', headers:{'content-type':'application/json'},
                body: JSON.stringify({ api_key: cfg.apiKey, query,
                  max_results: opts?.maxResults ?? 6, search_depth: opts?.searchDepth ?? 'advanced' }),
                signal })
      if !res.ok: log.warn(status); return []          # 5xx / 429 fail-soft
      parsed = ResponseSchema.safeParse(await res.json())
      if !parsed.success: log.warn('bad tavily json'); return []
      return parsed.data.results.map((r,i) => toScoredChunk(r, i))
    catch e: log.warn('tavily failed', e); return []    # timeout / network fail-soft
  }

# Example
input:  search("who won", { maxResults: 2 })  # fetch stub → {results:[{content:"A",url:"u1"}]}
output: [ ScoredChunk{ text:"A", document_name:"u1", metadata:{source:'web',url:'u1'}, index:-1 } ]
```

#### Tasks
1. Response Zod schema + `toScoredChunk` mapper (D6).
2. `createTavilyWebSearch` with injectable `fetchImpl` + timeout/abort.
3. Fail-soft on every non-happy path → `[]`.

#### TDD
```
RED:     maps_results_to_scored_chunks() — stub fetch → 2 results → 2 ScoredChunks with url in document_name + metadata.source==='web'
RED:     truncates_long_content() — content > 100k → text length capped
RED:     fails_soft_on_5xx() — stub returns 503 → []
RED:     fails_soft_on_429() — stub returns 429 → []
RED:     fails_soft_on_bad_json() — stub returns {} (no results array) → []
RED:     fails_soft_on_empty_results() — {results:[]} → []
RED:     skips_malformed_results_keeps_valid() — {results:[{content:'A',url:'u'},{content:'B'}]} → 1 chunk (EC-3, bad item filtered, good kept)
RED:     honors_prealready_aborted_signal() — opts.signal already aborted → [] and fetch NOT called
GREEN:   implement tavily-web-search.ts
REFACTOR: extract toScoredChunk if it clarifies; tests stay green
VERIFY:  pnpm --filter @usetheo/rag test -- web-search/tavily-web-search
```

#### Concurrency tests (only when applicable)

Cancellation propagation test — `aborting_the_caller_signal_stops_the_search()`: pass an AbortController, abort() before resolve → the cancellation propagates to fetch, search resolves to [] (fail-soft) and does not hang.


#### Acceptance Criteria
- [ ] Every failure mode (5xx/429/timeout/bad-json/empty/pre-aborted) returns `[]`
- [ ] Happy path maps `{content,url}` → ScoredChunk per D6
- [ ] Pass: coverage ≥ 90% on `tavily-web-search.ts` (critical paths 100%)
- [ ] Pass: lint/typecheck clean; size ≤ 500 lines — `wc -l <changed-file>` ≤ 500#### DoD
- [ ] Tests green — `pnpm --filter @usetheo/rag test -- web-search/tavily-web-search`
- [ ] Zero type errors / lint warnings — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
- [ ] No new runtime dependency added to `packages/core/package.json` (native fetch — D2)

### T1.3 — Stub + subpath barrel + package export

#### Objective
Provide `createStubWebSearch` for tests and expose the module at `@usetheo/rag/web-search`.

#### Why this step (action + reasoning)
1. **What this step does** — adds `stub-web-search.ts`, `index.ts`, and the `./web-search` export in `package.json`.
2. **Why it is necessary now** — T1.4 + T3.1 inject the stub; the api package (Phase 2) imports the subpath. Mirrors `query-rewriter/index.ts` + `package.json:80-83`.

#### Evidence
`packages/core/src/domain/query-rewriter/index.ts` (4-line barrel), `packages/core/src/domain/query-rewriter/stub-query-rewriter.ts:1-15`, `packages/core/package.json:80-83` (`./query-rewriter` export).

#### Files to edit
```
packages/core/src/domain/web-search/stub-web-search.ts (NEW) — createStubWebSearch(opts) returning canned chunks
packages/core/src/domain/web-search/index.ts (NEW) — barrel: types + tavily + stub
packages/core/package.json — add "./web-search" export block (mirror ./query-rewriter)
packages/core/src/domain/web-search/stub-web-search.test.ts (NEW) — RED: stub returns configured chunks
```

#### Deep file dependency analysis
- `stub-web-search.ts` implements `WebSearch` returning a configurable array (default `[]`). `index.ts` re-exports. `package.json` export makes `@usetheo/rag/web-search` resolvable from the api package.

#### Deep Dives
- `createStubWebSearch(opts?: { chunks?: ScoredChunk[] }): WebSearch` — `search()` returns `opts.chunks ?? []`. Mirrors `createStubQueryRewriter`.
- Invariant: the `./web-search` export block must match the `./query-rewriter` shape exactly (types + default → `./src/domain/web-search/index.ts`).

#### Tasks
1. `createStubWebSearch`.
2. `index.ts` barrel.
3. `package.json` `./web-search` export.

#### TDD
```
RED:     stub_returns_configured_chunks() — createStubWebSearch({chunks:[c]}).search('q') resolves [c]
RED:     stub_defaults_to_empty() — createStubWebSearch().search('q') resolves []
GREEN:   implement stub + barrel + export
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- web-search/stub-web-search
```

#### Concurrency tests (only when applicable)

(none — single-threaded)


#### Acceptance Criteria
- [ ] `@usetheo/rag/web-search` resolves (subpath export present)
- [ ] Stub returns configured/empty chunks — asserted by `stub_returns_configured_chunks()`
- [ ] Pass: lint/typecheck clean — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings#### DoD
- [ ] Tests green; zero type/lint errors — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
- [ ] `pnpm --filter @usetheo/rag build` resolves the new subpath

### T1.4 — Wire the port + flag into the corpus-miss branch

#### Objective
Add `PipelineDeps.webSearch?` + `AnswerOptions.corrective_web_fallback?` and use them at `corrective-retrieve.ts:50-52`.

#### Why this step (action + reasoning)
1. **What this step does** — extends the two contracts (optional members) and replaces the corpus-miss return with the D3 logic.
2. **Why it is necessary now** — this is the integration point the whole milestone targets; per D3 it must fire only on true corpus-miss with the flag on and a port present.

#### Evidence
`packages/core/src/domain/pipeline/types.ts:37-58` (PipelineDeps) + `:104-118` (AnswerOptions); the branch at `packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts:48-52`; caller pass-through at `packages/core/src/domain/pipeline/answer.ts:46`.

#### Files to edit
```
packages/core/src/domain/pipeline/types.ts — add webSearch?: WebSearch to PipelineDeps; corrective_web_fallback?: boolean to AnswerOptions
packages/core/src/domain/pipeline/_internal/corrective-retrieve.ts — corpus-miss branch calls deps.webSearch.search when enabled
packages/core/src/domain/pipeline/_internal/corrective-retrieve.test.ts — RED: web fallback fires only on zero re-retrieve + flag + port; fail-soft
```

#### Deep file dependency analysis
- `types.ts`: adds optional members → backward-compatible (existing `app.ts` assembly + tests compile unchanged). Imports `WebSearch` from `../web-search/types.js`.
- `corrective-retrieve.ts`: today line 52 `return reRetrieved.length > 0 ? reRetrieved : chunks;`. New: when `reRetrieved` empty AND `opts.corrective_web_fallback === true` AND `deps.webSearch` present → `const web = await deps.webSearch.search(question, sig); return web.length > 0 ? web : chunks;`. Preserve the existing `mustPropagate` semantics (abort/RetrieverError/RerankerError still throw); the web call itself fail-softs inside the adapter (D4), so it needs no new propagation rule. Callers `answer.ts:46` / `answer-stream.ts` pass `opts` through unchanged.

#### Deep Dives
- Invariant preserved (Baseline): bounded — still exactly one re-retrieve; the web call is one additional bounded call ONLY on corpus-miss. Fail-soft posture unchanged (adapter returns `[]`; branch then returns original `chunks`).
- Edge cases: flag off → no web call (existing behavior); port absent → no web call; web returns `[]` → original `chunks` (never worse than today); `reRetrieved` non-empty → web never called.

#### Pseudo-code / Signatures
```pseudocode
# inside the !relevant block, after reRetrieved:
if reRetrieved.length > 0: return reRetrieved
if opts.corrective_web_fallback === true && deps.webSearch:
   # EC-1: search with the ORIGINAL question, not the retrieval-tuned `rewritten`
   web = await deps.webSearch.search(question, opts.signal ? { signal: opts.signal } : {})
   if web.length > 0: return web
return chunks
```

#### Tasks
1. Extend `PipelineDeps` + `AnswerOptions`.
2. Implement the D3 branch logic.
3. Tests with a stub webSearch.

#### TDD
```
RED:     web_fallback_fires_on_corpus_miss() — grader=not-relevant, rewriter→q', re-retrieve→[], flag on, stub webSearch→[c] ⇒ returns [c]
RED:     web_fallback_off_by_default() — same but flag unset ⇒ returns original chunks (no web call)
RED:     web_fallback_skipped_without_port() — flag on but deps.webSearch undefined ⇒ original chunks
RED:     web_fallback_not_called_when_reretrieve_nonempty() — re-retrieve→[x] ⇒ returns [x]; stub webSearch NOT called
RED:     web_empty_returns_original_chunks() — web→[] ⇒ original chunks (never worse)
GREEN:   implement the branch + contract members
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- pipeline/corrective-retrieve
```

#### Concurrency tests (only when applicable)

Cancellation propagation test — `abort_propagates_into_web_fallback()`: pass an aborting signal; the cancellation propagates into the web fallback (stub webSearch receives the signal / the abort still rejects per existing mustPropagate) — assert no hang.


#### Acceptance Criteria
- [ ] Web fallback fires ONLY on (zero re-retrieve + flag on + port present) — asserted by `web_fallback_fires_on_corpus_miss()` + `web_fallback_off_by_default()`
- [ ] Default-off preserved; existing corrective tests still green — `pnpm -r test` exit 0
- [ ] Pass: coverage ≥ 90% on `corrective-retrieve.ts` (critical paths 100%)

#### DoD
- [ ] `pnpm --filter @usetheo/rag test` green (incl. existing corrective suite)
- [ ] Zero type/lint errors — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
---

## Phase 2: API — env selection + flag flow

**Objective:** select the Tavily adapter from env, inject it into the pipeline deps, and thread the `corrective_web_fallback` flag from the HTTP request to `AnswerOptions`.

### T2.1 — `selectWebSearch({env})` provider

#### Objective
Return a Tavily `WebSearch` when `THEORAG_TAVILY_API_KEY` is set, else `undefined` (fail-closed).

#### Why this step (action + reasoning)
1. **What this step does** — creates `providers/web-search-selection.ts` mirroring `query-rewriter-selection.ts`.
2. **Why it is necessary now** — the composition root (T2.2) needs an env-driven selector so the port is present only when configured (D5).

#### Evidence
`packages/api/src/server/providers/query-rewriter-selection.ts:24-26` (optional-return selector), `packages/api/src/server/providers/grader-selection.ts:27` (same pattern), `packages/api/src/server/providers/analytics-selection.ts:33` (env gating).

#### Files to edit
```
packages/api/src/server/providers/web-search-selection.ts (NEW) — selectWebSearch({env}): WebSearch | undefined
packages/api/src/server/providers/web-search-selection.test.ts (NEW) — RED: key set→adapter; unset→undefined
```

#### Deep file dependency analysis
- Imports `createTavilyWebSearch` from `@usetheo/rag/web-search` (T1.3) + `WebSearch` type. Downstream: `app.ts` (T2.2).

#### Deep Dives
- `selectWebSearch(opts: { env?: NodeJS.ProcessEnv }): WebSearch | undefined` — reads `env.THEORAG_TAVILY_API_KEY`; if truthy → `createTavilyWebSearch({ apiKey, baseUrl: env.THEORAG_TAVILY_BASE_URL ?? 'https://api.tavily.com' })`; else `undefined`.

#### Tasks
1. Implement selector.
2. Tests for key-set and key-unset.

#### TDD
```
RED:     returns_adapter_when_key_set() — env {THEORAG_TAVILY_API_KEY:'tvly-x'} ⇒ defined WebSearch
RED:     returns_undefined_when_key_unset() — env {} ⇒ undefined
GREEN:   implement web-search-selection.ts
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- providers/web-search-selection
```

#### Concurrency tests (only when applicable)

(none — single-threaded)


#### Acceptance Criteria
- [ ] Key set → adapter; unset → undefined (fail-closed, D5) — asserted by `returns_adapter_when_key_set()` + `returns_undefined_when_key_unset()`
- [ ] Pass: lint/typecheck clean — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings#### DoD
- [ ] Tests green; zero type/lint errors — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings### T2.2 — Inject into `buildPipelineDeps` + thread the flag through the handlers

#### Objective
Wire `selectWebSearch` into `app.ts` deps and parse + pass `corrective_web_fallback` in `answers.ts` + `answers-stream.ts`.

#### Why this step (action + reasoning)
1. **What this step does** — adds `webSearch: selectWebSearch({env})` to the assembled `PipelineDeps` and adds the flag to the request schema + OpenAPI + AnswerOptions mapping.
2. **Why it is necessary now** — this closes the HTTP→domain path so a real `POST /v1/answers { corrective_web_fallback: true }` reaches the branch.

#### Evidence
`packages/api/src/server/app.ts:286-327` (`buildPipelineDeps`, where grader/rewriter are injected at 318-321); `packages/api/src/server/handlers/answers.ts:66-70` (flag zod), `:118` (OpenAPI), `:187-188,210-211` (AnswerOptions mapping); `packages/api/src/server/handlers/answers-stream.ts` (mirror).

#### Files to edit
```
packages/api/src/server/app.ts — import + call selectWebSearch; add webSearch to the createAnswerPipeline deps
packages/api/src/server/handlers/answers.ts — add corrective_web_fallback to request zod (default false) + OpenAPI + AnswerOptions
packages/api/src/server/handlers/answers-stream.ts — same flag flow
packages/api/src/server/handlers/answers.test.ts — RED: flag reaches AnswerOptions; default false
packages/api/src/server/app.test.ts (or existing) — RED: deps include webSearch when key set
```

#### Deep file dependency analysis
- `app.ts`: `buildPipelineDeps` currently injects `grader`, `rewriter`; add `webSearch: selectWebSearch({ env })`. `createAnswerPipeline` deps gains the optional member (compiles when undefined).
- `answers.ts` / `answers-stream.ts`: add `corrective_web_fallback: z.boolean().default(false)` beside `corrective` (line 70), the OpenAPI field (line 118), and `corrective_web_fallback: req.corrective_web_fallback` in both AnswerOptions blocks (187-188 / 210-211 and the stream equivalents).

#### Deep Dives
- Invariant: default false → existing requests behave identically. When key unset, `webSearch` is undefined so even `corrective_web_fallback:true` no-ops (D5).
- The OpenAPI schema string (line 120 doc) gains a one-line note about the web-fallback behavior — including EC-4: `corrective_web_fallback` only takes effect when `corrective` is also `true` (it is the corpus-miss branch of the corrective flow; a no-op otherwise).

#### Tasks
1. `app.ts` injection.
2. `answers.ts` flag (zod + OpenAPI + mapping).
3. `answers-stream.ts` flag.

#### TDD
```
RED:     answers_flag_defaults_false() — POST without the flag ⇒ AnswerOptions.corrective_web_fallback === false
RED:     answers_flag_passes_through() — POST { corrective_web_fallback: true } ⇒ AnswerOptions carries true
RED:     deps_include_web_search_when_key_set() — buildPipelineDeps with THEORAG_TAVILY_API_KEY ⇒ deps.webSearch defined
GREEN:   wire app.ts + both handlers
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- handlers/answers app
```

#### Concurrency tests (only when applicable)

(none — single-threaded) — the handler is request-scoped, no shared mutable state


#### Acceptance Criteria
- [ ] Flag defaults false; passes through when true; SSE path mirrors — asserted by `answers_flag_defaults_false()` + `answers_flag_passes_through()`
- [ ] `webSearch` injected when key set
- [ ] Pass: coverage ≥ 90% on changed handler lines; lint/typecheck clean — `pnpm -r test --coverage` reports ≥ 90%#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] Zero type/lint errors; OpenAPI contract test green — `pnpm --filter @usetheo/rag-api test -- openapi` exit 0### T2.3 — Cache-key discrimination (EC-2) + runtime metric (wiring triad)

#### Objective
Add `corrective_web_fallback` to the answer-cache key so a flag-on request never reuses a flag-off answer, and record a `web_fallback_used` analytics metric so ops can see the feature fire.

#### Why this step (action + reasoning)
1. **What this step does** — extends `AnswerCacheKeyInput` + its canonical hash and every `answerCacheKey({...})` call site with the new flag; adds `web_fallback_used?: boolean` to `QueryEvent` and emits it.
2. **Why it is necessary now** — EC-2: without the cache-key change, a corpus-miss answer cached with the flag OFF is served for a flag-ON request (the feature silently no-ops on a cache hit). The analytics field is the **wiring-triad runtime metric** — observability that the branch actually fired in production, without which the feature is invisible when it breaks.

#### Evidence
`packages/core/src/domain/caches/answer-cache.ts:37-49` (`AnswerCacheKeyInput`, has `corrective?` not the new flag) + `:61-77` (canonical hash includes `corrective`); call sites `packages/api/src/server/handlers/answers.ts:179,239` (+ the semantic namespace `:247`); `packages/api/src/server/store/analytics-sink.ts:~20` (`QueryEvent.corrective?` — the pattern for the new boolean field). Edge-case report EC-2.

#### Files to edit
```
packages/core/src/domain/caches/answer-cache.ts — add corrective_web_fallback? to AnswerCacheKeyInput + the canonical hash
packages/api/src/server/handlers/answers.ts — pass corrective_web_fallback into every answerCacheKey({...}) (179, 239, semantic 247) + emit web_fallback_used in the analytics event
packages/api/src/server/handlers/answers-stream.ts — same cache-key + analytics flag if it caches/emits
packages/api/src/server/store/analytics-sink.ts — add web_fallback_used?: boolean to QueryEvent (privacy-clean boolean)
packages/core/src/domain/caches/answer-cache.test.ts — RED: key differs when the flag flips
packages/api/src/server/handlers/answers.test.ts — RED: analytics event carries web_fallback_used
```

#### Deep file dependency analysis
- `answer-cache.ts`: add `corrective_web_fallback?: boolean` to `AnswerCacheKeyInput` (line 49 area) + `corrective_web_fallback: input.corrective_web_fallback ?? null` to the `canonical` object (line 73 area). Backward-compatible (absent → null → unchanged key for existing callers). `RetrievalCacheKeyInput` (Omit self_check/corrective) is unaffected — the flag is answer-only.
- `answers.ts`: every `answerCacheKey({...})` gains `corrective_web_fallback: req.corrective_web_fallback`. The analytics event (where `corrective` is recorded) gains `web_fallback_used: <did the branch return web chunks?>`.
- `analytics-sink.ts`: `web_fallback_used?: boolean` — privacy-clean (boolean, no text), mirrors `corrective?`.

#### Deep Dives
- Invariant (EC-2): a param that changes the answer MUST enter the cache key or the cache serves a wrong-param answer. `corrective_web_fallback` changes the answer on corpus-miss → it MUST be in the key hash. Test proves `answerCacheKey({...flag:false}).key !== answerCacheKey({...flag:true}).key`.
- Runtime metric: `web_fallback_used=true` only when the branch actually returned ≥1 web chunk (not merely when the flag was on). This lets ops answer "how often does the corpus genuinely miss AND the web save it?" — the observability pillar of the wiring triad.
- Privacy invariant preserved: the new field is a boolean; no query/answer text (analytics-sink.ts privacy invariant).

#### Pseudo-code / Signatures
```pseudocode
# answer-cache.ts canonical:
corrective_web_fallback: input.corrective_web_fallback ?? null,
# answers.ts analytics emit:
web_fallback_used: usedWebFallback,   # true iff the corrective branch returned web chunks
```

#### Tasks
1. Extend `AnswerCacheKeyInput` + canonical hash.
2. Thread the flag into all `answerCacheKey` call sites.
3. Add `web_fallback_used` to `QueryEvent` + emit it.

#### TDD
```
RED:     cache_key_differs_when_web_fallback_flips() — answerCacheKey same input, flag false vs true ⇒ different key
RED:     cache_key_stable_when_flag_absent() — omitting the flag ⇒ same key as before (backward-compat)
RED:     analytics_records_web_fallback_used() — a corpus-miss answer with web chunks ⇒ QueryEvent.web_fallback_used === true
RED:     analytics_web_fallback_false_when_no_web() — corpus hit ⇒ web_fallback_used falsy
GREEN:   implement cache-key + analytics field
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- caches/answer-cache && pnpm --filter @usetheo/rag-api test -- handlers/answers
```

#### Concurrency tests (only when applicable)

(none — single-threaded)


#### Acceptance Criteria
- [ ] Cache key differs when the flag flips; stable when the flag is absent (EC-2 fixed) — `answerCacheKey({...flag:false}).key !== answerCacheKey({...flag:true}).key`
- [ ] `QueryEvent.web_fallback_used` emitted; privacy invariant preserved (boolean only)
- [ ] Pass: lint/typecheck clean — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings#### DoD
- [ ] Tests green (`answer-cache` + `answers` handler)
- [ ] Zero type/lint errors — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
- [ ] **Runtime-metric proof** — `web_fallback_used=true` observed in the integration test that drives a corpus-miss with the flag on

---

## Phase 3: Eval — corpus-miss grounded-answer delta (the Goal metric)

**Objective:** prove the web fallback improves grounded-answer rate on corpus-miss questions (M3 DoD).

### T3.1 — Corpus-miss eval (flag ON vs OFF)

#### Objective
Add an M2-harness eval over corpus-miss questions asserting grounded-answer rate ON > OFF.

#### Why this step (action + reasoning)
1. **What this step does** — a deterministic eval using a stub retriever (empty corpus) + a stub webSearch (canned relevant chunks) + a stub grader, comparing the grounded-answer outcome with the flag on vs off.
2. **Why it is necessary now** — it IS the Goal's named metric; without it the milestone cannot claim "web fallback improves grounded-answer rate".

#### Evidence
`packages/core/src/domain/eval/evaluator.ts` + `metrics.ts` (the M2 harness); the blueprint's "Recommendations for the project" section item 6 (measure grounded-answer rate on corpus-miss with the flag on vs off).

#### Files to edit
```
packages/core/src/domain/eval/web-fallback.eval.test.ts (NEW) — deterministic ON-vs-OFF corpus-miss eval
```

#### Deep file dependency analysis
- Uses `createStubWebSearch` (T1.3) + a stub retriever returning `[]` + a stub grader (relevance=false forcing the corpus-miss path) + a stub llmProvider. No live I/O — deterministic.

#### Deep Dives
- Scenario: N corpus-miss questions. OFF run → answers ungrounded/empty (no chunks). ON run → stub webSearch supplies relevant chunks → grounded answers. Assert `groundedRate(ON) > groundedRate(OFF)` and `groundedRate(ON) >= threshold` (e.g. all N grounded given the canned relevant web chunks).
- Determinism: injected clock/stubs only; no randomness (`.claude/rules/testing.md` — inject stubs, no time/RNG).

#### Tasks
1. Build the fixture (corpus-miss questions + canned web chunks).
2. Run the pipeline ON and OFF; compute grounded rate via the eval metrics.
3. Assert ON > OFF.

#### TDD
```
RED:     web_fallback_improves_grounded_rate_on_corpus_miss() — groundedRate(ON) > groundedRate(OFF)
GREEN:   the ON path is already implemented (Phase 1); this test wires the eval fixture
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- eval/web-fallback
```

#### Concurrency tests (only when applicable)

(none — single-threaded)


#### Acceptance Criteria
- [ ] `groundedRate(ON) > groundedRate(OFF)` asserted deterministically
- [ ] No live network / no randomness — asserted via injected stubs; `grep -L "Math.random\|Date.now" web-fallback.eval.test.ts`#### DoD
- [ ] Eval test green — `pnpm --filter @usetheo/rag test -- eval/web-fallback`
- [ ] Zero type/lint errors — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
---

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `zod` | (declared) | npm | Response-schema validation for the Tavily body (already a core dep) |
| `@paralleldrive/cuid2` | (declared) | npm | `chk_` id generation for web ScoredChunks (already a core dep via `contract/_shared/id.ts`) |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | Evaluated: `@tavily/core` (rejected — a maintained dep + CVE surface for a single POST endpoint), `axios` (rejected — redundant, `fetch` is native) | Native `fetch` (Node ≥20 per `packages/core/package.json` engines) covers the single Tavily endpoint — ZERO new runtime dependency (D2, Unbreakable Rule 9) |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

> **`/deps-audit` note:** this plan introduces **no new runtime dependency** — the Tavily call uses native `fetch`. The M3 DoD "`/deps-audit` PASS — no critical CVE" is satisfied trivially (no dep to audit). This is a conscious, documented deviation from the ROADMAP M3 line that anticipated "the only new dep" — Rule 9 supersedes that anticipation (D2).

## Coverage Matrix

| # | Gap / Requirement (M3 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `/deps-audit` PASS on the web-search dependency — no critical CVE | T1.2 (D2) | Native `fetch`, ZERO new runtime dep → no CVE surface; `/deps-audit` reports no new dep |
| 2 | `WebSearch` port (DIP) behind `corrective_web_fallback` flag + `THEORAG_TAVILY_API_KEY`, off by default | T1.1, T1.4, T2.1, T2.2 (D1, D5) | Port + optional dep + flag default-false + env-gated selector |
| 3 | Failure scenarios covered (timeout / 5xx / rate-limit) | T1.2 (D4) + `## Failure scenarios` | Adapter fail-soft to `[]` on each mode, tested |
| 4 | M2 eval shows web fallback improves grounded-answer rate on corpus-miss | T3.1 | Deterministic ON-vs-OFF grounded-rate assertion |
| 5 | `pnpm -r test`/`typecheck`/`lint` green; CHANGELOG; `/review` READY_TO_MERGE | T1.1, T1.2, T1.3, T1.4, T2.1, T2.2, T2.3, T3.1 (each DoD gates test/typecheck/lint) + Final Phase | Every task's DoD runs the validation chain; the Final Phase runs the full `pnpm -r` chain; CHANGELOG in Global DoD |
| 6 | Web results become citable answer sources | T1.2 (D6) | Each result → ScoredChunk with `document_name=url`, `metadata.source='web'` |
| 7 | Cache correctness — flag-on request must not reuse a flag-off answer (EC-2) | T2.3 | `corrective_web_fallback` added to `AnswerCacheKeyInput` + hash + all call sites |
| 8 | Observability — the branch is visible in production (wiring triad) | T2.3 | `web_fallback_used` boolean in `QueryEvent`, emitted on corpus-miss web hits |

**Coverage: 8/8 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `.claude/rules/architecture.md`) — every changed file ≤ 500 lines
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved — new `PipelineDeps`/`AnswerOptions` members are optional; default-false flag
- [ ] Plan-specific: NO new runtime dependency added to `packages/core/package.json` (D2); `THEORAG_TAVILY_API_KEY` documented
- [ ] **Runtime-metric proof** — the corpus-miss eval (T3.1) observes grounded-rate(ON) > grounded-rate(OFF) in an integration-style run, not just compilation
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND merge, move this plan to `knowledge-base/plans/completed/`

## Failure scenarios (external I/O — Tavily HTTP)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `tavily:search` (HTTP) | 5xx (503) | `fetchImpl` stub returns `{ok:false,status:503}` | adapter returns `[]`; corrective returns original chunks; warn logged |
| `tavily:search` (HTTP) | rate-limit (429) | stub returns `{ok:false,status:429}` | adapter returns `[]`; fail-soft to corpus |
| `tavily:search` (HTTP) | timeout / hang | stub never resolves + `timeoutMs` short OR pre-aborted signal | adapter returns `[]` (AbortSignal fires); no hang |
| `tavily:search` (HTTP) | malformed / non-JSON body | stub returns `{}` (no `results`) | Zod safeParse fails → `[]` |
| `tavily:search` (HTTP) | empty results | stub returns `{results:[]}` | `[]` → corrective keeps original chunks |
| `tavily:search` (config) | missing `THEORAG_TAVILY_API_KEY` | `selectWebSearch({env:{}})` | returns `undefined`; branch no-ops to corpus (fail-closed) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate the full flow in a real workload — a `POST /v1/answers { corrective_web_fallback: true }` on a corpus-miss reaches the web branch and returns grounded, web-sourced citations; every failure mode degrades to corpus.

### Execution
```
pnpm -r test          # unit + integration (incl. corrective + handlers + eval)
pnpm -r typecheck     # zero type errors
pnpm -r lint          # zero lint warnings
```
Failure/chaos pass (the `## Failure scenarios` rows):
```
pnpm --filter @usetheo/rag test -- web-search/tavily-web-search   # exercises 5xx/429/timeout/bad-json/empty/pre-abort
```

### Acceptance Criteria
- [ ] All suites green (unit + integration) — `pnpm -r test` exit 0
- [ ] Coverage ≥ 90% on changed files (critical paths: 100%) — `pnpm -r test --coverage` reports ≥ 90%
- [ ] Zero type errors / lint warnings — `pnpm -r typecheck && pnpm -r lint` exit 0, zero warnings
- [ ] Runtime-metric proof — T3.1 grounded-rate(ON) > grounded-rate(OFF) — `pnpm --filter @usetheo/rag test -- eval/web-fallback` asserts grounded(ON) > grounded(OFF)
- [ ] Failure scenarios green — every row exercised and the expected fail-soft observed — `pnpm --filter @usetheo/rag test -- web-search/tavily-web-search` exercises every row### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures.
3. Re-run the chain.
4. Log pre-existing issues in the PR without blocking.
