---
slug: v9-m2-graphrag-excision
milestone_id: M2
roadmap: ROADMAP-v9.md
created_at: 2026-07-26
goal: Remove the graph and global retrieval strategies and every module reachable only from them, so a client sending strategy 'graph' receives a typed validation error naming the removal instead of a silent fallback to vector.
---

# Plan: Excise the GraphRAG retrieval substrate — keep everything the wiki still uses

> **Gate status:** `/plan-confidence` → **`SHIPPABLE_WITH_CAVEATS` (89)**, weighted_avg 100.0 —
> `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-plan-confidence-2026-07-26.json`. Coverage Matrix
> 26/26 (100%), 81/81 citations resolve, 7/7 ADRs carry alternatives, 77 acceptance criteria at 0.974
> executable, zero prose smells. The single cap is `symbol_fab_unverifiable_typescript` — the `/code-quality`
> D2 detector was unable to verify TypeScript symbol resolution in this environment, so it returned
> `PASS_WITH_CAVEATS` (89) rather than `PASS`. The unverifiability is a **toolchain gap in the auditor, not a
> defect in this plan**, and it is the same cap every TypeScript plan in this repo currently inherits. `/deps-audit` →
> `PASS_WITH_CAVEATS` (89), no hard cap.
>
> **Version 1.1** (2026-07-26 — absorbs the eight MUST-FIX items from
> `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-plan-edge-cases-2026-07-26.md`, woven into the
> tasks that own them rather than appended. Two were structural: EC-1 and EC-2 showed the v1.0 ordering
> left five of eleven tasks uncommittable, because a barrel or an eval file kept importing a symbol its
> deleting task had already removed — so barrel narrowing moved **into** each deleting task and the v8
> eval family moved into T1.2. Two more, EC-5 and EC-9, were assertions incapable of failing: a pnpm
> lockfile regex that cannot match a `name@version` key, and a document-splitting guard that scans an
> empty set when its heading is reworded. The remaining four (EC-3, EC-4, EC-6, EC-7, EC-8) added a
> pre-flight step, a security grep, an importer sweep and one decided sentence in ADR D6. The seven advisory-test items are folded into the TDD blocks of their owning tasks.)
>
> **Version 1.0** (2026-07-26) — ROADMAP-v9 M2 removes the two retrieval strategies (`graph`, `global`)
> that are a silent no-op today, plus every module reachable only from them, and records the reversal in
> ADR 0009, which supersedes ADR 0006 on **carrying-cost** grounds. The excision is deliberately smaller
> than the milestone's original Definition of Done, because three measurements taken during
> `/discover` and re-verified line-by-line while writing this plan showed the original scope would have
> deleted **live product**: `domain/rerankers` powers the shipped `rerank=true` parameter on three public
> endpoints and never touches a strategy; `domain/extraction`'s heuristic extractor is called by the OKF
> wiki materialization handler; and `domain/graph-store` is written by the always-on wiki link-graph
> stage. The expected outcome is a public retrieval contract with exactly three honest values, ~2,100 LOC
> of unreachable code gone, three runtime dependencies gone, nine environment flags gone, and a decision
> record that says plainly which measurement is being declined rather than claiming one that was never
> taken.

## Goal

> "Enable a theo-rag API client to stop receiving a **silently degraded** retrieval, by removing the
> `graph` and `global` strategies so that a request carrying `strategy:'graph'` is rejected with a typed
> 422 whose message names the removal, measured by
> `packages/api/tests/contract/graphrag-excision.contract.test.ts` passing all of its assertions."

## Context

Two of theo-rag's five public retrieval strategies do nothing useful and nobody can tell. Today
`strategy:'graph'` and `strategy:'global'` reach `graphWithVectorFallback`
(`packages/api/src/server/providers/retriever-selection.ts:75-99`), which catches an empty result or a
`RetrieverError` and silently re-issues the query as `strategy:'vector'`. Because the substrate that
would make those strategies non-empty is gated behind `THEORAG_GRAPH_EXTRACTION`
(`packages/api/src/worker.ts:828`) and that flag is set in **zero deployments and zero CI jobs**
(`ROADMAP-v9.md:199`), the fallback is the only path that ever executes. The public contract advertises
five strategies; three of them work.

ROADMAP-v9 is a remediation roadmap: it pays measured debt rather than adding capability
(`ROADMAP-v9.md:22-24`). Its § "Por que v9, por que agora" item 5 names this defect precisely — *"O
codebase sabe somar e nunca demonstrou que sabe subtrair … Duas das cinco estratégias públicas de
retrieval são no-op silencioso"* (`ROADMAP-v9.md:44-46`). M2 is the subtraction.

The reversal is not free of history. ADR 0006 recorded **CONDITIONAL GO** on GraphRAG twelve days ago
(`.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:69`), and its revisability clause
fires only *"if M8's answer-quality measurement at scale CONTRADICTS the proxy"* (`:123-125`). **M8 did
not contradict.** It returned `NORTH_STAR_INCONCLUSIVE` and named a definitive answer-quality-at-scale
eval as the v9 follow-up (`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3,17`) — the very
measurement this milestone deletes the substrate instead of running. The superseding ADR therefore
argues carrying cost and records that eval as **declined**, never as completed
(`Blueprint §"D3 — The superseding ADR's basis is carrying cost, NOT falsification"`).

The scope in this plan is **smaller than the roadmap's amended DoD list** in three places, each backed by
a measurement recorded in `## Baseline Context` and decided in `## ADRs` D5, D6 and D7. Every reduction
protects live product; none is a convenience.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/contract/retrieval/strategy.ts` | 9 | `2b238e15` (2026-07-12) | The single source-of-truth `z.enum` for the public retrieval strategy | `RetrievalStrategySchema` and `RetrievalStrategy` MUST stay exported under the same names; `retrieve-params.ts:37` and `create-answer-params.ts:21` default to `'vector'` and must keep parsing |
| `packages/core/src/contract/retrieval/strategy.test.ts` | 30 | `2b238e15` (2026-07-12) | Asserts the enum accepts `'graph'` and that `options` sorted equals the 5-member list | Rewritten to assert the inverse |
| `packages/api/src/server/handlers/retrievals.ts` | 331 | `fe8c5819` (2026-07-26) | `POST /v1/retrievals`; hand-duplicated OpenAPI enum at `:134`; router intercept | The `rerank` / `rerank_top_n` path (`:297-303`) MUST keep working — it is strategy-agnostic |
| `packages/api/src/server/handlers/answers.ts` | 430 | `fe8c5819` (2026-07-26) | `POST /v1/answers`; hand-duplicated OpenAPI enum at `:150`; router intercept at `:203` | Answer-cache key derivation MUST stay stable for the surviving strategies |
| `packages/api/src/server/handlers/answers-stream.ts` | 350 | `fe8c5819` (2026-07-26) | `POST /v1/answers/stream`; hand-duplicated OpenAPI enum at `:93`; `RerankerError` import `:30` | SSE framing and the `rerank_infra_error` event MUST be untouched |
| `packages/mcp/src/tools.ts` | 275 | `8eb181cc` (2026-07-25) | MCP `retrieve` (`:125`) and `ask` (`:151`) tools each declare their own `z.enum` | Tool names + all other params unchanged |
| `packages/sdk/src/types.ts` | 166 | `2b238e15` (2026-07-12) | Hand-written TS union at `:29`, NOT imported from core | Every other exported type unchanged |
| `packages/api/src/server/providers/retriever-selection.ts` | 165 | `4825a3ea` (2026-07-13) | Dispatches `retrieve()` by strategy; wraps graph/global in `graphWithVectorFallback` (`:75-99`); branches at `:149,152` | `createDispatchingRetriever` MUST keep its name, its `overrides` test seam, and `dispose()` forwarding |
| `packages/api/src/server/providers/query-router.ts` | 103 | `4825a3ea` (2026-07-13) | v7-M0/M5 router intercept + the `router` response trace | (file removed — see D7) |
| `packages/api/src/server/providers/query-classifier-selection.ts` | 41 | `4825a3ea` (2026-07-13) | Resolves the classifier behind `THEORAG_QUERY_ROUTER` | (file removed — see D7) |
| `packages/core/src/domain/query-classifier/` (8 files) | 387 | `2d540357` (2026-07-14) | v7-M0/M1/M2 query router; `router-policy.ts:17-20` maps 2 of 3 classes to `global`/`graph` | (directory removed — see D7) |
| `packages/core/src/domain/retrievers/graph-retriever.ts` | 147 | `5331bf2b` (2026-07-16) | The `graph` strategy: entity-anchored traversal, raw SQL at `:79,89,98` | (file removed) |
| `packages/core/src/domain/retrievers/global-retriever.ts` | 163 | `2d540357` (2026-07-14) | The `global` strategy: cosine over community reports, raw SQL at `:77` | (file removed) |
| `packages/core/src/domain/retrievers/index.ts` | 36 | `76707539` (2026-07-13) | Barrel; re-exports both doomed retrievers at `:22-23` | Every other export (`vector`, `keyword`, `hybrid`, `composeFilter`, `ParamBuilder`) unchanged |
| `packages/core/src/domain/extraction/graph-extractor.ts` | 204 | `5331bf2b` (2026-07-16) | Heuristic extractor + the `Extraction` / `ExtractedEntity` / `ExtractedEdge` types | **KEPT** — `createHeuristicExtractor()` is called live at `packages/api/src/server/handlers/documents.ts:240`; `Extraction` is the parameter type of `buildOkfWikiPages` (`wiki/okf-producer.ts:56`) |
| `packages/core/src/domain/extraction/llm-graph-extractor.ts` | 138 | `20b17d96` (2026-07-17) | LLM extractor; only caller `packages/api/src/worker.ts:867` under `THEORAG_GRAPH_EXTRACTION_LLM` | (file removed) |
| `packages/core/src/domain/extraction/llm-entity-extractor.ts` | 151 | `20b17d96` (2026-07-17) | LLM entity-only extractor; no importer outside its own directory | (file removed) |
| `packages/core/src/domain/extraction/select-extractor.ts` | 48 | `20b17d96` (2026-07-17) | v7-M6 per-collection extractor selection; **zero production callers** | (file removed) |
| `packages/core/src/domain/extraction/index.ts` | 30 | `20b17d96` (2026-07-17) | Barrel exporting all four extractor modules | Narrowed to the heuristic + its types |
| `packages/core/src/domain/graph-store/graph-store.ts` | 321 | `d1f03945` (2026-07-25) | `GraphStore` port + pg impl; `upsertEntities:84`, `upsertEdges:86`, `countByWorkspace:88`, `listGraph:94`, `getCachedExtraction:96`, `putCachedExtraction:98` | **KEPT** — `upsertEntities`/`upsertEdges` are the wiki's write path (`wiki-link-stage.ts:67,87`); `listGraph` backs `GET /v1/collections/{id}/graph` (`handlers/graph.ts:100`) |
| `packages/core/src/domain/graph-store/community-store.ts` | 425 | `8d9b9551` (2026-07-16) | `CommunityStore` port + pg impl over `graph_communities*` | (file removed — no surviving producer) |
| `packages/core/src/domain/graph-store/community-detection.ts` | 156 | `2d540357` (2026-07-14) | Louvain clustering; sole importer of `graphology`, `graphology-communities-louvain`, `seedrandom` at `:15-18` | (file removed) |
| `packages/core/src/domain/graph-store/community-report.ts` | 142 | `8d9b9551` (2026-07-16) | Community-report prompt/parse/sha helpers | (file removed) |
| `packages/core/src/domain/graph-store/index.ts` | 40 | `8d9b9551` (2026-07-16) | Barrel re-exporting all four graph-store modules | Narrowed to `graph-store.ts` only |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | 148 | `20b17d96` (2026-07-17) | GraphRAG extraction stage; gated at `worker-stage-executor.ts:324-329` | (file removed) |
| `packages/core/src/domain/pipeline/stages/communities-stage.ts` | 76 | `2d540357` (2026-07-14) | Community detection stage; gated at `worker-stage-executor.ts:363` | (file removed) |
| `packages/core/src/domain/pipeline/stages/community-reports-stage.ts` | 134 | `8d9b9551` (2026-07-16) | LLM community reports; gated at `worker-stage-executor.ts:378-383` | (file removed) |
| `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts` | 91 | `d1f03945` (2026-07-25) | Always-on wiki link-graph feed | **UNTOUCHED** — `:67,87` call `upsertEntities`/`upsertEdges` |
| `packages/core/src/domain/pipeline/stages/types.ts` | 95 | `20b17d96` (2026-07-17) | Stage result types incl. `ExtractResult` | `ExtractResult` removed; `ParsedDoc`/`ChunkedDoc`/`EmbeddedDoc`/`StoreResult`/`TokenBucket` unchanged |
| `packages/core/src/domain/pipeline/index.ts` | 135 | `20b17d96` (2026-07-17) | Public `@usetheo/rag/pipeline` barrel; graph exports at `:102-113,117,119-127` | `createGraphStore` / `GraphStore` (`:117`) and the whole wiki block (`:92`) MUST survive |
| `packages/core/src/domain/pipeline/types.ts` | 95 | `20b17d96` (2026-07-17) | `PipelineDeps`: `extractor?:48`, `graphStore?:50`, `graphExtraction?:52`, `reranker?:55` | `reranker` (`:55`) MUST survive — reranking is strategy-agnostic |
| `packages/core/src/domain/pipeline/ingest.ts` | 214 | `20b17d96` (2026-07-17) | Library ingest path; gated extract call at `:131-133` | Non-graph stages unchanged |
| `packages/api/src/server/handlers/graph.ts` | 145 | `8d9b9551` (2026-07-16) | THREE routes: `/graph` (`:52-68,95-110`), `/communities` (`:69-85,112-124`), `/communities/{key}/report` (`:129-144`, no OpenAPI def) | `/graph` **KEPT** (D6); the two community routes removed |
| `packages/api/src/server/handlers/graph.test.ts` | 120 | `8d9b9551` (2026-07-16) | Stubs the full `GraphStore` + `CommunityStore` ports | Rewritten against the narrowed port |
| `packages/api/src/server/app.ts` | 725 | `fe8c5819` (2026-07-26) | Composition root; graph routes mounted `:707-712`; classifier wired `:643-696`; `Reranker` import `:33` | `registerGraphRoutes` still mounted for `/graph`; `selectReranker` (`:75`) untouched |
| `packages/api/src/worker.ts` | 1159 | `d1f03945` (2026-07-25) | Worker composition root; 7 `THEORAG_GRAPH_*` flags at `:828,837,838,842,846,849-850,854`; `createGraphStore(pool)` wired unconditionally at `:882` | `createGraphStore(pool)` at `:882` MUST stay unconditional — the wiki stage depends on it |
| `packages/api/src/worker-stage-executor.ts` | 434 | `d1f03945` (2026-07-25) | Runs the stages; wiki stage `:306-319` **ungated**, extract `:324-341`, communities `:363-371`, reports `:378-393` | The wiki block (`:306-319`) MUST remain byte-equivalent in behavior |
| `packages/api/src/graph-token-cap.ts` | 43 | `0c72f725` (2026-07-14) | Hosts `isEnvFlagTrue:15-17`, `parseTokenCap:19-27`, `parseBatchSize:37-43` (`THEORAG_INGEST_BATCH_SIZE`) | `isEnvFlagTrue` and `parseBatchSize` have non-graph callers and MUST survive; only `parseTokenCap` goes |
| `packages/core/package.json` | 219 | `ba0a8933` (2026-07-26) | Manifest; `./query-classifier` subpath `:96-99`; deps `graphology:166`, `graphology-communities-louvain:167`, `seedrandom:174`, `@types/seedrandom:184` | `./rerankers` (`:88-91`) and `./pipeline` (`:116-119`) subpaths MUST survive |
| `pnpm-lock.yaml` | (generated) | — | Lockfile; `minimumReleaseAge`/`trustPolicy` set in `pnpm-workspace.yaml:8,10` | Must be re-locked in the same commit as the manifest edit |
| `CHANGELOG.md` | 1000+ | `fe8c5819` (2026-07-26) | Keep-a-Changelog public contract | `[Unreleased] § Removed` gains the entry (Unbreakable Rule 6) |
| `.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` (NEW) | 0 | — | (file to be created) | — |
| `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` | 133 | `2b238e15` (2026-07-12) | The CONDITIONAL GO record | Body text NOT rewritten; only the `**Status:**` line gains `Superseded by 0009` |
| `packages/api/tests/contract/graphrag-excision.contract.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/tests/contract/router-observability.contract.test.ts` | 430 | `2d540357` (2026-07-14) | Asserts the `router` trace at `:131,158,175,195,218,264,383,416` | (file removed with the router) |
| `packages/core/eval/router-retriever.ts` | 70 | `2d540357` (2026-07-14) | Eval router retriever; `:51` picks `global`/`vector` | (file removed) |
| `packages/api/dogfood/scenarios/s015-graph-strategy/` | — | `5331bf2b` (2026-07-16) | Live graph-strategy scenario | (directory removed) |
| `packages/api/dogfood/scenarios/s016-answers-strategy/` | — | `5331bf2b` (2026-07-16) | Live answers-strategy scenario | (directory removed) |
| `packages/api/dogfood/scenarios/s017-global-sensemaking/` | — | `2d540357` (2026-07-14) | Live global scenario | (directory removed) |
| `packages/api/dogfood/scenarios/s018-real-global-sensemaking/` | — | `2d540357` (2026-07-14) | Live LLM-extractor global scenario | (directory removed) |
| `packages/api/dogfood/scenarios/s019-router-observability/` | — | `2d540357` (2026-07-14) | Live router-trace scenario | (directory removed) |
| `packages/api/dogfood/scenarios/s021-scale-observability/` | — | `d1f03945` (2026-07-25) | Live scale-observability scenario; asserts global posture at `:148,159,167` | (directory removed) |
| `packages/api/dogfood/runner.ts` | 400+ | `d1f03945` (2026-07-25) | Discovers `scenarios/s*/scenario.ts`; reads graph flags at `:286,289,292` | Glob discovery unchanged; flag reads removed |

### Current callers / dependents

- **Symbol:** `RetrievalStrategySchema` / `RetrievalStrategy` in `packages/core/src/contract/retrieval/strategy.ts:8`
  - **Callers (production):** `packages/core/src/contract/retrieval/retrieve-params.ts:37`, `packages/core/src/contract/answer/create-answer-params.ts:21`, `packages/api/src/server/providers/retriever-selection.ts:18,110`, `packages/core/src/domain/query-classifier/router-policy.ts:12,16`, `packages/api/src/server/providers/query-router.ts:15,21`
  - **Hand-duplicated literals (NOT importers):** `packages/api/src/server/handlers/retrievals.ts:134`, `packages/api/src/server/handlers/answers.ts:150`, `packages/api/src/server/handlers/answers-stream.ts:93`, `packages/mcp/src/tools.ts:125`, `packages/mcp/src/tools.ts:151`, `packages/sdk/src/types.ts:29`
  - **Callers (tests):** `packages/core/src/contract/retrieval/strategy.test.ts:11,29`, `packages/api/src/server/handlers/retrievals-strategy.test.ts:11,16,27`, `packages/api/src/server/handlers/answers-strategy.test.ts:14,19,31,45,54,62`, `packages/api/src/server/handlers/answers-stream-strategy.test.ts:56,58,67,77`
  - **External (public API consumed by other repos):** the HTTP surface is edge-exposed at `/v1/rag/*` (`CLAUDE.md § Edge integration status`). The npm channel is **provably empty** — `@usetheo/rag`, `@usetheo/rag-api`, `@usetheo/rag-mcp`, `@usetheo/rag-sdk` all return HTTP 404 on the registry and sit at `0.0.0-rc.0` (`Blueprint §"Measured blast radius"`).

- **Symbol:** `createGraphStore` / `GraphStore` in `packages/core/src/domain/graph-store/graph-store.ts:103,82`
  - **Callers (production):** `packages/api/src/worker.ts:882` (unconditional), `packages/api/src/server/app.ts:709`, `packages/core/src/domain/pipeline/index.ts:117` (re-export), `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:19,67,87`, `packages/core/src/domain/pipeline/stages/extract-stage.ts:76,103`, `packages/api/src/server/handlers/graph.ts:14,88,99`
  - **Callers (tests):** `packages/core/src/domain/pipeline/stages/wiki-link-stage.test.ts:22-25`, `packages/core/src/domain/pipeline/stages/extract-stage.test.ts:37,40,43,116,119,122,158,161,164`, `packages/api/src/server/handlers/graph.test.ts:23-25`
  - **External:** exposed as a type only through the `@usetheo/rag/pipeline` subpath.

- **Symbol:** `createHeuristicExtractor` in `packages/core/src/domain/extraction/graph-extractor.ts`
  - **Callers (production):** `packages/api/src/server/handlers/documents.ts:32,240` (**OKF wiki materialization — live product**), `packages/api/src/worker.ts:48,886` (GraphRAG path — dies)
  - **External:** re-exported from `@usetheo/rag/pipeline` at `packages/core/src/domain/pipeline/index.ts:121`.

- **Symbol:** `Extraction` in `packages/core/src/domain/extraction/graph-extractor.ts:32`
  - **Callers (production):** `packages/core/src/domain/wiki/okf-producer.ts:20,56` (`buildOkfWikiPages(extraction: Extraction, …)`), reached from `packages/api/src/server/handlers/documents.ts:29,241`
  - **This is why `domain/extraction` cannot be deleted wholesale.**

- **Symbol:** `Reranker` / `RerankerError` in `packages/core/src/domain/rerankers/`
  - **Callers (production):** `packages/api/src/server/app.ts:33,75,380-384,416,423,665-669`, `packages/api/src/server/providers/reranker-selection.ts:19-20`, `packages/api/src/server/handlers/_internal/helpers.ts:9,147-152`, `packages/api/src/server/handlers/retrievals.ts:48,297-303`, `packages/api/src/server/handlers/answers-stream.ts:30,144`, `packages/core/src/domain/pipeline/types.ts:27,55`, `packages/core/src/domain/pipeline/query.ts:50-53`
  - **Verdict: untouched by this plan.** `retrievals.ts:298` states in-code that reranking *"Composes with any strategy"*, and `retriever-selection.ts` contains no reranking code at all.

- **Symbol:** `routerPolicy` in `packages/core/src/domain/query-classifier/router-policy.ts:23`
  - **Callers (production):** `packages/api/src/server/providers/query-router.ts:17,98`
  - **Callers (eval/tests):** `packages/core/eval/router-retriever.ts:51`, `packages/core/eval/run-v8-m1-hypothesis.ts:271`, `packages/core/eval/run-v8-m2-scale-law.ts:214`, `packages/core/src/domain/query-classifier/router-policy.test.ts:7-9`, `packages/core/tests/integration/eval/v8-m6-posture.integration.test.ts:89,117,118`

- **Symbol:** `CommunityStore` / `createCommunityStore` in `packages/core/src/domain/graph-store/community-store.ts:83,…`
  - **Callers (production):** `packages/api/src/server/app.ts:29,710`, `packages/api/src/server/handlers/graph.ts:14,89,115,133`, `packages/core/src/domain/pipeline/index.ts:119`, `packages/core/src/domain/pipeline/stages/communities-stage.ts`, `packages/core/src/domain/pipeline/stages/community-reports-stage.ts`
  - Every one of those callers is itself removed by this plan, which is why the module can go.

### Domain glossary

- **strategy** — the public `retrieval` selector on `POST /v1/retrievals`, `POST /v1/answers` and `POST /v1/answers/stream`. Currently `vector | keyword | hybrid | graph | global`; after this plan, `vector | keyword | hybrid`.
- **GraphRAG substrate** — the entity/edge extraction, Louvain community detection, community-report generation and the two retrievers that read them. Distinct from the graph **tables**, which the OKF wiki also writes to.
- **OKF wiki link-graph** — the always-on stage that parses a wiki page's `[[wikilinks]]` into `type='wiki_page'` nodes and `description='wiki_link'` edges in `graph_entities` / `graph_edges`. Zero LLM, ungated (`worker-stage-executor.ts:301-305`).
- **query router** — the v7-M0/M2 intercept that classifies a query and auto-selects a strategy when the caller omitted one. Enabled by `THEORAG_QUERY_ROUTER`.
- **fail-closed-to-vector** — the current `graphWithVectorFallback` behavior: an empty or failed graph/global retrieval silently re-runs as vector.
- **carrying cost** — the maintenance burden (flags, deps, LOC, tables, tests) an unexecuted capability imposes. The basis of ADR 0009, as distinct from falsification.
- **hand-duplicated enum site** — an `oz.enum([...])` / `z.enum([...])` literal written out for OpenAPI or MCP documentation instead of importing `RetrievalStrategySchema`. Six exist; each can drift independently.

### Architecture boundaries affected

Per `.claude/rules/architecture.md`:

- **§ 1 layering, interface → domain:** the excision *narrows* the interface layer's dependency on the domain. `packages/api/src/server/handlers/*` stop importing the graph/global retriever factories and the query classifier. Direction of crossing is unchanged (outer → inner); the surface shrinks.
- **§ 2 DIP, ports removed not inverted:** `CommunityStore` and `QueryClassifier` are domain-declared ports whose only adapters and only consumers are both deleted. Removing a port with zero surviving implementers is the inverse of the `§ 6` premature-abstraction anti-pattern, not a DIP violation.
- **§ 3 module cohesion:** `domain/graph-store` today answers two questions — "persist the entity graph" and "persist communities and their reports". After this plan it answers one. `domain/extraction` today answers "heuristic extraction" and "LLM extraction"; after this plan it answers one.
- **§ 6 leaky abstractions:** the wiki writing through a module named for a deleted feature, into tables named `graph_*`, is a residual leak this plan **does not close** — closing it requires the wiki-owned store the roadmap deferred (`ROADMAP-v9.md` M2 amendment item 1). Declared, not hidden (see `## Drawbacks & Risks` R1).
- **Public package surface:** `packages/core/package.json` loses the `./query-classifier` subpath export (`:96-99`). Losing that export is a published-surface removal and is the semver-major trigger this milestone declares (`ROADMAP-v9.md:87`).

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/v9-m2-graphrag-excision-blueprint.md`, verdict `SHIPPABLE_WITH_CAVEATS` (89.0), 29/29 citations verified. Consumed here: `Blueprint §"Coverage Corner 4 — Techniques"` (hard-remove vs keep-the-token), `Blueprint §"Coverage Corner 2 — Dependencies"` (the graphrag NetworkX counter-example), `Blueprint §"Coverage Corner 3 — Tools"` (rollback tooling), `Blueprint §"Measured blast radius"` (the enum site census and the npm 404 measurement), `Blueprint §"Recommendations"` items 2, 3, 5 and 6.
- **Internal blueprint (kept-surface evidence)** — `.claude/knowledge-base/discoveries/blueprints/r4-api-reranking-blueprint.md` documents the reranking feature this plan deliberately does **not** touch (D5).
- **Reference project — stripe-node** — `.claude/knowledge-base/references/stripe-node/CHANGELOG.md:547` removes named values from an enum with a `⚠` marker, per-value, in a major. The stripe-node entry is the closest peer analogue and the model for the `§ Removed` CHANGELOG entry (T3.3).
- **Reference project — openai-node** — `.claude/knowledge-base/references/openai-node/MIGRATION.md:446-474` pairs each removal with before/after code rather than a runtime shim. Adopted for the release note's shape.
- **Reference project — llama-index** — `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/indices/struct_store/pandas.py:10-22` keeps the symbol importable and raises with the replacement named. Its *message* discipline is adopted (T1.1); its *keep-the-token* mechanic is rejected in D1.
- **Reference project — graphrag** — `.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` claims a NetworkX removal that `.claude/knowledge-base/references/graphrag/packages/graphrag/pyproject.toml:48` still pins. The graphrag contradiction is the failure mode T3.2's acceptance criteria are written against.
- **Reference project — composio** — `.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:1-45` requires a `## Verification` section on every decision record. Adopted as ADR 0009's reopen condition (T0.1).
- **Reference project — nango** — `.claude/knowledge-base/references/nango/packages/database/lib/migrations/20240628193211_legacy_records_drop.cjs:14-16` records irreversibility *at the point of deletion* (`// there is no coming back from this`). Adopted in spirit: the deferred DROP is stated in ADR 0009 rather than implied.
- **Project rules** — `.claude/rules/parsimony-ladder.md` (rung 1: code that need not exist), `.claude/rules/testing.md` § 4.1 (a negative-case test asserts the specific typed error and message), `.claude/rules/error-handling.md` § 2 (typed errors, never a magic-value fallback), `.claude/rules/architecture.md` § 3 and § 6, `.claude/rules/git-safety.md` § 1 (work on `develop`).
- **Patterns skills** — none exist in `.claude/skills/` (no `*-patterns` directory), so none is consumed or overridden.

## Objective

- [ ] The public retrieval strategy enum contains exactly `vector`, `keyword`, `hybrid` at all seven declaration sites, and a request with `strategy:'graph'` returns 422 with a message naming the removal.
- [ ] Every module reachable **only** from `graph`/`global` is deleted, and no module reachable from live product is.
- [ ] `graphology`, `graphology-communities-louvain`, `seedrandom` and `@types/seedrandom` are absent from `packages/core/package.json` and from `pnpm-lock.yaml`, with build and full suite green.
- [ ] The nine environment flags (7 × `THEORAG_GRAPH_*`, 2 × `THEORAG_QUERY_ROUTER*`) no longer appear in any production source.
- [ ] ADR 0009 exists, supersedes ADR 0006 bidirectionally, argues carrying cost, declares the v8-M8 eval declined, declines the two never-written proposals, and carries a `## Verification` reopen condition.
- [ ] `GET /v1/collections/{id}/graph` still returns the wiki link-graph; the two community routes are gone from the OpenAPI document.
- [ ] `/code-quality` reports no `dead_code_unallowlisted_typescript` and no `symbol_fabrication_typescript`.

## ADRs

### D1 — Hard-remove the enum values; do not keep the token as a rejected member

**Decision:** delete `'graph'` and `'global'` from `packages/core/src/contract/retrieval/strategy.ts` and from the six hand-duplicated declaration sites, and attach a custom Zod `message` naming the removal. Do not retain the tokens as members that parse and then raise.

**Rationale:** a Zod `z.enum` already produces a typed, field-level rejection for an unlisted value, surfaced as a 422 by the existing error middleware — the DoD's *"erro de validação tipado, não um fallback silencioso"* (`ROADMAP-v9.md:203`) is satisfied by construction, with no new code. Reusing the validator already declared is rung 3 of the parsimony ladder (`.claude/rules/parsimony-ladder.md`): use the platform feature already present. The custom `message` is the one thing Zod does not give free, and it is what turns a bare "invalid enum value" into a self-explaining failure — the discipline `.claude/rules/testing.md` § 4.1 requires a negative-case test to assert.

**Alternatives considered:** (a) keep the tokens and raise a bespoke `RemovedStrategyError` — rejected: it adds a permanent special case to the contract module for a consumer base measured at zero on npm, and its single corpus precedent is measurably unmaintained (`Blueprint §"Coverage Corner 1 — Integration Tests"` records zero test coverage on llama-index's own shims). (b) deprecate across two majors — rejected as inapplicable per D2. (c) leave the enum and no-op — rejected: that is the silent fallback the milestone exists to end.

**Consequences:** the enum removal and the dispatch removal MUST land in the same commit. There is no `else → vector` fallback in the dispatcher — `retriever-selection.ts:155` is an unguarded `nonFallback[strategy]` record lookup, so a `'graph'` string surviving the enum change would produce a `TypeError` 500 rather than a 422. The unguarded lookup is a tighter coupling than the blueprint anticipated and it makes T1.1 a single atomic task rather than two.

### D2 — The semver-major framing is about the contract, not about measured consumers

**Decision:** ship a major-shaped release note and a `§ Removed` CHANGELOG entry, and state in ADR 0009 that the breakage is **structural, not measured**.

**Rationale:** M2's top risk 1 requires the milestone to attempt measuring consumers before publishing (`ROADMAP-v9.md:214`). Measured 2026-07-26: all four packages return HTTP 404 on the npm registry and every one is at `0.0.0-rc.0` (`Blueprint §"Measured blast radius"`). There is no installed consumer to break through npm. What is not moot is the **edge-exposed HTTP contract** — theo-rag is a live Level-2 capability behind `/v1/rag/*` (`CLAUDE.md § Edge integration status`), so a client with `strategy:'graph'` in a stored config is a real, unquantified risk.

**Alternatives considered:** (a) claim a measured semver-major — rejected as unsupportable (Unbreakable Rule 3). (b) call the change non-breaking because nothing is published — rejected: it breaks the HTTP surface regardless of the npm channel.

**Consequences:** the release note names the removal and the version discipline is honored, while the ADR states plainly that the npm blast radius is zero-measured and the edge blast radius is unmeasured.

### D3 — ADR 0009 supersedes ADR 0006 on carrying cost, and declines the v8-M8 eval explicitly

**Decision:** the superseding record's basis is that the CONDITIONAL GO's thin path was built and never operationalized, **not** that evidence falsified GraphRAG. The v8-M8-recommended answer-quality-at-scale eval is recorded as **declined**, not completed.

**Rationale:** ADR 0006's revisability clause downgrades the verdict *"if M8's answer-quality measurement at scale CONTRADICTS the proxy"* (`.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:123-125`). M8 did not contradict it: it returned `NORTH_STAR_INCONCLUSIVE` and named that eval as the v9 follow-up (`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3,17`). Writing "the evidence falsified GraphRAG" would be fabrication (Unbreakable Rule 3). The defensible basis is different and fully supported: four roadmaps after the substrate was built it executes in zero deployments and zero CI jobs, it carries nine env flags, six tables, four runtime dependencies and roughly 2,100 lines of unreachable code, and the only answer-shaped metric ever taken still favors vector (`recall_at_k` 0.7167 vs 0.3667, ADR 0006 Disconfirming #2). The decision is that option value no longer justifies carrying cost.

**Alternatives considered:** (a) claim falsification — rejected, fabrication. (b) run the answer-quality eval first and then decide — genuinely defensible, and recorded in ADR 0009 as considered-and-rejected with its reason (it re-invests in a substrate nothing consumes and would first require rebuilding the extraction pipeline the eval needs). (c) leave ADR 0006 Accepted and delete silently — rejected: it breaks the audit trail the DoD exists to protect.

**Consequences:** ADR 0009 carries bidirectional supersede links (a MADR mechanic that **no** corpus peer implements — 0/18 per `Blueprint §"Coverage Corner 4 — Techniques"` — so it comes from the MADR spec, not prior art), a `## Verification` reopen condition, and a one-line declination of proposals TRD-2 / TRD-15, which the DoD calls "two ADR drafts to retire" but which **were never written** — they are audit suggestions at `.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`.

### D4 — The six graph tables are NOT dropped in this milestone

**Decision:** no migration is written. `graph_entities`, `graph_edges`, `graph_communities`, `graph_community_members`, `graph_community_reports` and `graph_extraction_cache` all survive.

**Rationale:** the roadmap struck this DoD bullet on 2026-07-26 with a measurement: the wiki commingles its rows in `graph_entities`/`graph_edges` with no tables of its own, so dropping them kills the wiki link graph silently (the error is swallowed non-fatally at `worker-stage-executor.ts:317-319`). The prerequisite is extracting a wiki-owned store, which `ROADMAP-v9.md § Restrições rígidas` forbids bundling here (*"Um milestone, um release cut. Nenhum milestone acumula duas dimensões de risco não relacionadas."*). Four of the six tables become permanently unwritten but stay harmless.

**Alternatives considered:** (a) drop the four community/cache tables now and keep the two the wiki uses — rejected: `graph_community_members` and `graph_community_reports` carry foreign keys into `graph_communities`, so a partial drop still needs an ordered destructive migration, which is the second risk dimension; and the deferred slice will need one migration anyway, so splitting it doubles the review surface for no gain. (b) drop everything — rejected on the measurement above.

**Consequences:** the milestone ships with four permanently-empty tables and one (`graph_extraction_cache`) that no longer has a writer. The residue is declared in ADR 0009 and in `## Drawbacks & Risks` R1, and it is the deferred slice's entire remit.

### D5 — Reranking is NOT part of the excision (a correction to the roadmap's amended list)

**Decision:** `domain/rerankers` is kept in full, and no reranking code path is touched.

**Rationale:** the roadmap's 2026-07-26 amendment lists `rerankers` among the modules to remove, but the measurement contradicts it. Reranking is a shipped public API parameter (`rerank`, `rerank_top_n`) on three endpoints, it runs **after** retrieval and composes with any strategy — the in-code comment at `packages/api/src/server/handlers/retrievals.ts:298` says exactly that — and `retriever-selection.ts` contains no reranking code at all. Its production callers are `app.ts:33,75,380-384,416,423,665-669`, `providers/reranker-selection.ts:19-20`, `handlers/_internal/helpers.ts:9,147-152`, `handlers/retrievals.ts:48,297-303`, `handlers/answers-stream.ts:30,144`, `pipeline/types.ts:27,55` and `pipeline/query.ts:50-53`. Deleting it would remove live product and would be a second, unrelated risk dimension, which `ROADMAP-v9.md § Restrições rígidas` forbids. The blueprint already flagged this: *"they are not GraphRAG-only: reranking and query routing are live features"* (`Blueprint §"Measured blast radius"`).

**Alternatives considered:** (a) follow the roadmap list literally — rejected: it deletes a working feature and violates the hard constraint that no fix is permitted to remove functionality (`.claude/rules/parsimony-ladder.md § Never on the chopping block`). (b) delete only the local cross-encoder and keep the stub — rejected: `THEORAG_RERANKER=local` is a documented operator switch with no replacement.

**Consequences:** the roadmap's amended DoD is factually wrong on this item and the plan diverges from it deliberately. The divergence is recorded here, in ADR 0009, and in `## Unresolved Questions` Q1 so the human can correct `ROADMAP-v9.md` rather than have the correction buried.

### D6 — `GET /v1/collections/{id}/graph` is KEPT; the two community routes are removed

**Decision:** keep the graph read endpoint serving the wiki link-graph. Remove `GET /v1/collections/{id}/communities` and `GET /v1/collections/{id}/communities/{key}/report`.

**Rationale:** the two sub-decisions rest on opposite measurements. `/graph` calls `graphStore.listGraph` (`handlers/graph.ts:100`), which applies **no `type` filter** (`graph-store.ts:256-318`), while the always-on wiki feed writes `type='wiki_page'` nodes into the same table — so the endpoint returns **real data in any wiki-using deployment**, and `graph-store.ts` survives this plan anyway (D4). Removing it would delete a working capability with zero carrying-cost saving; keeping it turns a deletion into a narrowing, which is the outcome the blueprint recommends (`Blueprint §"D6 — Decide the `/v1/graph` endpoints explicitly; they are live, not dead"`). The community routes are the mirror image: they call `communityStore.listCommunities` / `getCommunityReport`, whose only producers — `communities-stage`, `community-reports-stage`, `community-detection`, `community-report` — are all deleted here. Keeping them ships two documented `rag:read` routes that can only ever answer `{communities: []}` and 404, which is precisely the silent-no-op surface the milestone exists to end.

**Alternatives considered:** (a) remove all three routes as dead code covered by the module deletion — rejected on the `/graph` measurement above; it would be the same "assume it's dead" error the discover already caught once. (b) keep the community routes as permanently-empty reads — rejected: an endpoint that structurally cannot return data is worse than no endpoint, because a consumer cannot distinguish it from an empty collection. (c) repoint `/graph` at a new wiki-owned store — rejected here, deferred with D4; that store does not exist yet.

**Consequences:** `handlers/graph.ts` shrinks to one route and its `GraphRoutesDeps` loses `communityStore`, which is what lets `community-store.ts` be deleted. The endpoint's module docstring and its OpenAPI description must be rewritten to say what it now serves — a graph fed by the wiki, not by GraphRAG extraction — or the file becomes a documentation lie. The `/communities` removals are two public-route deletions and belong in the release note next to the enum values.

**The `level` query parameter is retained but INERT, and says so (EC-8).** `listGraph` uses `level` only to correlate a node against `graph_communities` (`graph-store.ts:280-285`), and after this milestone nothing writes that table — so `level=0` and `level=99` return identical responses with `community_key: null` throughout. Retaining a parameter that provably cannot change the response would recreate, one layer down, the silent-no-op defect this milestone exists to remove. It is nonetheless **kept** rather than dropped, for one reason: `level` is the seam through which the deferred wiki-owned-store slice will express wiki-graph depth, and removing it now means removing a published request field and adding it back one slice later — two breaking changes where zero are needed. The obligation the decision carries is that the inertness is **stated, not implied**: the OpenAPI description for `level` must read that the parameter is accepted and currently has no effect because community levels are no longer computed, and a test asserts that wording. An undocumented inert parameter would be the defect; a documented one is a declared seam.

### D7 — The query router is removed, because its policy degenerates to a constant

**Decision:** delete `domain/query-classifier`, `providers/query-classifier-selection.ts`, `providers/query-router.ts`, the `router` response trace, and the `THEORAG_QUERY_ROUTER` / `THEORAG_QUERY_ROUTER_TOKEN_CAP` flags.

**Rationale:** the router exists to auto-select a strategy when the caller omits one, and its policy is the single source of truth at `router-policy.ts:17-20`: `global_sensemaking → 'global'`, `multi_hop → 'graph'`, `local_fact → 'hybrid'`. Removing `graph` and `global` leaves `hybrid` as the only non-default target, so every class maps to `hybrid` and `routerPolicy` becomes a constant function. A constant policy behind an LLM classification call is a per-request cost with zero decision content — the same class of defect as the strategies being removed, and it would be **created** by this milestone rather than inherited. The router's own accuracy was measured at 50.0% (`.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:34`), so nothing reliable is lost. The router is a GraphRAG-motivated surface, not an unrelated one: it was built in v7-M0/M1/M2 specifically to route to global and graph.

**Alternatives considered:** (a) keep the classifier and collapse the policy to `hybrid` — rejected: it ships a paid no-op and would need its own removal milestone later. (b) invent a new evidence-free mapping (`global_sensemaking → vector`, `local_fact → keyword`, …) so the policy stays non-constant — rejected: no measurement supports any such mapping, and fabricating one to justify keeping code is a Rule 3 violation. (c) keep the classifier for its `query_router_class` observability alone — rejected: an observability signal about a decision that is no longer made is noise.

**Consequences:** the optional `router` block disappears from `/v1/answers` and `/v1/retrievals` responses. It is present today only when `THEORAG_QUERY_ROUTER` is on, and that flag goes with it, so no default-configuration response shape changes. `packages/core/package.json` loses the `./query-classifier` subpath export — a published-surface removal that belongs in the same semver-major release note as the enum values. The v7-M5 fallback-observer machinery in `retriever-selection.ts:33-58` also loses its last consumer and is removed with T1.1.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| **R1 — The wiki stays coupled to a module and to tables named for a deleted feature.** `wiki-link-stage.ts` keeps calling `graphStore.upsertEntities` into `graph_*` tables. `.claude/rules/architecture.md` § 6 names this leak. | Medium | Declared, not hidden: stated in ADR 0009 and in the deferred-slice note. The boundary is closed by the wiki-owned-store slice, which is also the prerequisite for the table DROP (D4). | v9 owner |
| **R2 — Four tables become permanently unwritten and one loses its writer.** `graph_communities`, `graph_community_members`, `graph_community_reports`, `graph_extraction_cache` are never populated again, and `graph_extraction_cache` rows become orphaned. | Low | No consumer reads them after T2.3 and T2.4. Row counts for all six tables are recorded in the release log before merge (T3.3) so the deferred DROP slice has a baseline. | v9 owner |
| **R3 — An edge client with `strategy:'graph'` in a stored config starts receiving 422.** The npm channel is provably empty (404 × 4) but the `/v1/rag/*` edge surface is unmeasured (D2). | Medium | The 422 message names the removal and the replacement, so the failure is self-diagnosing rather than mysterious; the release note leads with the removal; ADR 0009 records the risk as unquantified rather than claiming it is zero. | v9 owner |
| **R4 — `GET /v1/analytics?collection_id=` keeps returning `scale.communities` and `scale.extraction.tokens` fields that are now permanently zero.** The v8-M7 analytics SQL reads `graph_communities` and `graph_extraction_cache` directly, not through the deleted stores. | Medium | Out of scope by the one-risk-dimension rule; recorded as Q2 in `## Unresolved Questions` and in ADR 0009's consequences so the deferred slice picks it up rather than losing it. The fields are honest zeros, not wrong values. | v9 owner |
| **R5 — Six live dogfood scenarios are deleted, reducing end-to-end coverage.** s015–s019 and s021 all exercise removed strategies. | Medium | s021 also asserts non-strategy scale signals; those assertions are not preserved (the signals they assert become permanently zero — see R4), so the deletion is honest rather than a coverage loss being papered over. The surviving 17 scenarios still cover ingest, retrieval, answers, SDK, MCP and webhooks. Recorded in the CHANGELOG entry. | v9 owner |
| **R6 — The reversal risks reacting to twelve-day-old noise rather than signal.** ADR 0006 is recent and its proxy signal was real. | Medium | ADR 0009's `## Verification` section states the concrete measurement that would justify rebuilding, and the deferred table DROP means the *data* survives this milestone — a rebuild would not start from zero. The declared reopen condition is the mitigation `ROADMAP-v9.md:214` risk 2 asks for. | v9 owner |
| **R7 — Removing 7 files from `domain/extraction` and `domain/graph-store` while keeping others risks leaving an orphan export that `/code-quality` flags FAIL_HARD.** | Medium | Every barrel (`extraction/index.ts`, `graph-store/index.ts`, `retrievers/index.ts`, `pipeline/index.ts`) is narrowed in the same task as the file deletion, and the Final Phase runs `/code-quality` explicitly against `dead_code_unallowlisted_typescript`. | v9 owner |

## Unresolved Questions

- Q1 — `ROADMAP-v9.md`'s M2 amendment lists `rerankers` in the deletion set, which D5 shows is factually wrong. Does the human amend the roadmap text before merge, or does the release note carry the correction? The plan proceeds on D5 either way; only the roadmap's own accuracy is at stake.
- Q2 — `GET /v1/analytics?collection_id=` will report `scale.communities` and `scale.extraction.tokens` as permanently zero (R4). Removing those response fields is a further public-surface narrowing. Does it belong to the deferred wiki-store slice, or to a third slice of its own?
- Q3 — Do any deployments hold GraphRAG-extracted rows (`type != 'wiki_page'`) in `graph_entities` / `graph_edges`? This is unanswerable from the repo and requires a production row count filtered by `type`. T3.3 records the counts available at merge time; a production count is the deferred slice's pre-condition.
- Q4 — After D7, `packages/core/src/domain/eval/` still carries the `EvalStratum` labels that `QueryClass` was aligned to (`query-classifier/types.ts:8-9`). Are those strata still meaningful for a three-strategy system, or do they follow the router out in a later slice?

## Dependencies

This plan **removes** four declared dependencies and adds none. No version of any surviving dependency changes.

### Existing — use as-is

| Package | Version | Ecosystem | Why | Rule 9 — why not hand-rolled / why not a new dep |
|---|---|---|---|---|
| `zod` | `^3.25.0` (`packages/core/package.json`, under `dependencies`) | npm | The enum narrowing in T1.1 uses the already-declared validator, including its custom `message` option | Rung 3 of the parsimony ladder (`.claude/rules/parsimony-ladder.md`): the typed rejection the DoD demands is a platform feature already present. Evaluated and rejected: a bespoke `RemovedStrategyError` class (D1) — new permanent surface for a measured-zero consumer base. |
| `@hono/zod-openapi` | `^1.1.0` (`packages/api/package.json`, under `dependencies`) | npm | The six hand-duplicated `oz.enum` literals live in its `createRoute` defs | Unchanged; no new API surface is used against it. |
| `pg` | `^8.13.0` (`packages/api/package.json`, under `dependencies`) | npm | Unchanged — `createGraphStore(pool)` keeps its pool | Not introduced by this plan. |
| `vitest` | `^4.0.0` (`packages/core/package.json` and `packages/api/package.json`, under `devDependencies`) | npm | The RED tests use the configured runner and its existing include paths | Not introduced; no runner change. |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why this one |
|---|---|---|---|---|
| (none) | — | — | The parsimony ladder stops at rung 1 for every need in this plan — the milestone deletes code rather than writing it | — |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| `graphology` | `^0.26.0` (`packages/core/package.json:166`, under `dependencies`) | Reached only from `packages/core/src/domain/graph-store/community-detection.ts:15`, which T2.3 deletes |
| `graphology-communities-louvain` | `^2.0.2` (`packages/core/package.json:167`, under `dependencies`) | Reached only from `community-detection.ts:16-17` |
| `seedrandom` | `^3.0.5` (`packages/core/package.json:174`, under `dependencies`) | Reached only from `community-detection.ts:18` (deterministic Louvain seeding) |
| `@types/seedrandom` | `^3.0.8` (`packages/core/package.json:184`, under `devDependencies`) | The types package for the runtime dependency above |

**CVE posture.** Because no dependency is added and no version is changed, this plan introduces no new CVE surface; it can only shrink it. `/deps-audit` was run against this plan on 2026-07-26 —
`.claude/knowledge-base/audits/v9-m2-graphrag-excision-deps-audit-2026-07-26.md`, verdict `PASS_WITH_CAVEATS`
(cap 89), **no hard cap triggered**. Both `pnpm audit` and `osv-scanner` were run and agree on every package;
`npm audit` is inapplicable (pnpm lockfile, `ENOLOCK`). None of the four declared deps carries a CVE.
Three caveats, all inherited rather than introduced:

- **`zod` is outdated MAJOR** (3.25.76 → 4.4.3). The version gap is not cosmetic for T1.1 — the installed validator is **zod 3**, so step 0(b) resolves the enum-message mechanism against zod 3's semantics, and a future zod 4 upgrade must revisit `REMOVED_STRATEGY_MESSAGE`. Bumping a validator inside a milestone whose headline behavior *is* a validation rejection would make any failure ambiguous between the two changes.
- **`@hono/zod-openapi` is outdated MAJOR** (0.18.4 → 1.5.1), paired with the `hono` / `@hono/node-server` majors. T1.1 edits three `createRoute` defs, and the edits are enum-literal narrowings unaffected by the pending upgrade.
- **A transitive HIGH under the declared `vitest`** (`postcss`, `GHSA-r28c-9q8g-f849`) — dev-only, no runtime presence in the shipped artifact; the same caveat the v9-M1 audit recorded.

One further finding belongs next to ADR **D5** rather than buried in the audit: keeping `domain/rerankers` keeps
`@huggingface/transformers`, and therefore keeps the HIGH advisory `GHSA-f88m-g3jw-g9cj` on `sharp@0.34.5`. It is
an `optionalDependencies` path, unreachable unless an operator sets `THEORAG_RERANKER=local`, and it is
pre-existing — but a deliberate keep-decision that inherits a HIGH states the cost here rather than letting the
audit be the only place it appears.

The removal touches `pnpm-lock.yaml`, so the lockfile MUST be re-generated in the same commit as the manifest
edit (T3.2), minding `pnpm-workspace.yaml:8,10` (`minimumReleaseAge: 10080`, `trustPolicy: no-downgrade`) — both
settings only constrain *additions*, so a pure removal does not disturb them, but a lockfile that still
advertises removed packages is exactly the graphrag failure mode this plan cites as prior art.

## Dependency Graph

```
Phase 0 (decision record) ──▶ Phase 1 (public contract) ──▶ Phase 2 (domain deletion) ──▶ Phase 3 (flags, deps, evidence)
     T0.1                          T1.1 ──▶ T1.2                T2.1 ──▶ T2.2                  T3.1
                                                                T2.3 ──▶ T2.4                  T3.2 (parallel with T3.1)
                                                                                               T3.3
                                                                                                 │
                                                                                                 ▼
                                                                             Final Phase: Integration Validation
```

- **Phase 0 → Phase 1** is sequential by contract, not by compiler: `ROADMAP-v9.md:202` states the milestone does not close without the ADR, so the decision is recorded before the code that enacts it is reviewed.
- **T1.1 → T1.2** is a hard blocker: `router-policy.ts:17-20` references `'global'` and `'graph'` as `RetrievalStrategy` members, so removing the enum values makes the router a compile error. T1.1 therefore points both mappings at `'hybrid'` as its final step so its own commit typechecks, and T1.2 deletes the router outright immediately after. Neither commit ships a red tree (EC-1, EC-2).
- **Phase 1 → Phase 2** is sequential: the retrievers, stages and stores deleted in Phase 2 still have callers until Phase 1 removes the dispatch.
- **T2.1 → T2.2 → T2.3 → T2.4** now runs strictly in order, because each task narrows its own barrels and unwires its own importers so that every commit is independently green (EC-2). T2.4 runs last because the `GraphStore` port it narrows is still referenced by the extract stage until T2.4 removes both together.
- **T3.1 ∥ T3.2**: flag removal and dependency removal touch disjoint files.
- **T3.3** requires all of Phase 2 (it deletes the tests and evals that exercise the deleted code).

---

## Phase 0: The decision record

**Objective:** record the reversal honestly before any code enacts it.

### T0.1 — Write ADR 0009 and link it bidirectionally to ADR 0006

#### Objective

Create `.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` superseding ADR 0006 on carrying-cost grounds, and add the reciprocal `Superseded by` marker to ADR 0006's status line.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** writes one new ADR and edits exactly one line of an existing one, establishing a bidirectional supersede link, an explicit declination of the v8-M8 answer-quality-at-scale eval, a declination of the two never-written proposals TRD-2 / TRD-15, and a `## Verification` section stating what evidence would justify rebuilding GraphRAG.

**Why it is necessary now:** `ROADMAP-v9.md:202` makes the ADR a closing condition — *"Sem essa ADR o milestone não fecha; reverter um veredito sem substituir o registro quebra a trilha de auditoria."* Writing it first also forces the honesty question (D3) to be settled before any code makes the reversal a fait accompli. The `## Verification` section comes from `Blueprint §"Coverage Corner 4 — Techniques"`, which measured composio as the corpus's only decision-record convention and found its mandatory verification section the one element a bare supersede lacks.

#### Evidence

- `ROADMAP-v9.md:202` — the ADR is a DoD item without which the milestone does not close.
- `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:69` (`CONDITIONAL GO`), `:123-125` (the revisability clause that fires on contradiction).
- `.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3` (`NORTH_STAR_INCONCLUSIVE`), `:17` (names the eval as the v9 follow-up).
- `.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789` — the two "ADR drafts to retire" are audit *suggestions*; no such files exist.
- `.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:1-45` — the `## Verification` requirement.
- `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md:1-7` — the in-repo ADR header shape (Status / Milestone / Deciders / Supersedes / Executed by) this file mirrors.
- `Blueprint §"D3 — The superseding ADR's basis is carrying cost, NOT falsification"`.

#### Files to edit

```
.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md — (NEW) the superseding record
.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md — Status line only: append "Superseded by 0009 (2026-07-26)"
packages/api/tests/contract/graphrag-excision.contract.test.ts — (NEW) RED structural assertions on the ADR
```

#### Deep file dependency analysis

- **`0009-…md` (NEW)** — no code depends on it. It is cited by the CHANGELOG entry (T3.3) and by the release note.
- **`0006-…md`** — per `## Baseline Context`, only its `**Status:**` line changes. Its body is historical record and MUST NOT be rewritten; rewriting a decided ADR is the audit-trail break the DoD forbids. No code imports it. The v8-M3 structural gate `packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts` asserts the file exists and that `## Disconfirming evidence` precedes `## Confirming evidence` — appending to the status line does not disturb either assertion, and T3.3 revisits that test.
- **`graphrag-excision.contract.test.ts` (NEW)** — this task seeds it with the ADR assertions; T1.1, T2.3 and T3.1 each append their own. It is the file the Goal's metric names.

#### Deep Dives

Required structure of ADR 0009:

- **Header** — `**Status:** Accepted (2026-07-26)`, `**Milestone:** ROADMAP-v9 M2`, `**Supersedes:** 0006-v8-corpus-scale-global-verdict.md`, `**Executed by:** .claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md`.
- **`## Context`** — what 0006 decided, what the thin path built, and what four roadmaps of zero execution measured.
- **`## Decision`** — remove the substrate; the basis is carrying cost.
- **`## Why this is NOT a falsification`** — a dedicated section quoting 0006's revisability clause and M8's `NORTH_STAR_INCONCLUSIVE` side by side, and stating in one sentence that the eval is **declined, not completed**.
- **`## Alternatives considered`** — at minimum: run the eval first (rejected, with reason); claim falsification (rejected as fabrication); delete silently (rejected as audit-trail break).
- **`## Consequences`** — what is removed, what is kept (rerankers, the heuristic extractor, graph-store, `/v1/graph`), what is deferred (the six tables, the wiki store, the analytics scale fields).
- **`## Declined proposals`** — one line each for TRD-2 and TRD-15, stating they were never written and are moot because the substrate they would govern is gone.
- **`## Verification`** — the reopen condition: the concrete, measurable evidence that would justify rebuilding.

**Invariant:** the word "falsif" must appear in ADR 0009 **only** inside the section that denies falsification. A test asserts this, because the whole honesty crux of the milestone is that the claim is never made affirmatively.

#### Tasks

1. Write ADR 0009 with the nine sections above.
2. Append `— Superseded by [ADR 0009](./0009-graphrag-excision-carrying-cost.md) (2026-07-26)` to ADR 0006's `**Status:**` line, changing nothing else in that file.
3. Create `packages/api/tests/contract/graphrag-excision.contract.test.ts` with the four RED assertions below.

#### TDD

```
RED:     adr_0009_exists_and_declares_supersedes_0006() — reads .claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md, asserts it contains the literal '**Supersedes:**' and the substring '0006-v8-corpus-scale-global-verdict'
RED:     adr_0006_carries_the_reciprocal_superseded_by_link() — reads 0006, asserts its '**Status:**' line contains 'Superseded by' AND '0009'; asserts the file still contains '## Disconfirming evidence' before '## Confirming evidence' (the v8-M3 gate invariant is not disturbed)
RED:     adr_0009_declares_the_v8_m8_eval_declined_not_completed() — asserts the body contains a section heading matching /^## Why this is NOT a falsification/m AND the literal 'declined' AND the literal 'NORTH_STAR_INCONCLUSIVE'
RED:     adr_0009_falsification_guard_actually_split_the_document() — EC-9: asserts the split on '## Why this is NOT a falsification' produced AT LEAST 2 parts. Without this, a reworded heading makes the guard below scan an empty set and pass, silently disarming the milestone's central honesty check
RED:     adr_0009_never_claims_falsification_outside_the_denial_section() — splits the body on the '## Why this is NOT a falsification' heading and asserts /falsif/i has zero matches in every OTHER section
RED:     adr_0009_has_a_verification_reopen_condition() — asserts a heading matching /^## Verification/m exists and its section body is >= 200 characters (a non-placeholder reopen condition)
RED:     adr_0009_declines_the_two_unwritten_proposals() — asserts the body contains 'TRD-2' and 'TRD-15' and that neither .claude/knowledge-base/adrs/0008-indice-de-grafo-derivado-best-effort.md nor .../0011-criterio-de-kill-do-graphrag.md exists on disk
GREEN:   Write ADR 0009 and edit ADR 0006's Status line
REFACTOR: None expected — the ADR is prose
VERIFY:  pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts
```

#### Concurrency tests

(none — single-threaded)

This task reads and writes Markdown files at test time. No shared mutable state, no async coordination, no pool.

#### Acceptance Criteria

- [ ] `.claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` exists — oracle: `test -f .claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` exits 0
- [ ] All six RED tests pass — oracle: `pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts` exits 0
- [ ] ADR 0006's diff is exactly one line — oracle: `git diff --numstat -- .claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` reports `1` added and `1` deleted
- [ ] ADR 0009 lists at least three rejected alternatives — oracle: the `## Alternatives considered` section contains at least three lines beginning with `- **`, counted by `grep -c` scoped to that section
- [ ] The v8-M3 structural gate still passes — oracle: `pnpm --filter @usetheo/rag test:integration -- v8-m3-verdict-adr` exits 0 (or is recorded as requiring Postgres and deferred to the Final Phase)
- [ ] Pass: size — `0009-graphrag-excision-carrying-cost.md` ≤ 300 lines — oracle: `wc -l < .claude/knowledge-base/adrs/0009-graphrag-excision-carrying-cost.md` returns ≤ 300
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm --filter @usetheo/rag-api typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-api lint` zero warnings
- [ ] No production source file changed by this task — oracle: `git diff --name-only packages/*/src` is empty

---

## Phase 1: Narrow the public contract

**Objective:** make `strategy:'graph'` a typed 422 and remove every code path capable of answering it.

### T1.1 — Remove `graph`/`global` from all seven enum sites and from the dispatcher, atomically

#### Objective

Delete the two values from the canonical `z.enum` and the six hand-duplicated literals, delete the dispatch branches and `graphWithVectorFallback`, and attach a Zod `message` that names the removal.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** narrows `RetrievalStrategySchema` to three members with a custom rejection message, mirrors that narrowing at the six sites that hand-wrote the enum for OpenAPI/MCP/SDK documentation, and deletes `graphWithVectorFallback` plus the two `if (strategy === …)` branches and the v7-M5 fallback-observer types that only those branches used.

**Why it is necessary now:** the enum and the dispatcher must move together. `packages/api/src/server/providers/retriever-selection.ts:155` is an unguarded `nonFallback[strategy]` record lookup with **no** `else → vector` fallback, so removing the enum values without removing the branches leaves a `'graph'` string producing `TypeError: Cannot read properties of undefined` — a 500, not the typed 422 the DoD demands (ADR D1 § Consequences). Splitting this into two tasks would ship a commit in which the milestone's own acceptance criterion is violated.

#### Evidence

- `packages/core/src/contract/retrieval/strategy.ts:8` — `z.enum(['vector', 'keyword', 'hybrid', 'graph', 'global'])`, the single source of truth.
- Six hand-duplicated literals: `packages/api/src/server/handlers/retrievals.ts:134`, `packages/api/src/server/handlers/answers.ts:150`, `packages/api/src/server/handlers/answers-stream.ts:93`, `packages/mcp/src/tools.ts:125`, `packages/mcp/src/tools.ts:151`, `packages/sdk/src/types.ts:29`.
- `packages/api/src/server/providers/retriever-selection.ts:75-99` (`graphWithVectorFallback`), `:149-154` (the branches), `:33-58` (the M5 observer types), `:136-141` (the wrapped retrievers), `:161-162` (their `dispose` forwarding).
- `Blueprint §"Recommendations"` item 2 — hard-remove the enum values and delete the dispatch branches in the same change; the risk is a leftover fallback.
- `.claude/rules/testing.md` § 4.1 — a negative-case test asserts the specific typed error and message.

#### Files to edit

```
packages/core/src/contract/retrieval/strategy.ts — narrow the z.enum to 3 members; add the custom message
packages/core/src/contract/retrieval/strategy.test.ts — RED: assert 'graph'/'global' are rejected and options equal exactly the 3 survivors
packages/api/src/server/handlers/retrievals.ts — narrow the oz.enum at :134; update the prose at :136
packages/api/src/server/handlers/answers.ts — narrow the oz.enum at :150; drop the "graph + global fail-close" prose
packages/api/src/server/handlers/answers-stream.ts — narrow the oz.enum at :93; drop the same prose
packages/mcp/src/tools.ts — narrow both z.enum literals (:125, :151); update the describe() at :151 and the description at :121
packages/sdk/src/types.ts — narrow the union at :29; update the comments at :28 and :53-54
packages/api/src/server/providers/retriever-selection.ts — delete graphWithVectorFallback, the two branches, the M5 observer types, and the two wrapped retrievers
packages/api/src/server/handlers/retrievals-strategy.test.ts — RED: invert the assertions
packages/api/src/server/handlers/answers-strategy.test.ts — RED: invert the assertions
packages/api/src/server/handlers/answers-stream-strategy.test.ts — RED: invert the assertions
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: the 422-with-message assertion the Goal names
```

#### Deep file dependency analysis

- **`strategy.ts`** — per `## Baseline Context`, `RetrievalStrategySchema` is imported by `retrieve-params.ts:37` and `create-answer-params.ts:21` (both `.default('vector')`, unaffected), by `retriever-selection.ts:18,110` (this task), by `router-policy.ts:12,16` (T1.2) and by `query-router.ts:15,21` (T1.2). Narrowing the enum makes `router-policy.ts:17-18` a **compile error**, which is the intended fail-loud signal; T1.2 resolves it in the same phase.
- **`retriever-selection.ts`** — the invariant from `## Baseline Context` is that `createDispatchingRetriever` keeps its name, its `overrides` seam and `dispose()` forwarding. After this task `overrides` is `Partial<Record<RetrievalStrategy, Retriever>>` over three members, so the existing test seam narrows automatically. `DispatchingRetriever` stays exported (the handlers type against it), but `RetrieverFallbackObserver` and `RetrieverFallbackReason` lose their last consumers here and in T1.2 — they are deleted, and `answers.ts:359` / `retrievals.ts:269` (their comment sites) are cleaned with them.
- **`sdk/src/types.ts`** — the union is hand-written and NOT imported from core, so nothing type-checks it against `strategy.ts`. The absence of a compile-time link is precisely why the union is a drift site and why the RED test in `graphrag-excision.contract.test.ts` asserts the SDK union textually.
- **`mcp/src/tools.ts`** — two independent `z.enum` literals with no import from core; same drift argument.

#### Deep Dives

- **The rejection message.** `z.enum([...], { message: ... })` in zod 3 attaches a single message to the whole enum failure. The message MUST name both the removal and the replacement, e.g. `"strategy must be one of vector, keyword, hybrid — 'graph' and 'global' were removed in v9-M2 (see CHANGELOG); use 'hybrid'"`. It is exported as a named constant `REMOVED_STRATEGY_MESSAGE` from `strategy.ts` so the test asserts the exact string rather than a fragment (`.claude/rules/testing.md` § 4.1).
- **The six duplicates cannot import the constant.** The `oz.enum` literals exist to render OpenAPI documentation and the MCP tool schemas; they are independent declarations by design. The defense against drift is the contract test, not a shared import — a shared import would still leave the SDK's hand-written TS union unguarded, since it is a type, not a value.
- **Edge case — `strategy` omitted.** `retrieve-params.ts:37` and `create-answer-params.ts:21` `.default('vector')`, and `retriever-selection.ts:148` also defaults `undefined → 'vector'`. Both defaults survive; a request with no `strategy` is byte-identical before and after.
- **Edge case — the answer cache key.** `answers-strategy.test.ts:45,54` proves distinct cache keys per strategy. After the narrowing those two assertions reference removed values and are rewritten against `hybrid`/`keyword`; the key derivation itself is untouched.

#### Pseudo-code / Signatures

```pseudocode
-- packages/core/src/contract/retrieval/strategy.ts
export const REMOVED_STRATEGY_MESSAGE =
  "strategy must be one of: vector, keyword, hybrid. " +
  "'graph' and 'global' were removed in v9-M2; use 'hybrid'."

export const RetrievalStrategySchema =
  z.enum(['vector', 'keyword', 'hybrid'], { message: REMOVED_STRATEGY_MESSAGE })

-- packages/api/src/server/providers/retriever-selection.ts (after)
retrieve(params) {
  const strategy = params.strategy ?? 'vector'
  return byStrategy[strategy].retrieve(params)   -- byStrategy has exactly 3 keys
}

# Example
input:  POST /v1/retrievals { collection_id: 'col_1', query: 'q', strategy: 'graph' }
output: 422 { error: 'invalid_request', detail: <contains REMOVED_STRATEGY_MESSAGE> }

input:  POST /v1/retrievals { collection_id: 'col_1', query: 'q' }
output: 200 (unchanged — defaults to vector)
```

#### Tasks

0. **Pre-flight (EC-3, EC-4, EC-14) — three reads before any edit.** (a) Read the 422 formatter that `POST /v1/retrievals` uses for a zod failure and confirm it renders the issue's `message`; if it renders only the issue `code` or a fixed string, fix **the formatter** in this task — a per-schema workaround would leave every other custom message equally invisible. (b) Determine which create-param key the installed zod honors for an invalid **enum value** (`message` vs `invalid_type_error` vs an `errorMap` returning the message for `invalid_enum_value`), and record the answer in this task's Deep Dives; an invalid enum value is not an invalid *type*, so the intuitive key is likely the wrong one. (c) Run `grep -rn "overrides.*graph\|overrides.*global" packages/api` and append every hit to `#### Files to edit` — narrowing `RetrievalStrategySchema` turns each `overrides: { graph: stub }` into a compile error, and the four `*-strategy.test.ts` files are not necessarily the complete set.
1. Add `REMOVED_STRATEGY_MESSAGE` and narrow the `z.enum` in `strategy.ts`, using the mechanism established in step 0(b).
2. Narrow the six hand-duplicated literals and rewrite the prose that describes graph/global fail-close behavior.
3. Delete `graphWithVectorFallback`, the two dispatch branches, the two wrapped retrievers, their `dispose` forwarding, and the M5 observer types from `retriever-selection.ts`.
4. Remove the now-dangling fallback-observer wiring and comments at `answers.ts:359` and `retrievals.ts:269`.
5. Invert the four strategy test files, plus any file the step-0(c) sweep returned.
6. **Keep the commit green (EC-2):** point `router-policy.ts:17-18`'s two mappings at `'hybrid'` so this commit typechecks. Both lines are deliberately throwaway — T1.2 deletes the file — and the comment above them says so, so a reviewer does not read a two-line edit as a decision. The alternative (merging T1.1 and T1.2 into one task) was rejected: it would bundle a contract narrowing and a feature removal into a single un-reviewable commit.
7. Append the 422 assertions to `graphrag-excision.contract.test.ts`.

#### TDD

```
RED:     strategy_schema_rejects_graph() — RetrievalStrategySchema.safeParse('graph').success === false AND the issue message === REMOVED_STRATEGY_MESSAGE (exact, not substring)
RED:     strategy_schema_rejects_global() — same for 'global'
RED:     strategy_schema_options_are_exactly_the_three_survivors() — [...RetrievalStrategySchema.options].sort() deep-equals ['hybrid','keyword','vector']
RED:     retrievals_request_with_graph_is_rejected_422_naming_the_removal() — POST /v1/retrievals { strategy:'graph' } returns 422 AND the body's detail contains REMOVED_STRATEGY_MESSAGE
RED:     answers_request_with_global_is_rejected_422_naming_the_removal() — POST /v1/answers { strategy:'global' } returns 422 with the same message
RED:     answers_stream_request_with_graph_is_rejected_before_the_first_sse_token() — POST /v1/answers/stream { strategy:'graph' } returns 422 and emits no SSE frame
RED:     request_without_strategy_still_defaults_to_vector() — POST /v1/retrievals with no strategy returns 200 (the default path is NOT collateral damage)
RED:     openapi_document_advertises_exactly_three_strategies_on_all_three_routes() — reads the generated OpenAPI doc; for each of /v1/retrievals, /v1/answers, /v1/answers/stream asserts the strategy enum equals ['vector','keyword','hybrid']
RED:     mcp_retrieve_and_ask_tools_reject_graph() — both MCP tool schemas .safeParse({...strategy:'graph'}).success === false
RED:     sdk_strategy_union_has_no_graph_or_global() — reads packages/sdk/src/types.ts as text and asserts the RetrievalStrategy line matches /^export type RetrievalStrategy = 'vector' \| 'keyword' \| 'hybrid';$/m
RED:     dispatcher_has_no_fallback_wrapper_left() — reads retriever-selection.ts as text and asserts zero occurrences of 'graphWithVectorFallback', 'createGraphRetriever', 'createGlobalRetriever'
RED:     the_422_formatter_propagates_a_zod_issue_message() — EC-3 guard, written BEFORE the enum edit: posts a body that fails an UNRELATED existing schema rule with a known custom message and asserts that message appears verbatim in the response detail. If this test cannot be made to pass, the milestone's headline behavior is unreachable and the formatter is fixed first
RED:     answer_cache_key_for_surviving_strategies_is_unchanged() — EC-10: answerCacheKey for {vector, keyword, hybrid} over a fixed base request equals three pinned literal values, proving the narrowing did not shift the derivation and that a pre-deploy 'graph' cache entry cannot become reachable from a post-deploy request
RED:     mcp_retrieve_tool_surfaces_a_message_naming_the_removal() — EC-11: invokes the MCP retrieve tool with strategy:'graph' and asserts the returned error TEXT contains the removal wording (an MCP client sees the tool error, never zod's success flag)
GREEN:   Narrow the seven enum sites; delete the dispatcher's graph/global machinery
REFACTOR: Collapse the `nonFallback` record into a single `byStrategy` record now that no strategy is special-cased
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-mcp test && pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests

(none — single-threaded)

The dispatcher's `retrieve` is a pure routing function over a frozen record; the enum is a synchronous schema. Neither introduces shared mutable state. The `async` in `retrieve` is I/O delegation to the sub-retriever, whose own concurrency behavior is unchanged by this task — no retriever's implementation is edited.

#### Acceptance Criteria

- [ ] All eleven RED tests pass — oracle: `pnpm -r test` exits 0
- [ ] `'graph'` appears zero times as a strategy value in production source — oracle: `grep -rn "'graph'" packages/*/src --include=*.ts | grep -v '\.test\.' | grep -v "tags: \['graph'\]"` returns no lines
- [ ] `'global'` appears zero times as a strategy value in production source — oracle: the same grep for `'global'` returns no lines
- [ ] `REMOVED_STRATEGY_MESSAGE` is exported and asserted exactly — oracle: `grep -c "REMOVED_STRATEGY_MESSAGE" packages/core/src/contract/retrieval/strategy.ts` returns ≥ 2
- [ ] The no-strategy default path is unbroken — oracle: `request_without_strategy_still_defaults_to_vector()` passes
- [ ] Pass: complexity — `createDispatchingRetriever` has cyclomatic complexity ≤ 5 after the branch removal — oracle: manual audit against the post-edit source, which contains no `if` in `retrieve`
- [ ] Pass: size — `retriever-selection.ts` ≤ 110 lines (down from 165) — oracle: `wc -l < packages/api/src/server/providers/retriever-selection.ts` returns ≤ 110
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings
- [ ] Pass: coverage — the changed files in `packages/core/src/contract/` are at 100% statement coverage — oracle: `pnpm --filter @usetheo/rag test -- --coverage` report for `contract/retrieval/strategy.ts`

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors — **no transient failure is tolerated** (EC-2); step 6 keeps `router-policy.ts` compiling until T1.2 deletes it
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

### T1.2 — Remove the query router: classifier, providers, response trace and two flags

#### Objective

Delete `domain/query-classifier`, `providers/query-classifier-selection.ts`, `providers/query-router.ts`, the `router` response block on `/v1/answers` and `/v1/retrievals`, the `./query-classifier` subpath export, and the `THEORAG_QUERY_ROUTER` / `THEORAG_QUERY_ROUTER_TOKEN_CAP` flags.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes the auto-strategy-selection intercept end to end — the domain module, its two API providers, its composition-root wiring, its optional response trace, its public subpath export, and its two environment flags.

**Why it is necessary now:** T1.1 leaves `router-policy.ts:17-18` referencing `'global'` and `'graph'` as `RetrievalStrategy` members, which no longer type-check. The compile error is the fail-loud signal; the only two ways to close it are to remap both classes to `'hybrid'` — making `routerPolicy` a constant function and the classifier a paid no-op — or to delete the router. ADR D7 chose deletion, so the phase is not green until this task lands.

#### Evidence

- `packages/core/src/domain/query-classifier/router-policy.ts:16-20` — the three-entry policy; two entries reference removed strategies.
- `packages/api/src/server/providers/query-router.ts:98` — `routerPolicy(routerClass)` feeds `RouterDecision.strategy` straight into the dispatcher.
- `packages/api/src/server/app.ts:643-696` — the classifier composition; `:655` reads `THEORAG_QUERY_ROUTER`; `:659` reads `THEORAG_QUERY_ROUTER_TOKEN_CAP`.
- `packages/api/src/server/handlers/answers.ts:42,117,203`, `packages/api/src/server/handlers/retrievals.ts:47`, `packages/api/src/server/handlers/answers-stream.ts:297` — the `routeStrategy` call sites.
- `packages/core/package.json:96-99` — the `./query-classifier` public subpath export.
- `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:34` — classifier accuracy measured at 50.0%.
- ADR D7 in this plan.

#### Files to edit

```
packages/core/src/domain/query-classifier/ — DELETE the directory (8 files, 387 LOC)
packages/core/package.json — remove the ./query-classifier subpath export (:96-99)
packages/api/src/server/providers/query-classifier-selection.ts — DELETE
packages/api/src/server/providers/query-router.ts — DELETE
packages/api/src/server/app.ts — remove the classifier import (:31), selectQueryClassifier import (:72), the wiring block (:643-696) and the deps field (:222)
packages/api/src/server/handlers/answers.ts — remove the classifier dep (:42,:117), the routeStrategy call (:203) and the router trace assembly
packages/api/src/server/handlers/retrievals.ts — remove the classifier dep (:47) and its router trace assembly
packages/api/src/server/handlers/answers-stream.ts — remove the routeStrategy call (:297) and its trace assembly
packages/api/tests/contract/router-observability.contract.test.ts — DELETE (its whole subject is removed)
packages/api/src/server/handlers/query-router.test.ts — DELETE
packages/core/eval/router-retriever.ts — DELETE (imports routerPolicy)
packages/core/eval/run-v8-m1-hypothesis.ts — DELETE (EC-1: imports routerPolicy at :271)
packages/core/eval/run-v8-m2-scale-law.ts — DELETE (EC-1: imports routerPolicy at :214)
packages/core/eval/run-v8-m5-hierarchical.ts — DELETE (EC-1: references removed strategies)
packages/core/eval/run-v8-m6-posture.ts — DELETE (EC-1)
packages/core/eval/run-v8-m8-northstar.ts — DELETE (EC-1)
packages/core/eval/run-v8-scale-eval.ts + run-v8-scale-eval.test.ts — DELETE (EC-1)
packages/core/eval/run-graphrag-baseline.ts — DELETE (EC-1)
packages/core/eval/run-graphrag-global-gate.ts — DELETE (EC-1)
packages/core/package.json — remove the eval:v8-m1 / eval:v8-m2 / eval:v8-m5 / eval:v8-m6 / eval:v8-m8 / eval:v8-scale scripts (EC-1)
packages/core/tests/integration/eval/v8-m6-posture.integration.test.ts — DELETE (EC-1: imports routerPolicy at :89,117,118)
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: assert the router surface is gone
```

> **EC-1 — why the eval family is deleted HERE and not in T3.3.** `packages/core`'s lint script globs
> `'eval/**/*.ts'`, so the moment `routerPolicy` disappears every eval file importing it makes
> `pnpm -r lint` fail. In v1.0 those files were scheduled for T3.3, which left `packages/core`
> un-lintable across four intervening tasks — and `.claude/rules/cycle-implement.md § Hard gates (per
> iteration)` requires a clean linter *before commit*, so those tasks were uncommittable.
> The rule this encodes: **the task that removes a symbol removes every file importing it.**

#### Deep file dependency analysis

- **`domain/query-classifier/`** — its production importers are exactly the two API providers and the two handlers listed above (per `## Baseline Context § Current callers`); its eval importers (`packages/core/eval/router-retriever.ts:51`, `run-v8-m1-hypothesis.ts:271`, `run-v8-m2-scale-law.ts:214`) and one integration test (`tests/integration/eval/v8-m6-posture.integration.test.ts:89,117,118`) are all retired in T3.3. Deleting the directory before T3.3 leaves those eval files broken; therefore this task ALSO deletes `packages/core/eval/router-retriever.ts`, and T3.3 removes the rest of the v8 eval family that depends on it.
- **`app.ts`** — the invariant from `## Baseline Context` is that `selectReranker` (`:75`) and the graph-route mount (`:707-712`) are untouched. Removing the classifier block shortens `app.ts` and is the only file in this task whose size budget matters (it is 725 lines of pre-existing debt, owned by M9).
- **`answers.ts` / `retrievals.ts` / `answers-stream.ts`** — each loses an optional dependency and an optional response block. The `router` block is present today **only** when the flag is on, so a default-configured response is byte-identical before and after; this is what makes the removal a narrowing rather than a shape change for existing callers.

#### Deep Dives

- **`QueryClass` and the eval strata.** `query-classifier/types.ts:8-9` aligns `QueryClass` with the eval `EvalStratum` labels. Deleting the classifier does not delete the strata (they live in `domain/eval`), so no eval label changes here; whether those strata remain meaningful is `## Unresolved Questions` Q4.
- **Edge case — a caller sending `THEORAG_QUERY_ROUTER=1` after the removal.** The variable is simply unread. No code path exists to warn about it, and adding one would be new surface for a removed feature. The CHANGELOG entry (T3.3) is the notification channel, consistent with D2's release-note discipline.
- **Invariant to preserve:** `parseTokenCap` is still imported by `app.ts:659` for the router's token cap. After this task its only remaining caller is `worker.ts`'s graph flags, which T3.1 removes — so `parseTokenCap` becomes dead at the end of T3.1, not here. T3.1 owns its deletion.

#### Tasks

1. Delete the `domain/query-classifier` directory and `packages/core/eval/router-retriever.ts`.
2. Remove the `./query-classifier` subpath export from `packages/core/package.json`.
3. Delete both API providers.
4. Unwire the classifier from `app.ts` and from the three handlers, removing the `router` response block.
5. Delete `router-observability.contract.test.ts` and `query-router.test.ts`.
6. Append the RED assertions to `graphrag-excision.contract.test.ts`.

#### TDD

```
RED:     query_classifier_subpath_is_not_exported() — reads packages/core/package.json and asserts JSON.parse(...).exports has no './query-classifier' key
RED:     no_production_source_references_the_router_flag() — greps packages/*/src for 'THEORAG_QUERY_ROUTER' and asserts zero matches
RED:     answers_response_has_no_router_block() — POST /v1/answers with a valid body returns 200 and the parsed body has no 'router' property
RED:     retrievals_response_has_no_router_block() — same for POST /v1/retrievals
RED:     query_classifier_module_is_absent() — asserts existsSync('packages/core/src/domain/query-classifier') === false
RED:     answers_still_answers_without_a_classifier() — POST /v1/answers with no strategy returns 200 with a non-empty answer (the removal did not break the default path)
GREEN:   Delete the module, the providers, the eval router-retriever, the subpath export and the wiring
REFACTOR: None expected — this task only removes
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

`routeStrategy` was an `async` function awaiting one classifier call per request, with no shared state between requests. Removing it removes an await, never a synchronization point. No lock, queue, or counter is involved.

#### Acceptance Criteria

- [ ] All six RED tests pass — oracle: `pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts` exits 0
- [ ] `pnpm -r typecheck` reports zero errors, including the two `router-policy.ts` errors T1.1 left open — oracle: `pnpm -r typecheck` exits 0
- [ ] `THEORAG_QUERY_ROUTER` appears zero times in production source — oracle: `grep -rn "THEORAG_QUERY_ROUTER" packages/*/src` returns no lines
- [ ] `routerPolicy`, `QueryClassifier` and `routeStrategy` appear zero times in production source — oracle: `grep -rn "routerPolicy\|QueryClassifier\|routeStrategy" packages/*/src` returns no lines
- [ ] `selectReranker` is still wired in `app.ts` — oracle: `grep -c "selectReranker" packages/api/src/server/app.ts` returns ≥ 2 (D5 guard: the reranking path was not collateral damage)
- [ ] Pass: size — `app.ts` is shorter than before this task — oracle: `wc -l < packages/api/src/server/app.ts` returns a value strictly less than 725
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

## Phase 2: Delete the unreachable domain code

**Objective:** remove every module whose only callers Phase 1 deleted, and no module with a surviving caller.

### T2.1 — Delete the graph and global retrievers

#### Objective

Delete `packages/core/src/domain/retrievers/graph-retriever.ts` and `global-retriever.ts` and their two barrel re-exports.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes 310 LOC of retriever implementation plus the two `export` lines at `retrievers/index.ts:22-23` that make them part of the public `@usetheo/rag/retrievers` surface.

**Why it is necessary now:** T1.1 deleted their only production callers (`createGraphRetriever` / `createGlobalRetriever` at `retriever-selection.ts:136,140`). A public export with no caller and no test is `dead_code_unallowlisted_typescript`, a `FAIL_HARD` hard cap under `.claude/rules/code-quality-golden-rule.md` § 3, so leaving them would block `/review`. The blueprint flagged this explicitly (`Blueprint §"Measured blast radius"`: *"Orphaned by the excision → /code-quality dead_code_unallowlisted_typescript (FAIL_HARD) if left."*).

#### Evidence

- `packages/core/src/domain/retrievers/index.ts:22` — `export { createGraphRetriever, queryAnchors, type GraphRetrieverOptions } from './graph-retriever.js';`
- `packages/core/src/domain/retrievers/index.ts:23` — `export { createGlobalRetriever, type GlobalRetrieverOptions } from './global-retriever.js';`
- `packages/core/src/domain/retrievers/graph-retriever.ts` — 147 LOC, raw SQL against the graph tables at `:79,89,98`.
- `packages/core/src/domain/retrievers/global-retriever.ts` — 163 LOC, raw SQL at `:77`, hardcodes `strategy: 'global'` at `:93`.
- `.claude/rules/code-quality-golden-rule.md` § 3 hard cap #4.

#### Files to edit

```
packages/core/src/domain/retrievers/graph-retriever.ts — DELETE
packages/core/src/domain/retrievers/global-retriever.ts — DELETE
packages/core/src/domain/retrievers/index.ts — remove lines 22-23
packages/core/src/domain/retrievers/graph-retriever.test.ts — DELETE (if present)
packages/core/src/domain/retrievers/global-retriever.test.ts — DELETE (if present)
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: assert the barrel no longer exports them
```

#### Deep file dependency analysis

- **`retrievers/index.ts`** — per `## Baseline Context`, every other export (`createVectorRetriever`, `createKeywordRetriever`, `createHybridRetriever`, `composeFilter`, `ParamBuilder`) MUST survive. The three surviving retrievers are consumed by `retriever-selection.ts:23-25` and by library users of the `@usetheo/rag/retrievers` subpath, which is unchanged.
- **`graph-retriever.ts`** also exported `queryAnchors`. Its importers must be verified as zero before deletion; the RED test asserts the whole module is unreferenced rather than trusting the barrel edit.

#### Deep Dives

- The two retrievers read `graph_entities` / `graph_edges` / `graph_community_reports` with raw SQL, not through `GraphStore`. Deleting them therefore does **not** narrow the `GraphStore` port — that is T2.4's job — and it does not touch the tables (D4).
- **Edge case — a library consumer importing `createGraphRetriever` from `@usetheo/rag/retrievers`.** The subpath survives; only two names leave it. Per D2 the npm channel is empty, so this is a structural break with zero measured consumers.

#### Tasks

1. Delete the two implementation files and any co-located tests.
2. Remove lines 22-23 from `retrievers/index.ts`.
3. Append the RED assertions.

#### TDD

```
RED:     retrievers_barrel_does_not_export_graph_or_global_factories() — imports * from packages/core/src/domain/retrievers/index.ts and asserts createGraphRetriever, createGlobalRetriever and queryAnchors are all undefined
RED:     retrievers_barrel_still_exports_the_three_survivors() — asserts createVectorRetriever, createKeywordRetriever, createHybridRetriever are all functions
RED:     graph_and_global_retriever_modules_are_absent() — asserts existsSync for both file paths returns false
RED:     no_source_references_the_deleted_retriever_factories() — greps packages/*/src for 'createGraphRetriever\|createGlobalRetriever\|queryAnchors' and asserts zero matches
GREEN:   Delete the two files and the two barrel lines
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag typecheck
```

#### Concurrency tests

(none — single-threaded)

This task deletes files and two export statements. No runtime behavior with shared state is introduced or modified.

#### Acceptance Criteria

- [ ] All four RED tests pass — oracle: `pnpm --filter @usetheo/rag test` exits 0
- [ ] `retrievers/index.ts` is exactly two lines shorter — oracle: `git diff --numstat -- packages/core/src/domain/retrievers/index.ts` reports `0` added and `2` deleted
- [ ] The three surviving retrievers still dispatch — oracle: the T1.1 test `request_without_strategy_still_defaults_to_vector()` still passes
- [ ] Pass: size — `retrievers/index.ts` ≤ 40 lines — oracle: `wc -l < packages/core/src/domain/retrievers/index.ts` returns ≤ 40
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

### T2.2 — Delete the LLM extractors and `select-extractor`; keep the heuristic extractor

#### Objective

Delete `llm-graph-extractor.ts`, `llm-entity-extractor.ts` and `select-extractor.ts` from `domain/extraction`, keep `graph-extractor.ts`, and narrow `extraction/index.ts` accordingly.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes the three extractor modules that only the flag-gated GraphRAG worker path reached, while keeping the heuristic extractor and the `Extraction` / `ExtractedEntity` / `ExtractedEdge` types.

**Why it is necessary now:** the roadmap's DoD lists `domain-extraction` as a whole directory to delete, and that is measurably wrong. `createHeuristicExtractor()` is called at `packages/api/src/server/handlers/documents.ts:240` in the OKF wiki materialization handler — live product the DoD itself protects (`ROADMAP-v9.md:204`: *"o re-export de `wiki` **permanece** — a wiki OKF é produto vivo, M24-M26"*) — and `wiki/okf-producer.ts:56` types its only parameter as `Extraction`. Deleting the directory would break the wiki. The three modules that go have no such caller: `createLlmGraphExtractor` and `DEFAULT_ENTITY_TYPES` are used only at `worker.ts:867,898` under `THEORAG_GRAPH_EXTRACTION_LLM`, `llm-entity-extractor.ts` has no importer outside its own directory, and `selectExtractor` has **zero** production importers at all.

#### Evidence

- `packages/api/src/server/handlers/documents.ts:32,240` — `createHeuristicExtractor().extract(sourceText)` in the live OKF materialization path.
- `packages/core/src/domain/wiki/okf-producer.ts:20,56` — `import type { Extraction }` and `buildOkfWikiPages(extraction: Extraction, …)`.
- `packages/api/src/worker.ts:49,867` — `createLlmGraphExtractor` under the LLM flag; `:50,896` `extractionSha`; `:51,898` `DEFAULT_ENTITY_TYPES`.
- `packages/core/src/domain/extraction/select-extractor.ts` — re-exported at `extraction/index.ts:27` and referenced only by its own unit test and `packages/core/tests/integration/eval/v7-m6-per-collection-extractor.integration.test.ts:47,268,269`.
- `ROADMAP-v9.md:204` — the wiki re-export is explicitly preserved.
- `.claude/rules/parsimony-ladder.md § Never on the chopping block` — a parsimony argument must not remove working functionality.

#### Files to edit

```
packages/core/src/domain/extraction/llm-graph-extractor.ts — DELETE
packages/core/src/domain/extraction/llm-graph-extractor.test.ts — DELETE
packages/core/src/domain/extraction/llm-entity-extractor.ts — DELETE
packages/core/src/domain/extraction/llm-entity-extractor.test.ts — DELETE
packages/core/src/domain/extraction/select-extractor.ts — DELETE
packages/core/src/domain/extraction/select-extractor.test.ts — DELETE
packages/core/src/domain/extraction/index.ts — narrow to the heuristic factory + the three types
packages/core/src/domain/extraction/graph-extractor.ts — KEEP; update the module docstring to say it now serves the OKF wiki, not GraphRAG ingest
packages/core/src/domain/pipeline/index.ts — EC-2: remove lines 120-127 (the four extraction re-exports) IN THIS TASK
packages/api/src/worker.ts — EC-2: remove the imports at :49-51 and the extractor construction at :867-898 IN THIS TASK (T3.1 keeps only the flag reads)
packages/core/tests/integration/eval/v7-m6-per-collection-extractor.integration.test.ts — DELETE
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: heuristic kept, LLM extractors gone
```

> **EC-2 — why the barrel and the worker import are edited here.** v1.0 deferred `pipeline/index.ts:120-127`
> to T2.4 and `worker.ts:49-51` to T3.1, which meant this task and T2.3 both shipped a tree incapable of
> typechecking. A three-task red window is indistinguishable from a botched deletion and masks any real
> regression introduced meanwhile. The same rule as EC-1 applies in the other direction: **the task that
> deletes a module also removes every re-export and every import of it**, so each commit is independently
> green.

#### Deep file dependency analysis

- **`extraction/index.ts`** — currently exports the heuristic factory, both LLM factories, `extractionSha`, `DEFAULT_ENTITY_TYPES`, `selectExtractor` and the shared types. After narrowing it exports `createHeuristicExtractor`, `type Extraction`, `type ExtractedEntity`, `type ExtractedEdge`, `type GraphExtractor` and `type SyncGraphExtractor`. `pipeline/index.ts:120-127` re-exports four of the removed names and is narrowed in T2.4; until then `pipeline/index.ts` will not compile, which is why T2.4 is a hard successor within this phase.
- **`graph-extractor.ts`** — per `## Baseline Context` this file is KEPT. Its docstring currently opens with *"ROADMAP.md M19 (GraphRAG Stage 1 …)"*, which becomes a documentation lie once GraphRAG is gone. Updating it is part of this task, not cosmetic: `.claude/rules/architecture.md` § 6 treats a module whose name and docs describe a deleted purpose as a leak.
- **`worker.ts`** — its imports at `:48-51` reference three removed names. T3.1 owns the worker edit; this task's typecheck will surface those errors and T3.1 closes them. The commit message records the expected transient error, mirroring T1.1 → T1.2.

#### Deep Dives

- **Why `GraphExtractor` (the port) survives.** `createHeuristicExtractor` returns `SyncGraphExtractor extends GraphExtractor`. Keeping the port is the return type, not a speculative abstraction — deleting it would force the factory's return type to be inlined for no gain. `pipeline/types.ts:48`'s `extractor?: GraphExtractor` field is a different matter: its only consumer is `extract-stage.ts`, so T2.4 removes the field while the type itself stays in `extraction`.
- **Edge case — an `Extraction` with zero entities.** `buildOkfWikiPages` already handles it (`okf-producer.test.ts` covers the empty case). Nothing in this task changes that behavior; the RED test below pins it so the deletion cannot silently alter the wiki path.

#### Tasks

1. Delete the three implementation files and their three co-located tests.
2. Delete the v7-M6 per-collection-extractor integration test, whose subject is `selectExtractor`.
3. Narrow `extraction/index.ts`.
4. Rewrite the `graph-extractor.ts` module docstring to name its surviving consumer.
5. Append the RED assertions.

#### TDD

```
RED:     heuristic_extractor_is_still_exported_and_callable() — imports createHeuristicExtractor from the narrowed extraction/index.ts and asserts extract('Alice met Bob in Berlin') returns an Extraction with entities.length > 0
RED:     okf_wiki_pages_still_build_from_a_heuristic_extraction() — feeds that Extraction to buildOkfWikiPages and asserts drafts.length > 0 (the live wiki path is intact)
RED:     okf_wiki_pages_handle_an_empty_extraction() — buildOkfWikiPages({entities:[],edges:[]}) returns [] without throwing
RED:     llm_extractors_and_select_extractor_are_absent() — asserts existsSync is false for llm-graph-extractor.ts, llm-entity-extractor.ts and select-extractor.ts
RED:     extraction_barrel_no_longer_exports_the_llm_names() — imports * from extraction/index.ts and asserts createLlmGraphExtractor, extractionSha, DEFAULT_ENTITY_TYPES and selectExtractor are all undefined
RED:     graph_extractor_docstring_no_longer_claims_graphrag_stage_1() — reads graph-extractor.ts and asserts its first 20 lines do not contain 'GraphRAG Stage 1'
RED:     okf_materialization_rejects_an_empty_source_collection() — EC-12: POSTs the OKF materialization route against a collection whose documents carry no raw_content and asserts 422 'empty_source' (documents.ts:237), pinning the guard that stops createHeuristicExtractor().extract('') from ever being reached
GREEN:   Delete the three modules and their tests; narrow both barrels; unwire the worker import; rewrite the docstring
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test -- src/domain/extraction src/domain/wiki && pnpm -r typecheck
```

#### Concurrency tests

(none — single-threaded)

`createHeuristicExtractor().extract()` is a synchronous pure function over a string; `buildOkfWikiPages` is a pure transform. The deleted LLM extractors were the only async members of this directory and they are removed, not modified.

#### Acceptance Criteria

- [ ] All six RED tests pass — oracle: `pnpm --filter @usetheo/rag test -- src/domain/extraction src/domain/wiki` exits 0
- [ ] `createHeuristicExtractor` is still reachable from the API handler — oracle: `grep -c "createHeuristicExtractor" packages/api/src/server/handlers/documents.ts` returns ≥ 2
- [ ] `domain/extraction` contains exactly two source files — oracle: `ls packages/core/src/domain/extraction/*.ts | grep -v '\.test\.' | wc -l` returns 2
- [ ] Pass: size — `extraction/index.ts` ≤ 20 lines — oracle: `wc -l < packages/core/src/domain/extraction/index.ts` returns ≤ 20
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] `pnpm -r typecheck` zero errors — **no transient failure is tolerated** (EC-2); this task removes its own re-exports and its own worker import
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

### T2.3 — Delete the community substrate and the two community routes; keep `GET /v1/collections/{id}/graph`

#### Objective

Delete `community-store.ts`, `community-detection.ts` and `community-report.ts`, remove the `/communities` and `/communities/{key}/report` routes from `handlers/graph.ts`, and keep the `/graph` route serving the wiki link-graph.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes 723 LOC of community machinery plus its two public read routes, and rewrites the surviving route's documentation to describe what it actually serves.

**Why it is necessary now:** ADR D6 splits the three routes on measurement. `/graph` calls `graphStore.listGraph`, which applies no `type` filter, while the always-on wiki stage writes into the same table — so it returns real data and must survive. The two community routes call `communityStore`, whose only producers (`communities-stage`, `community-reports-stage`, `community-detection`, `community-report`) are all deleted in this milestone, so they answer only `{communities: []}` and 404. Removing the routes is what makes `community-store.ts` callerless and therefore deletable; keeping them would instead force `community-store.ts` to stay alive to serve permanently-empty reads.

#### Evidence

- `packages/api/src/server/handlers/graph.ts:99` — `deps.graphStore.listGraph(scope, {level, limit})`, the KEPT route.
- `packages/core/src/domain/graph-store/graph-store.ts:256-318` — `listGraph` filters on `workspace_id` / `collection_id` only; the community key at `:280-285` is a correlated subquery that yields `NULL` when `graph_communities` is empty, so the route degrades gracefully.
- `packages/api/src/server/handlers/graph.ts:115` (`listCommunities`), `:132` (`getCommunityReport`) — the two REMOVED routes.
- `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:67,87` and `packages/api/src/worker-stage-executor.ts:306-319` — the ungated wiki feed that populates what `/graph` reads.
- `packages/core/src/domain/graph-store/community-detection.ts:15-18` — the sole import site of the three doomed dependencies.
- `packages/api/src/server/app.ts:707-712` — the mount, which keeps `graphStore` and loses `communityStore`.
- ADR D6 in this plan; `Blueprint §"D6 — Decide the `/v1/graph` endpoints explicitly; they are live, not dead"`.

#### Files to edit

```
packages/core/src/domain/graph-store/community-store.ts — DELETE
packages/core/src/domain/graph-store/community-store.test.ts — DELETE
packages/core/src/domain/graph-store/community-detection.ts — DELETE
packages/core/src/domain/graph-store/community-detection.test.ts — DELETE
packages/core/src/domain/graph-store/community-report.ts — DELETE
packages/core/src/domain/graph-store/community-report.test.ts — DELETE
packages/api/src/server/handlers/graph.ts — remove 2 routes, the community schemas, and communityStore from GraphRoutesDeps; rewrite the module docstring and the /graph OpenAPI description
packages/api/src/server/handlers/graph.test.ts — rewrite against the single-route, single-dep shape
packages/api/src/server/app.ts — drop createCommunityStore from the import (:29) and from the mount (:710)
packages/core/src/domain/graph-store/index.ts — EC-2: narrow to graph-store.ts IN THIS TASK
packages/core/src/domain/pipeline/index.ts — EC-2: remove lines 102-113 (the two community stages) and 119 (createCommunityStore) IN THIS TASK
packages/core/src/domain/pipeline/stages/communities-stage.ts — DELETE (its only consumer of detectCommunities dies here)
packages/core/src/domain/pipeline/stages/community-reports-stage.ts — DELETE (its only consumer of the report helpers dies here)
packages/api/src/worker-stage-executor.ts — EC-2: remove the communities (:363-371) and reports (:378-393) blocks IN THIS TASK
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: /graph 200, /communities 404
```

> **EC-2 — the two community stages moved into this task from T2.4.** `communities-stage.ts` and
> `community-reports-stage.ts` are the only importers of `detectCommunities` and the report helpers, so
> deleting those modules without deleting the stages leaves the tree red. Same rule as T2.2: the task that
> deletes a module deletes its importers and its re-exports, in one commit.

#### Deep file dependency analysis

- **`handlers/graph.ts`** — per `## Baseline Context` it has three routes, only two of which have OpenAPI `createRoute` defs; `/communities/{key}/report` is registered as a bare Hono handler. Removing it therefore changes no OpenAPI output, while removing `/communities` does — that OpenAPI diff belongs in the release note (D6 § Consequences). `GraphRoutesDeps` loses `communityStore`, which is what breaks `app.ts:710` and makes `community-store.ts` unreferenced.
- **`app.ts`** — the invariant is that `registerGraphRoutes` stays mounted under the same `if (options.pool !== undefined)` guard; only its deps object shrinks.
- **`community-detection.ts`** — deleting it is the precondition for T3.2's dependency removal. The RED test in T3.2 asserts the manifest, but the import must be gone first or the build breaks.

#### Deep Dives

- **The surviving route's documentation.** The module docstring currently opens *"M10 — GraphRAG explorer READ endpoints (the graph the ingestion built…)"* and the `/graph` OpenAPI description mentions *"Leiden community level for node coloring"*. Both become false: after this task the graph is fed exclusively by the wiki link stage, and no Leiden level is ever written. The `level` query parameter is kept (it is part of the published request contract and `listGraph` still accepts it) but its description is rewritten to say the community colouring is now always `null`. Shipping the old text would be the leak `.claude/rules/architecture.md` § 6 names.
- **Edge case — a collection with wiki pages but no communities.** This is now the ONLY case. `listGraph` returns nodes with `community_key: null` and the short-circuit at `graph-store.ts:300` returns `{nodes:[],edges:[]}` only when there are no entities at all. The RED test pins both.
- **Edge case — an existing client calling `/communities`.** It receives 404 from Hono's default handler. A 404 is a route removal, not a typed error, and the choice is intentional: a removed route is deliberately indistinguishable from a route that never existed.

#### Tasks

1. Delete the three community modules and their three tests.
2. Remove the two routes, their schemas and `communityStore` from `handlers/graph.ts`.
3. Rewrite the module docstring and the `/graph` OpenAPI descriptions.
4. Drop `createCommunityStore` from `app.ts`'s import and mount.
5. Rewrite `handlers/graph.test.ts`.
6. Append the RED assertions.

#### TDD

```
RED:     graph_route_returns_the_wiki_link_graph() — seeds graph_entities with a type='wiki_page' node via upsertEntities, then GET /v1/collections/{id}/graph returns 200 with nodes.length === 1 and nodes[0].community_key === null
RED:     graph_route_returns_empty_for_a_collection_with_no_entities() — GET on an empty collection returns 200 { nodes: [], edges: [] }
RED:     graph_route_still_requires_rag_read_scope() — a principal without rag:read receives 403 INSUFFICIENT_SCOPE
RED:     communities_route_is_gone() — GET /v1/collections/{id}/communities returns 404
RED:     community_report_route_is_gone() — GET /v1/collections/{id}/communities/{key}/report returns 404
RED:     openapi_document_has_no_communities_path() — the generated OpenAPI paths object has no key matching /communities
RED:     openapi_document_still_has_the_graph_path() — the paths object still has '/v1/collections/{id}/graph'
RED:     community_modules_are_absent() — existsSync is false for community-store.ts, community-detection.ts and community-report.ts
RED:     graph_handler_docstring_does_not_call_itself_a_graphrag_explorer() — reads handlers/graph.ts and asserts its first 20 lines do not contain 'GraphRAG'
RED:     graph_route_with_limit_zero_returns_an_empty_node_set() — EC-13: ?limit=0 passes intParam's non-negative check and reaches LIMIT 0; asserts 200 with {nodes:[],edges:[]} and NOT a 500
RED:     level_param_is_documented_as_inert() — EC-8: the generated OpenAPI description for the /graph 'level' query param states that it currently has no effect because community levels are no longer computed
GREEN:   Delete the three modules and the two stages; remove the two routes and the communityStore dep; narrow both barrels; rewrite the docs
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -- src/server/handlers/graph.test.ts tests/contract/graphrag-excision.contract.test.ts
```

#### Concurrency tests

(none — single-threaded)

The `/graph` handler issues one read query per request through the caller-owned pool and holds no state between requests. T2.3 removes two sibling handlers and three modules; it neither adds nor modifies any shared mutable state, lock, or transaction boundary. The pool's own concurrency semantics are untouched.

#### Acceptance Criteria

- [ ] All nine RED tests pass — oracle: `pnpm --filter @usetheo/rag-api test -- src/server/handlers/graph.test.ts tests/contract/graphrag-excision.contract.test.ts` exits 0
- [ ] `handlers/graph.ts` registers exactly one route — oracle: `grep -c "app.get('/v1/collections" packages/api/src/server/handlers/graph.ts` returns 1
- [ ] `createCommunityStore` appears zero times in production source — oracle: `grep -rn "createCommunityStore\|CommunityStore" packages/*/src` returns no lines
- [ ] `graphology` is no longer imported anywhere — oracle: `grep -rn "graphology\|seedrandom" packages/*/src` returns no lines
- [ ] The wiki write path is untouched — oracle: `git diff --name-only` does not list `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts`
- [ ] Pass: size — `handlers/graph.ts` ≤ 90 lines (down from 145) — oracle: `wc -l < packages/api/src/server/handlers/graph.ts` returns ≤ 90
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag-api test` green
- [ ] `pnpm -r typecheck` zero errors — **no transient failure is tolerated** (EC-2)
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

### T2.4 — Delete the three GraphRAG stages, narrow the `GraphStore` port, and narrow both barrels

#### Objective

Delete `extract-stage.ts`, `communities-stage.ts` and `community-reports-stage.ts`; remove `getCachedExtraction`, `putCachedExtraction`, `countByWorkspace` and the `CachedExtraction` type from `GraphStore`; narrow `graph-store/index.ts` and `pipeline/index.ts`.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes the three ingest stages whose gates can now never open, strips the three `GraphStore` members that only those stages used, and narrows the two barrels that re-export everything Phase 2 deleted.

**Why it is necessary now:** this is the task that makes the milestone's kept/deleted split coherent. `graph-store.ts` survives because the wiki calls `upsertEntities`/`upsertEdges` and `/v1/graph` calls `listGraph` — but three of its six interface members have no surviving caller, and an interface member with no implementation consumer is exactly the dead surface `/code-quality` flags. It runs last in the phase because it removes the exports that T2.1–T2.3 stopped using; doing it earlier would break the build in the middle of a phase rather than at its end.

#### Evidence

- `packages/api/src/worker-stage-executor.ts:324-329` (extract gate), `:363` (communities gate), `:378-383` (reports gate) — all three require `deps.graphExtraction === true`, which T3.1 removes.
- `packages/core/src/domain/pipeline/stages/extract-stage.ts:76,103` — the only callers of `getCachedExtraction` / `putCachedExtraction`.
- `packages/core/src/domain/graph-store/graph-store.ts:88` — `countByWorkspace`, referenced only by test stubs (no production importer).
- `packages/core/src/domain/graph-store/graph-store.ts:15,55-56,226-227` — the `ExtractedEntity`/`ExtractedEdge` import exists **only** to type `CachedExtraction`, so removing the cache removes the cross-module import entirely.
- `packages/core/src/domain/pipeline/index.ts:102-113` (community stages), `:119` (`createCommunityStore`), `:120-127` (extraction factories) — the barrel lines to remove; `:117` (`createGraphStore`) and `:92` (the wiki block) MUST stay.
- `packages/core/src/domain/pipeline/types.ts:48` (`extractor?`), `:52` (`graphExtraction?`) — the `PipelineDeps` fields to remove; `:50` (`graphStore?`) and `:55` (`reranker?`) stay.
- `packages/core/src/domain/pipeline/ingest.ts:131-133` — the library-side gated extract call.

#### Files to edit

```
packages/core/src/domain/pipeline/stages/extract-stage.ts — DELETE
packages/core/src/domain/pipeline/stages/extract-stage.test.ts — DELETE
packages/core/src/domain/pipeline/stages/communities-stage.ts — DELETE
packages/core/src/domain/pipeline/stages/community-reports-stage.ts — DELETE
packages/core/src/domain/pipeline/stages/types.ts — remove the ExtractResult type
packages/core/src/domain/graph-store/graph-store.ts — remove getCachedExtraction, putCachedExtraction, countByWorkspace, CachedExtraction and the extraction-types import
packages/core/src/domain/graph-store/index.ts — narrow to graph-store.ts only
packages/core/src/domain/pipeline/index.ts — remove lines 102-113, 119, 120-127; keep 92 and 117
packages/core/src/domain/pipeline/types.ts — remove extractor? and graphExtraction? from PipelineDeps; keep graphStore? and reranker?
packages/core/src/domain/pipeline/ingest.ts — remove the gated extract call at :131-133
packages/api/src/worker-stage-executor.ts — remove the three gated stage blocks; keep the wiki block at :306-319
packages/core/src/domain/pipeline/stages/wiki-link-stage.test.ts — drop the removed members from the GraphStore stub
packages/api/src/server/handlers/graph.test.ts — drop the removed members from the GraphStore stub
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: the narrowed port and barrels
```

#### Deep file dependency analysis

- **`graph-store.ts`** — the `GraphStore` interface goes from six members to three (`upsertEntities`, `upsertEdges`, `listGraph`). Every test stub that implements the port (`wiki-link-stage.test.ts:22-25`, `graph.test.ts:23-25`) must shed the removed members or TypeScript's excess-property checking fails. Removing `CachedExtraction` also removes the file's only import from `domain/extraction` (`:15`), which cleanly severs the last coupling between the two directories.
- **`pipeline/index.ts`** — this is the public `@usetheo/rag/pipeline` barrel and therefore a published-surface narrowing. The invariant from `## Baseline Context` is that `createGraphStore` / `GraphStore` (`:117`) and the whole wiki block (`:92`) survive; those are what `app.ts:29,709`, `worker.ts:882` and `documents.ts:29` import.
- **`worker-stage-executor.ts`** — the three removed blocks are `:324-341`, `:363-371`, `:378-393`. The wiki block at `:306-319` sits between the first two in the file and MUST come through byte-equivalent in behavior. Its guard is `stored.aborted !== true && doc.source_type === 'wiki' && deps.graphStore !== undefined` and it does **not** reference any removed flag, so no edit to it is required — only care not to disturb it.

#### Deep Dives

- **Ordering inside the task.** Remove the stage call sites (`worker-stage-executor.ts`, `ingest.ts`) before deleting the stage files, then narrow `PipelineDeps`, then narrow the port, then narrow the two barrels. Reversing that order produces a cascade of unresolved-import errors that hides real mistakes.
- **`countByWorkspace` is pre-existing dead code.** It has no production caller today, independent of this excision. Removing it here is in scope because it is part of the graph surface being narrowed, and because leaving a member alive solely so test stubs can implement it is the inverse of what the port is for.
- **Invariant to preserve (from `## Baseline Context`):** `createGraphStore(pool)` at `worker.ts:882` MUST remain unconditional. The wiki stage receives `deps.graphStore` and short-circuits on `undefined`; making the store conditional on any removed flag would silently disable the wiki link graph — the exact failure mode the roadmap's amendment item 1 identified.

#### Pseudo-code / Signatures

```pseudocode
-- packages/core/src/domain/graph-store/graph-store.ts (after)
export interface GraphStore {
  upsertEntities(scope: GraphScope, entities: readonly GraphEntityInput[]): Promise<Map<string,string>>
  upsertEdges(scope: GraphScope, edges: readonly GraphEdgeInput[]): Promise<number>
  listGraph(scope: GraphScope, opts: {level: number, limit: number}): Promise<GraphView>
}

# Example — the only two consumers after this milestone
wiki-link-stage.ts:67  -> graphStore.upsertEntities(scope, wikiPageNodes)
handlers/graph.ts:99   -> graphStore.listGraph(scope, {level, limit})
```

#### Tasks

0. **Security pre-flight (EC-6) — before removing `countByWorkspace`.** Run `grep -rn "countByWorkspace" packages/*/tests packages/*/src` and read every hit. `countByWorkspace` has no production caller but is described as a tenant-isolation helper; if any test proves "workspace B cannot see workspace A's graph rows" by comparing counts, that test is a **security assertion** and `.claude/rules/parsimony-ladder.md § Never on the chopping block` forbids deleting it for terseness. If such a test exists, either keep the method (three lines) or port the assertion to a direct SQL count in this same commit — never drop the coverage.
1. Remove the extract stage block from `worker-stage-executor.ts` and the gated call from `ingest.ts` (the two community stage blocks were removed in T2.3 per EC-2).
2. Delete `extract-stage.ts` and `extract-stage.test.ts` (the two community stages were deleted in T2.3 per EC-2).
3. Remove `ExtractResult` from `stages/types.ts`.
4. Narrow `PipelineDeps` (drop `extractor?`, `graphExtraction?`).
5. Narrow the `GraphStore` interface and its pg implementation; delete `CachedExtraction` and the extraction-types import.
6. Narrow `graph-store/index.ts` and `pipeline/index.ts`.
7. Update the two GraphStore test stubs.
8. Append the RED assertions.

#### TDD

```
RED:     graph_store_port_has_exactly_three_members() — a TypeScript structural test: an object literal with only upsertEntities/upsertEdges/listGraph satisfies GraphStore, and an object that also declares getCachedExtraction fails excess-property checking
RED:     wiki_link_stage_still_writes_nodes_and_edges() — runs wikiLinkStage against a stub GraphStore implementing only the three surviving members and asserts node_count > 0 and edge_count > 0
RED:     pipeline_barrel_still_exports_createGraphStore_and_the_wiki_helpers() — imports * from pipeline/index.ts and asserts createGraphStore, buildOkfWikiPages, parseWikilinks and createHeuristicExtractor are all defined
RED:     pipeline_barrel_no_longer_exports_the_graphrag_names() — asserts createCommunityStore, communitiesStage, communityReportsStage, extractStage, createLlmGraphExtractor, extractionSha and DEFAULT_ENTITY_TYPES are all undefined
RED:     stage_files_are_absent() — existsSync is false for extract-stage.ts, communities-stage.ts and community-reports-stage.ts
RED:     worker_stage_executor_still_runs_the_wiki_stage_ungated() — reads worker-stage-executor.ts and asserts it contains "doc.source_type === 'wiki'" and does NOT contain 'graphExtraction'
RED:     graph_store_no_longer_imports_from_extraction() — reads graph-store.ts and asserts zero occurrences of "../extraction/"
GREEN:   Remove the call sites, delete the stages, narrow the port, narrow both barrels
REFACTOR: None expected — every change is a removal
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

The deleted stages were sequential `await` steps inside the worker's per-document loop; the loop's own concurrency (one document at a time per worker, pg-boss controlling parallelism) is not touched. `wikiLinkStage` keeps its existing transaction semantics because neither its code nor its call site is edited — the RED test `worker_stage_executor_still_runs_the_wiki_stage_ungated()` pins exactly that.

#### Acceptance Criteria

- [ ] All seven RED tests pass — oracle: `pnpm -r test` exits 0
- [ ] `pnpm -r typecheck` reports zero errors except those `worker.ts` still holds until T3.1 — oracle: the only remaining errors name `packages/api/src/worker.ts`
- [ ] `GraphStore` declares exactly three methods — oracle: `grep -cE "^  (upsertEntities|upsertEdges|listGraph)\(" packages/core/src/domain/graph-store/graph-store.ts` returns 3, and `grep -c "CachedExtraction" packages/core/src/domain/graph-store/graph-store.ts` returns 0
- [ ] `packages/core/src/domain/pipeline/stages/` contains exactly six source files — oracle: `ls packages/core/src/domain/pipeline/stages/*.ts | grep -v '\.test\.' | wc -l` returns 6
- [ ] The wiki stage file is unmodified — oracle: `git diff --name-only` does not list `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts`
- [ ] Pass: size — `graph-store.ts` ≤ 240 lines (down from 321) — oracle: `wc -l < packages/core/src/domain/graph-store/graph-store.ts` returns ≤ 240
- [ ] Pass: size — `pipeline/index.ts` ≤ 105 lines (down from 135) — oracle: `wc -l < packages/core/src/domain/pipeline/index.ts` returns ≤ 105
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

## Phase 3: Flags, dependencies and the evidence surfaces

**Objective:** close the worker, shrink the manifest, and retire the tests and scenarios whose subject no longer exists.

### T3.1 — Remove the seven `THEORAG_GRAPH_*` flags and `parseTokenCap`

#### Objective

Strip the seven graph flags and the whole graph branch from `packages/api/src/worker.ts`, delete `parseTokenCap` from `graph-token-cap.ts`, rename that file to reflect what it still holds, and keep `createGraphStore(pool)` unconditional.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes the flag reads at `worker.ts:828,837,838,842,846,849-850,854`, the extractor construction at `:867-886`, the extraction-sha block at `:893-898`, and the `parseTokenCap` helper whose last two callers (the graph caps here and the router cap removed in T1.2) are gone.

**Why it is necessary now:** these are the last references to the deleted modules; until they go, `pnpm -r typecheck` cannot be clean. The rename matters because `graph-token-cap.ts` would otherwise keep a name describing a helper it no longer contains, while still hosting `isEnvFlagTrue` and `parseBatchSize` (`THEORAG_INGEST_BATCH_SIZE`), which have live non-graph callers — a file whose name lies about its contents is the `.claude/rules/architecture.md` § 6 leak in miniature.

#### Evidence

- `packages/api/src/worker.ts:828` (`THEORAG_GRAPH_EXTRACTION`), `:837` (`_EXTRACTION_LLM`), `:838` (`_COMMUNITIES`), `:842` (`_COMMUNITY_REPORTS`), `:846` (`_REPORTS_TOKEN_CAP`), `:849-850` (`_EXTRACTION_TOKEN_CAP`), `:854` (`_EXTRACTION_GLEANINGS`).
- `packages/api/src/worker.ts:882` — `createGraphStore(pool)`, wired unconditionally; MUST stay.
- `packages/api/src/graph-token-cap.ts:15-17` (`isEnvFlagTrue`), `:19-27` (`parseTokenCap`), `:37-43` (`parseBatchSize` for `THEORAG_INGEST_BATCH_SIZE`).
- `packages/api/src/server/providers/llm-provider-selection.ts:20` — a stale comment naming `THEORAG_GRAPH_COMMUNITY_REPORTS`.
- `.env.example` contains **zero** `THEORAG_GRAPH_*` occurrences (verified via `git show HEAD:.env.example`), and so do `docker-compose.yaml`, `docker-compose.deploy.yml` and `docs/` — so no operator-facing documentation needs updating. The verification closes the "unverified" note at `Blueprint §"Unresolved Questions"` item 3.

#### Files to edit

```
packages/api/src/worker.ts — remove the 7 flag reads, the extractor construction and the extraction-sha block; keep createGraphStore(pool) unconditional
packages/api/src/graph-token-cap.ts — RENAME to packages/api/src/env-flags.ts; delete parseTokenCap; keep isEnvFlagTrue and parseBatchSize
packages/api/src/graph-token-cap.test.ts — RENAME to env-flags.test.ts; drop the parseTokenCap cases
packages/api/src/server/app.ts — update the import path after the rename
packages/api/src/worker-stage-executor.ts — remove the graphExtraction/graphCommunities/graphCommunityReports deps fields (:77,:84,:94,:105)
packages/api/src/server/providers/llm-provider-selection.ts — remove the stale flag comment at :20
packages/api/dogfood/runner.ts — remove the graph flag reads at :286,:289,:292
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: no graph flag anywhere
```

#### Deep file dependency analysis

- **`worker.ts`** — per `## Baseline Context` the load-bearing invariant is that `createGraphStore(pool)` at `:882` remains unconditional, because `worker-stage-executor.ts:306` requires `deps.graphStore !== undefined` for the ungated wiki stage. Making it conditional on anything would disable the wiki link graph silently.
- **`graph-token-cap.ts` → `env-flags.ts`** — the rename touches two importers, `app.ts:70` and `worker.ts`. Both are edited in this task. `parseBatchSize` and `isEnvFlagTrue` keep their behavior and their tests.
- **`dogfood/runner.ts`** — its glob-based scenario discovery is unchanged; only the three flag reads go. T3.3 removes the scenarios themselves.

#### Deep Dives

- **Edge case — an operator with `THEORAG_GRAPH_EXTRACTION=true` set.** After this task the variable is unread; ingest proceeds with parse/chunk/embed/store plus the wiki stage. No warning is emitted, consistent with T1.2's reasoning: adding a warning path for a removed feature is new surface for something that no longer exists. The CHANGELOG is the notification channel.
- **Edge case — `THEORAG_INGEST_BATCH_SIZE`.** `parseBatchSize` survives untouched. The RED test pins it so the rename cannot silently drop it.

#### Tasks

0. **Importer sweep before the rename (EC-7).** Run `grep -rn "graph-token-cap" packages/` and treat the result as the authoritative importer list — not the two files this task names. `packages/api/dogfood/runner.ts:289` calls `isEnvFlagTrue` from that module and sits outside the api tsconfig include, so a missed import there surfaces only at `dogfood-run` time in the Final Phase, on the one gate that needs real Postgres and a real OpenAI key.
1. Remove the seven flag reads and the remaining graph branch from `worker.ts`.
2. Rename `graph-token-cap.ts` → `env-flags.ts`, delete `parseTokenCap`, keep the other two helpers; rename the test file and drop its `parseTokenCap` cases.
3. Update the import in **every** file the step-0 sweep returned.
4. Remove the three graph flags from `worker-stage-executor.ts`'s deps interface.
5. Remove the stale comment in `llm-provider-selection.ts`.
6. Remove the three flag reads from `dogfood/runner.ts`.
7. Append the RED assertions.

#### TDD

```
RED:     no_theorag_graph_flag_in_any_production_source() — greps packages/*/src and packages/api/dogfood/runner.ts for 'THEORAG_GRAPH' and asserts zero matches
RED:     parse_token_cap_is_gone() — asserts existsSync('packages/api/src/graph-token-cap.ts') === false AND that env-flags.ts exports no parseTokenCap
RED:     is_env_flag_true_and_parse_batch_size_survive_the_rename() — imports both from env-flags.ts; asserts isEnvFlagTrue('1') === true, isEnvFlagTrue('True') === false, and parseBatchSize('50') === 50
RED:     worker_wires_the_graph_store_unconditionally() — reads worker.ts and asserts 'createGraphStore(pool)' appears and is NOT inside any 'if (' whose condition mentions a flag; asserted textually by requiring zero occurrences of 'graphExtraction' in the file
RED:     wiki_ingest_still_feeds_the_graph_after_flag_removal() — an integration test ingesting a source_type='wiki' document with no THEORAG_* flags set, asserting graph_entities gains a type='wiki_page' row
GREEN:   Remove the flags and parseTokenCap; rename the file; update the two importers
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-api typecheck
```

#### Concurrency tests

(none — single-threaded)

Flag reads are synchronous `process.env` lookups performed once during worker composition. The removal deletes branches from a composition root; it adds no shared state and changes no locking. The worker's pg-boss concurrency configuration is not in any file this task edits.

#### Acceptance Criteria

- [ ] All five RED tests pass — oracle: `pnpm --filter @usetheo/rag-api test` exits 0
- [ ] `pnpm -r typecheck` exits 0 with no remaining errors anywhere — oracle: `pnpm -r typecheck` exits 0
- [ ] `THEORAG_GRAPH` appears zero times outside the CHANGELOG and the ADRs — oracle: `grep -rn "THEORAG_GRAPH" packages/ | grep -v dogfood/scenarios` returns no lines
- [ ] `createGraphStore(pool)` is still called in `worker.ts` — oracle: `grep -c "createGraphStore(pool)" packages/api/src/worker.ts` returns 1
- [ ] No file anywhere under `packages/` still names the old module (EC-7) — oracle: `grep -rn "graph-token-cap" packages/` returns no lines
- [ ] Pass: size — `env-flags.ts` ≤ 35 lines — oracle: `wc -l < packages/api/src/env-flags.ts` returns ≤ 35
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-api lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)

---

### T3.2 — Remove the three runtime dependencies and re-lock

#### Objective

Remove `graphology`, `graphology-communities-louvain`, `seedrandom` and `@types/seedrandom` from `packages/core/package.json`, regenerate `pnpm-lock.yaml` in the same commit, and prove the build and full suite are green without them.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** deletes four manifest entries and re-locks, then asserts by test that neither the manifest nor the lockfile still mentions them.

**Why it is necessary now:** T2.3 deleted `community-detection.ts`, the only file that imported all three. The blueprint's dependency finding is that this is the mechanic peers most often get wrong, and the peer that got it wrong is graphrag itself — `.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` claims a NetworkX removal while `.claude/knowledge-base/references/graphrag/packages/graphrag/pyproject.toml:48` still pins it and two modules still import it. Asserting the manifest AND the lockfile is what separates a real removal from a changelog claim.

#### Evidence

- `packages/core/package.json:166` (`"graphology": "^0.26.0"`), `:167` (`"graphology-communities-louvain": "^2.0.2"`), `:174` (`"seedrandom": "^3.0.5"`), `:184` (`"@types/seedrandom": "^3.0.8"`).
- `packages/core/src/domain/graph-store/community-detection.ts:15-18` — the sole import site, deleted in T2.3.
- `pnpm-workspace.yaml:8,10` — `minimumReleaseAge: 10080`, `trustPolicy: no-downgrade`. Both constrain additions; a pure removal does not disturb them, but the lockfile must still be regenerated.
- `Blueprint §"Coverage Corner 2 — Dependencies"` — the graphrag counter-example.
- `ROADMAP-v9.md:204` — *"`pnpm install` + build + suíte completa verdes sem eles"*.

#### Files to edit

```
packages/core/package.json — remove the four dependency entries
pnpm-lock.yaml — regenerated by pnpm install in the same commit
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: manifest AND lockfile assertions
```

#### Deep file dependency analysis

- **`packages/core/package.json`** — per `## Baseline Context` the `./rerankers` (`:88-91`) and `./pipeline` (`:116-119`) subpath exports MUST survive; only the four dependency lines change here (the `./query-classifier` subpath was removed in T1.2). `packages/core/scripts/check-dependencies.ts` (`pnpm test:deps`) already validates the manifest against actual imports and is part of the verification.
- **`pnpm-lock.yaml`** — regenerated, not hand-edited. A hand-edited lockfile is unverifiable.

#### Deep Dives

- **Why assert the lockfile and not just the manifest.** graphrag's failure was visible only by reading the manifest against the import graph. Here the analogous three-way check is: manifest has no entry, lockfile has no entry, and no source imports it. All three are asserted; any one alone can be true while the removal is incomplete.
- **Edge case — a transitive dependency also named `graphology-*`.** The lockfile assertion must match importer-level keys, not any substring, so a hypothetical transitive re-introduction under a different parent does not produce a false pass or a false fail. The test greps for the four exact package names as lockfile keys.

#### Tasks

1. Remove the four entries from `packages/core/package.json`.
2. Run `pnpm install` at the repo root to regenerate `pnpm-lock.yaml`.
3. Run `pnpm --filter @usetheo/rag build` and the full suite.
4. Append the RED assertions.

#### TDD

```
RED:     core_manifest_declares_none_of_the_three_graph_deps() — JSON.parse(packages/core/package.json); asserts dependencies and devDependencies have no key in {graphology, graphology-communities-louvain, seedrandom, @types/seedrandom}
RED:     lockfile_importer_section_declares_none_of_the_three_graph_deps() — EC-5: parses pnpm-lock.yaml, walks to importers['packages/core'].dependencies and .devDependencies (where DIRECT deps are keyed by bare name), and asserts none of the four names is present. The naive flat-`packages:` scan was rejected because pnpm keys that section as `name@version:`, so a regex requiring a colon after the bare name matches nothing whether or not the removal happened — an assertion that cannot fail is worse than no assertion, and it is exactly the graphrag failure mode this task cites
RED:     lockfile_has_no_remaining_graphology_entry_from_any_importer() — EC-5 companion: asserts no importer in the lockfile lists graphology or seedrandom, so a re-introduction under a different workspace package is caught too
RED:     no_source_imports_any_of_the_three() — greps packages/*/src for 'graphology' and 'seedrandom' and asserts zero matches
RED:     core_manifest_still_declares_the_rerankers_subpath() — asserts exports['./rerankers'] is present (D5 guard)
GREEN:   Remove the four manifest entries; regenerate the lockfile
REFACTOR: None expected
VERIFY:  pnpm install && pnpm --filter @usetheo/rag build && pnpm --filter @usetheo/rag test:deps && pnpm -r test
```

#### Concurrency tests

(none — single-threaded)

This task edits a manifest and a lockfile. No runtime code path is added or changed.

#### Acceptance Criteria

- [ ] All four RED tests pass — oracle: `pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts` exits 0
- [ ] A clean install succeeds — oracle: `pnpm install --frozen-lockfile` exits 0
- [ ] The core package builds — oracle: `pnpm --filter @usetheo/rag build` exits 0
- [ ] The dependency checker agrees — oracle: `pnpm --filter @usetheo/rag test:deps` exits 0
- [ ] Manifest and lockfile changed in the same commit — oracle: `git show --stat HEAD` lists both `packages/core/package.json` and `pnpm-lock.yaml`
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] No new dependency added — oracle: `git diff packages/*/package.json` shows only deletions in the dependency blocks

---

### T3.3 — Retire the eval and dogfood assets; record the removal in the CHANGELOG

#### Objective

Delete every eval harness, integration test and dogfood scenario whose subject is a removed strategy or a removed module; remove the corresponding npm scripts; record the row counts of the six surviving tables; and write the `[Unreleased] § Removed` CHANGELOG entry.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** removes the v8 eval family and six live dogfood scenarios, prunes the `eval:v8-*` scripts from `packages/core/package.json`, captures the graph-table row counts into the release log, and writes the public-facing removal note.

**Why it is necessary now:** these assets exercise code that no longer exists, so they cannot compile, let alone pass. The CHANGELOG entry is Unbreakable Rule 6 and a `cycle-review` hard gate. The row-count capture is what gives the deferred DROP slice a baseline — the blueprint's D4 recommends a pre-drop count, and although this milestone does not drop, recording the counts now is the cheap half of that recommendation and the honest answer to `## Unresolved Questions` Q3.

#### Evidence

- Eval harnesses referencing removed strategies: `packages/core/eval/run-v8-m1-hypothesis.ts:263,271`, `run-v8-m2-scale-law.ts:206,214`, `run-v8-m5-hierarchical.ts:167`, plus `run-v8-m6-posture.ts`, `run-v8-m8-northstar.ts`, `run-v8-scale-eval.ts`, `run-graphrag-baseline.ts`, `run-graphrag-global-gate.ts`.
- `packages/core/package.json` — the `eval:v8-m1`, `eval:v8-m2`, `eval:v8-m5`, `eval:v8-m6`, `eval:v8-m8`, `eval:v8-scale` scripts.
- Dogfood scenarios: `s015-graph-strategy/scenario.ts:67,76,82`, `s016-answers-strategy/scenario.ts:68,77,83`, `s017-global-sensemaking/scenario.ts:79,92,101,107`, `s018-real-global-sensemaking/scenario.ts:107,119,128,134`, `s019-router-observability/scenario.ts:106`, `s021-scale-observability/scenario.ts:148,159,167`.
- `packages/core/tests/integration/eval/v8-m6-posture.integration.test.ts:89,117,118` and the sibling v5/v6/v8 gate tests.
- `packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts` — asserts ADR 0006's structure; T0.1 kept that structure intact, so this test survives and is re-run rather than deleted.
- `.claude/rules/cycle-review.md § Hard gates` — CHANGELOG not updated despite production source changes is a BLOCKER.
- `.claude/knowledge-base/references/stripe-node/CHANGELOG.md:547` — the per-value, marker-prefixed removal entry this note is modelled on.

#### Files to edit

```
packages/core/eval/run-v8-m1-hypothesis.ts — DELETE (and the sibling v8 harnesses listed in Evidence)
packages/core/eval/run-graphrag-baseline.ts — DELETE
packages/core/eval/run-graphrag-global-gate.ts — DELETE
packages/core/package.json — remove the eval:v8-* and eval scripts that name deleted harnesses
packages/core/tests/integration/eval/ — DELETE every test whose subject is a removed strategy or module (enumerate by grep; keep v8-m3-verdict-adr)
packages/api/dogfood/scenarios/s015-graph-strategy/ — DELETE
packages/api/dogfood/scenarios/s016-answers-strategy/ — DELETE
packages/api/dogfood/scenarios/s017-global-sensemaking/ — DELETE
packages/api/dogfood/scenarios/s018-real-global-sensemaking/ — DELETE
packages/api/dogfood/scenarios/s019-router-observability/ — DELETE
packages/api/dogfood/scenarios/s021-scale-observability/ — DELETE
CHANGELOG.md — [Unreleased] § Removed entry
.claude/knowledge-base/releases/graph-table-row-counts-2026-07-26.md — (NEW) the pre-deferral baseline
packages/api/tests/contract/graphrag-excision.contract.test.ts — RED: no asset references a removed strategy
```

#### Deep file dependency analysis

- **`packages/api/dogfood/runner.ts`** — discovers scenarios by glob (`scenarios/s*/scenario.ts`), so deleting directories requires no manifest edit. The runner's own flag reads were removed in T3.1.
- **`packages/core/package.json` scripts** — removing a script that points at a deleted file is required; leaving it produces a command that fails with a module-not-found error, which is the `.claude/rules/error-handling.md` § 5 generic-failure anti-pattern applied to tooling.
- **`v8-m3-verdict-adr.integration.test.ts`** — this one is KEPT. Its subject is ADR 0006's *structure*, which T0.1 deliberately preserved. Deleting it would remove the guard that stops a future edit from rewriting a superseded decision record.

#### Deep Dives

- **The CHANGELOG entry's shape.** Following stripe-node's per-item discipline, the `§ Removed` entry enumerates: the two strategy values; the two `/v1/collections/{id}/communities*` routes; the `./query-classifier` subpath export; the nine environment flags; the four dependencies; and the six dogfood scenarios. It states plainly that the change is semver-major on the contract while the npm blast radius is zero-measured (D2), and it links ADR 0009.
- **The row-count capture.** `SELECT count(*)` on each of the six tables, plus a breakdown of `graph_entities` by `type` so the wiki-versus-GraphRAG split in the surviving rows is on record. The capture is `## Unresolved Questions` Q3's partial answer: it records what is measurable from a developer environment, and states explicitly that a production count is still outstanding.
- **Edge case — no Postgres available when the counts are taken.** Then the file records "not measurable in this environment" with the reason, rather than zeros. Recording a fabricated zero would be worse than recording the gap (Unbreakable Rule 3).

#### Tasks

0. **Check the scenarios NOT on the deletion list (EC-15).** Run `grep -rn "'graph'\|'global'" packages/api/dogfood/scenarios/` across ALL surviving scenarios, `s000-multisurface-parity` first — it asserts parity across API + SDK + MCP and would break silently if it iterates the strategy enum. Any surviving scenario that names a removed strategy is either updated in this task or added to the deletion list; neither outcome is acceptable to discover at `dogfood-run` time.
1. Enumerate by grep every remaining eval/test/scenario file referencing a removed strategy or module, and delete them (the v8 eval family already went in T1.2 per EC-1).
2. Remove the corresponding npm scripts from `packages/core/package.json`.
3. Capture the six row counts plus the `graph_entities` type breakdown into the release log.
4. Write the `[Unreleased] § Removed` CHANGELOG entry.
5. Append the RED assertions.

#### TDD

```
RED:     no_eval_or_dogfood_asset_references_a_removed_strategy() — greps packages/core/eval, packages/core/tests, packages/api/dogfood for "strategy: 'graph'" and "strategy: 'global'" and asserts zero matches
RED:     no_npm_script_points_at_a_deleted_file() — for each script in packages/core/package.json whose command names a path under eval/, asserts that path exists
RED:     changelog_unreleased_removed_section_names_the_two_strategies() — reads CHANGELOG.md, extracts the [Unreleased] § Removed block, and asserts it contains 'graph', 'global' and '0009'
RED:     dogfood_runner_discovers_only_surviving_scenarios() — runs the runner's glob discovery and asserts none of s015..s019 or s021 is returned
RED:     row_count_baseline_file_exists_and_names_all_six_tables() — asserts the release-log file exists and mentions graph_entities, graph_edges, graph_communities, graph_community_members, graph_community_reports and graph_extraction_cache
GREEN:   Delete the assets, prune the scripts, capture the counts, write the CHANGELOG entry
REFACTOR: None expected
VERIFY:  pnpm -r test && pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts
```

#### Concurrency tests

(none — single-threaded)

This task deletes test assets, edits a manifest's script block, and writes two Markdown files. No production runtime path is involved.

#### Acceptance Criteria

- [ ] All five RED tests pass — oracle: `pnpm -r test` exits 0
- [ ] `CHANGELOG.md` `[Unreleased] § Removed` is non-empty — oracle: the `changelog_unreleased_removed_section_names_the_two_strategies()` test passes
- [ ] Seventeen dogfood scenarios remain — oracle: `ls packages/api/dogfood/scenarios | wc -l` returns 17
- [ ] The ADR-structure gate survives — oracle: `packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts` still exists and is not in the deletion set
- [ ] The row-count baseline is recorded or its absence is explained — oracle: the release-log file exists and either lists six numbers or states the environment reason preventing it
- [ ] Pass: lint — `pnpm -r lint` reports zero warnings

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero errors
- [ ] `pnpm -r lint` zero warnings
- [ ] CHANGELOG.md updated under `[Unreleased] § Removed` (Unbreakable Rule 6)

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | ADR superseding 0006 with reversal evidence, what is removed, the semver-major cost, and the reopen condition (`ROADMAP-v9.md:202`) | T0.1 | ADR 0009 with a `## Verification` reopen section, bidirectional supersede links, and the falsification denial asserted by test |
| 2 | `graph` and `global` removed from the public enum, the OpenAPI document and the worker; a client sending `strategy:'graph'` gets a typed validation error, not a silent vector fallback (`ROADMAP-v9.md:203`) | T1.1, T3.1 | Seven enum sites narrowed with `REMOVED_STRATEGY_MESSAGE`; `graphWithVectorFallback` and both dispatch branches deleted; 422 asserted end to end on all three routes |
| 3 | The four nested `THEORAG_GRAPH_*` flags removed from the worker — measured as **seven**, not four | T3.1 | All seven flag reads deleted plus `parseTokenCap`; asserted by repo-wide grep |
| 4 | `domain-extraction`, `community-detection`, `select-extractor` and the `graph`/`global` retrievers removed (`ROADMAP-v9.md:204`) | T2.1, T2.2, T2.3 | Both retrievers, three extractor modules and three community modules deleted; the heuristic extractor kept because the OKF wiki calls it (ADR D5 reasoning applied to extraction) |
| 5 | The `pipeline/index.ts` barrel stops re-exporting `graph-store` and `extraction`, while the `wiki` re-export **remains** (`ROADMAP-v9.md:204`) | T2.4 | Barrel narrowed: `createCommunityStore` and the four extraction names removed; `createGraphStore` and the whole wiki block kept, asserted by test |
| 6 | `graphology`, `graphology-communities-louvain`, `seedrandom` removed; install + build + full suite green without them (`ROADMAP-v9.md:205`) | T3.2 | Four manifest entries removed, lockfile regenerated in the same commit, manifest + lockfile + import graph all asserted |
| 7 | The six graph tables — struck from the DoD on 2026-07-26, deferred to its own slice | D4, T3.3 | No migration written; the deferral and its prerequisite are recorded in ADR 0009, and the row counts are captured as the deferred slice's baseline |
| 8 | The two never-written ADR drafts (TRD-2 / TRD-15) are retired explicitly, not abandoned (`ROADMAP-v9.md:206`) | T0.1 | Declined in a dedicated ADR 0009 section, with a test asserting neither file exists — the honest discharge, since they were only audit suggestions |
| 9 | Major bump published with a release note naming the public-surface removal, and CHANGELOG under `§ Removed` (`ROADMAP-v9.md:207`) | T3.3 | Per-item `§ Removed` entry modelled on stripe-node, naming the strategies, the two routes, the subpath export, the flags, the deps and the scenarios; the semver framing is recorded as structural per D2 |
| 10 | Wiring triad: eval/dogfood suites referencing the removed strategies are updated or removed; a contract test proves the enum rejects `graph`/`global`; no orphan symbol survives (`ROADMAP-v9.md:208`) | T1.1, T2.1, T2.4, T3.3, Final Phase | Six dogfood scenarios and the v8 eval family deleted; `graphrag-excision.contract.test.ts` is the contract proof; `/code-quality` asserted clean of `dead_code_unallowlisted_typescript` in the Final Phase |
| 11 | Amendment item 1 — `graph-store` cannot be deleted; the wiki writes to it ungated | D4, D6, T2.4 | Module kept whole; only its three callerless interface members and its three GraphRAG-only siblings removed; `worker.ts:882` proven still unconditional by test |
| 12 | Amendment item 2 — `GET /v1/collections/{id}/graph` returns real wiki data; this is live public-API removal, not dead-code cleanup | D6, T2.3 | `/graph` KEPT and re-documented; the two community routes removed with their OpenAPI diff in the release note |
| 13 | Amendment item 3 — v8-M8 returned `NORTH_STAR_INCONCLUSIVE`; the ADR must argue carrying cost and record the eval as declined | D3, T0.1 | ADR 0009's basis is carrying cost; a test asserts "falsif" appears only inside the denial section |
| 14 | Amendment scope list includes `query-classifier` | D7, T1.2 | Router removed end to end because `routerPolicy` degenerates to a constant once graph/global are gone |
| 15 | Amendment scope list includes `rerankers` — **contradicted by measurement** | T1.2, T3.2 (ADR D5, Q1) | Kept, with the seven production call sites cited. The keep is *enforced*, not merely asserted: T1.2's acceptance criteria require `selectReranker` to still be wired in `app.ts` after the router removal, and T3.2's require the `./rerankers` subpath export to survive the manifest edit — two guards on the two tasks with any plausible reach into it. The divergence from the roadmap text is recorded in ADR D5, in `## Unresolved Questions` Q1, and here |
| 16 | Top risk 1 — attempt to measure npm consumers before publishing (`ROADMAP-v9.md:214`) | D2, T0.1 | Measured 2026-07-26: all four packages 404 on the registry at `0.0.0-rc.0`; recorded in ADR 0009 as zero-measured on npm and unmeasured at the edge |
| 17 | Top risk 2 — the reversal risks reacting to noise; the mitigation is a declared reopen condition | D3, T0.1, R6 | ADR 0009's `## Verification` section, plus the deferred table DROP which preserves the data a rebuild would need |
| 18 | Top risk 3 — verify graph row counts before any irreversible drop | T3.3, Q3 | Row counts for all six tables plus a `graph_entities` type breakdown captured into the release log; the production count is declared outstanding rather than assumed |

| 19 | EC-1 — the task removing `routerPolicy` must remove every file importing it, or `packages/core` is un-lintable for four tasks | T1.2 | The v8 eval family and its npm scripts moved from T3.3 into T1.2 |
| 20 | EC-2 — barrel narrowing deferred past the deleting task leaves three consecutive tasks unable to typecheck | T2.2, T2.3, T2.4 | Each deleting task now narrows its own barrels and unwires its own importers; both DoDs forbid a transient failure |
| 21 | EC-3 — the custom rejection message risks never reaching the 422 body | T1.1 step 0(a) | The formatter is read and pinned by a test **before** the enum edit; if it drops `message`, the formatter is fixed |
| 22 | EC-4 — the zod create-param key for an invalid **enum value** is likely not `message` | T1.1 step 0(b) | The mechanism is determined against the installed zod and recorded in the task's Deep Dives |
| 23 | EC-5 — the lockfile assertion cannot match a pnpm `name@version` key and would pass vacuously | T3.2 | Rewritten to walk `importers['packages/core']`, plus a companion assertion covering every importer |
| 24 | EC-6 — removing `countByWorkspace` risks deleting a tenant-isolation assertion | T2.4 step 0 | A security grep precedes the removal; if an isolation test depends on it, the method stays or the assertion is ported in the same commit |
| 25 | EC-7 — the `graph-token-cap.ts` rename did not enumerate `dogfood/runner.ts` | T3.1 step 0 | An importer sweep is the authoritative list, with an acceptance criterion asserting zero remaining references |
| 26 | EC-8 — `/graph`'s `level` param becomes provably inert | ADR D6, T2.3 | Decided explicitly: retained as the deferred slice's seam, documented as inert in the OpenAPI description, asserted by test |

**Coverage: 26/26 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `.claude/rules/architecture.md`); every file this plan names a budget for is within it
- [ ] `CHANGELOG.md` updated under `[Unreleased] § Removed` (Unbreakable Rule 6)
- [ ] Backward compatibility **deliberately broken** on the public retrieval contract, with ADR 0009 and the release note recording it (this is the one plan where the usual backward-compat criterion is inverted by design — D2)
- [ ] `/code-quality` reports neither `symbol_fabrication_typescript` nor `dead_code_unallowlisted_typescript`
- [ ] `pnpm install --frozen-lockfile` succeeds and `pnpm --filter @usetheo/rag build` exits 0 without the three removed dependencies
- [ ] The OKF wiki path is provably intact: a `source_type='wiki'` ingest still writes `type='wiki_page'` rows, and `GET /v1/collections/{id}/graph` still returns them
- [ ] **Runtime-metric proof** — this plan introduces no new counter. Its runtime evidence is the inverse: the integration workload in the Final Phase shows `graph_entities` gaining wiki rows with **no** `THEORAG_GRAPH_*` variable set, proving the surviving path does not depend on a removed flag
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND the PR has been merged, move this file to `.claude/knowledge-base/plans/completed/v9-m2-graphrag-excision-plan.md`. Associated artifacts stay in place per [`.claude/rules/audit-trail-rotation.md`](../../rules/audit-trail-rotation.md). NEVER move the plan before the PR is merged

## Failure scenarios

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:graph_entities` (DB, read path) | `listGraph` query fails mid-request (connection reset) after the excision | integration test with a pool whose client is terminated via `pg_terminate_backend` during the `GET /v1/collections/{id}/graph` call | The handler surfaces the error as a 5xx through the existing middleware; it MUST NOT be swallowed into an empty `{nodes:[],edges:[]}`, which would be indistinguishable from an empty collection (`.claude/rules/error-handling.md` § 2) |
| `postgres:graph_entities` (DB, write path) | The wiki link stage's `upsertEntities` fails during ingest | integration test injecting a `GraphStoreError` from a stub store into `wikiLinkStage` via `worker-stage-executor` | Ingest completes; the chunks are committed; the failure is logged non-fatally at `worker-stage-executor.ts:317-319`. The non-fatal swallow is pre-existing behavior and the test exists to prove the excision did **not** change it |
| `postgres` (DB, absent) | The API boots without a pool | existing coverage — `app.ts:707` guards the graph-route mount on `options.pool !== undefined` | `GET /v1/collections/{id}/graph` is not mounted and returns 404; no crash. The excision must not make the mount unconditional |
| HTTP client sending `strategy:'graph'` (public contract) | A stored client config still names a removed strategy | contract test posting `strategy:'graph'` to all three routes | 422 with `REMOVED_STRATEGY_MESSAGE`; never a 500, never a silent vector result. The 422 assertion is the Goal's metric |
| HTTP client calling `GET /v1/collections/{id}/communities` | A dashboard still polls the removed route | contract test issuing the request after T2.3 | 404 from the default handler; no 500, no empty-200 that would look like a valid empty result |
| `openai` (LLM provider) | Not applicable to the surviving paths this plan touches | — | The plan **removes** LLM call sites (`createLlmGraphExtractor`, the community-report generator, the query classifier) and adds none. Resilience of the surviving answer path is unchanged and is M3's remit (`ROADMAP-v9.md § M3`) |

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER Phase 3. The plan is NOT done until this chain passes.

**Objective:** prove the excision left a working system, not merely a compiling one.

### Execution

```
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm -r lint
pnpm -r test
pnpm --filter @usetheo/rag build
pnpm --filter @usetheo/rag test:deps
pnpm --filter @usetheo/rag test:pack
pnpm --filter @usetheo/rag-api test:integration
pnpm --filter @usetheo/rag test:integration
pnpm --filter @usetheo/rag-api dogfood-run
```

Then the audit gate:

```
/code-quality v9-m2-graphrag-excision
```

### Acceptance Criteria

- [ ] All test suites green (unit + contract + integration + dogfood)
- [ ] Coverage on changed files does not regress below the pre-milestone figure — oracle: compare the `packages/core` and `packages/api` coverage summaries against the `v0.0.0-rc.88` baseline; a milestone that only deletes code MUST NOT lower coverage
- [ ] Zero type errors — `pnpm -r typecheck` exits 0
- [ ] Zero lint warnings — `pnpm -r lint` exits 0
- [ ] `/code-quality` verdict ∈ {`PASS`, `PASS_WITH_CAVEATS`}, with zero `dead_code_unallowlisted_typescript` and zero `symbol_fabrication_typescript` findings
- [ ] Dogfood run returns `DOGFOOD_PASS` over the 17 surviving scenarios with zero regressions against the same-slice baseline
- [ ] **Excision proof (the Goal's metric)** — `pnpm --filter @usetheo/rag-api test -- tests/contract/graphrag-excision.contract.test.ts` exits 0 with every assertion from T0.1, T1.1, T1.2, T2.1, T2.2, T2.3, T2.4, T3.1, T3.2 and T3.3 present
- [ ] **Wiki-path proof** — an integration ingest of a `source_type='wiki'` document with **no** `THEORAG_*` graph variable set produces `type='wiki_page'` rows in `graph_entities`, and `GET /v1/collections/{id}/graph` returns them
- [ ] Failure scenarios green — every row of `## Failure scenarios` with a reproduction was exercised and the expected behavior observed
- [ ] Net LOC removed is recorded in the PR description — oracle: `git diff --shortstat main...HEAD`; the expected magnitude is roughly −2,100 production lines plus tests

### If Validation Fails

1. Identify which failures are caused by this plan's changes vs pre-existing (the `app.ts` size finding is known pre-existing debt owned by M9).
2. Fix all plan-caused failures before declaring the plan complete.
3. Re-run the validation chain to confirm fixes.
4. Pre-existing issues are logged but do NOT block plan completion (document them in the PR description).

## Absorbed MUST-FIX items (from /edge-case-plan)

> **Absorption status — all eight are resolved IN the owning task, not here.** This section is the audit
> record of what the edge-case review found; the fixes live in the task bodies above and in
> `## Coverage Matrix` rows 19-26. EC-1 → T1.2 `#### Files to edit` + its EC-1 note. EC-2 → T2.2 and T2.3
> `#### Files to edit` + their EC-2 notes, and both DoDs now forbid a transient typecheck failure.
> EC-3 / EC-4 / EC-14 → T1.1 task step 0. EC-5 → T3.2's two rewritten lockfile assertions. EC-6 → T2.4
> task step 0. EC-7 → T3.1 task step 0 + a new acceptance criterion. EC-8 → ADR D6's new closing
> paragraph + T2.3's `level_param_is_documented_as_inert()` test. The seven advisory-test items are folded
> into the TDD blocks of T0.1 (EC-9), T1.1 (EC-10, EC-11), T2.2 (EC-12), T2.3 (EC-13) and T3.3 (EC-15).

### EC-1 (auto-absorbed): Phase 1 leaves `packages/core` un-lintable for the whole of Phase 2
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.2 (consequences run through T3.3)
- **Family:** State
- **Scenario:** T1.2 deletes `domain/query-classifier` and `packages/core/eval/router-retriever.ts`, but `packages/core/eval/run-v8-m1-hypothesis.ts:271` and `run-v8-m2-scale-law.ts:214` also import `routerPolicy`, and those files are not deleted until T3.3. `packages/core`'s lint script explicitly globs `'eval/**/*.ts'` (`packages/core/package.json` § scripts.lint), so `pnpm -r lint` fails from T1.2 until T3.3 — across four intervening tasks.
- **Impact:** T1.2's own DoD (`pnpm -r lint` zero warnings) is unsatisfiable as written, and `.claude/rules/cycle-implement.md § Hard gates (per iteration)` requires a green suite and a clean linter **before commit**. The halt-loop stalls at T1.2 and the failure reads as a mistake rather than a planned sequence.
- **Suggested fix:** move the deletion of the v8 eval family (`run-v8-m1-hypothesis.ts`, `run-v8-m2-scale-law.ts`, `run-v8-m5-hierarchical.ts`, `run-v8-m6-posture.ts`, `run-v8-m8-northstar.ts`, `run-v8-scale-eval.ts`, `run-graphrag-baseline.ts`, `run-graphrag-global-gate.ts`) and their npm scripts from T3.3 into T1.2, so the task that removes `routerPolicy` also removes every file importing it.

### EC-2 (auto-absorbed): T2.2 and T2.3 both declare an expected typecheck failure, so three consecutive tasks cannot commit
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.2, T2.3, T2.4
- **Family:** State
- **Scenario:** T2.2's DoD tolerated a typecheck failure on `pipeline/index.ts` and `worker.ts` "closed by T2.4 and T3.1"; T2.3's DoD repeats the allowance. `pipeline/index.ts:120-127` re-exports four names T2.2 deletes, so the barrel breaks the moment T2.2 lands and stays broken through T2.3.
- **Impact:** the same hard-gate violation as EC-1, compounded — a three-task red window is indistinguishable from a botched deletion, and any real regression introduced in T2.3 is masked by the pre-existing red.
- **Suggested fix:** narrow the barrel **inside the task that deletes the module** — T2.2 removes `pipeline/index.ts:120-127` and `extraction/index.ts` in its own commit, T2.3 removes `pipeline/index.ts:102-113,119` and `graph-store/index.ts` in its own commit, leaving T2.4 responsible only for the stages, the `GraphStore` port and `pipeline/types.ts`.

### EC-3 (auto-absorbed): The custom Zod message risks never reaching the 422 body
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.1
- **Family:** Format
- **Scenario:** the plan asserts `REMOVED_STRATEGY_MESSAGE` on `RetrievalStrategySchema` *and* in the HTTP 422 body's `detail`, but never verifies that the existing error middleware propagates a zod issue's `message`. Middlewares commonly render `path: code` (`strategy: invalid_enum_value`) or a fixed `invalid_request` string, in which case the schema-level assertion passes while the client-facing one fails — or worse, the client sees a generic message and the milestone's whole thesis (a typed error that *names* the removal) is unmet.
- **Impact:** the Goal's named metric is half-satisfied, and the failure surfaces late — after the enum edit is already spread across seven files.
- **Suggested fix:** add a first step to T1.1 that reads the 422 formatter used by `POST /v1/retrievals` and pins the propagation with a test **before** editing the enum; if the formatter drops `message`, the fix belongs in the formatter, not in a per-schema workaround.

### EC-4 (auto-absorbed): `z.enum(values, { message })` is likely not the parameter key the installed zod honors
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.1
- **Family:** Format
- **Scenario:** the plan's pseudo-code passes `{ message: REMOVED_STRATEGY_MESSAGE }` as `z.enum`'s second argument. In zod 3 the enum's create-params historically carry `invalid_type_error` / `required_error` / `errorMap`, and an *invalid enum value* is not an invalid **type** — so the wrong key silently yields the default `"Invalid enum value. Expected 'vector' | 'keyword' | 'hybrid', received 'graph'"` and the exact-message assertion fails with a confusing diff.
- **Impact:** a debugging detour on the milestone's headline behavior, at the exact point where the plan's own test demands an **exact** string (`.claude/rules/testing.md` § 4.1).
- **Suggested fix:** T1.1 determines the correct mechanism against the installed zod version before writing the schema — most likely an `errorMap` returning the message for `invalid_enum_value` — and records the chosen mechanism in the task's Deep Dives.

### EC-5 (auto-absorbed): The lockfile assertion cannot match a pnpm lockfile key and would pass vacuously
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.2
- **Family:** Format
- **Scenario:** the RED test asserts zero lines matching `/^\s{2,}(graphology|graphology-communities-louvain|seedrandom|@types\/seedrandom):/`. pnpm lockfiles key packages as `name@version:` (e.g. `graphology@0.26.0:`), so the regex — which requires a colon immediately after the name — matches nothing whether or not the dependency was removed.
- **Impact:** this is precisely the graphrag failure mode the task cites as prior art (`.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` claims a removal the manifest contradicts). A green test would certify a removal that did not happen.
- **Suggested fix:** assert against the lockfile's `importers:` section for `packages/core` (where direct dependencies are listed by bare name) rather than the flat `packages:` section, and allow the `name@version` key form in the pattern.

### EC-6 (auto-absorbed): Removing `countByWorkspace` risks deleting a tenant-isolation assertion
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.4
- **Family:** Permission
- **Scenario:** `GraphStore.countByWorkspace` (`graph-store.ts:88`) has no production caller, but it is described as a tenant-isolation test helper. If any integration test proves "workspace B cannot see workspace A's graph rows" by comparing counts, removing the method removes that proof.
- **Impact:** `.claude/rules/parsimony-ladder.md § Never on the chopping block` forbids trading security coverage for terseness; a silently dropped isolation test in a multi-tenant product is the worst class of collateral deletion.
- **Suggested fix:** T2.4 greps `countByWorkspace` across `packages/*/tests` and `packages/*/src/**/*.test.ts` first; if any test asserts cross-workspace isolation with it, keep the method (it is three lines) or port the assertion to a direct SQL count in the same commit.

### EC-7 (auto-absorbed): The `graph-token-cap.ts` rename does not enumerate all importers
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1
- **Family:** Input
- **Scenario:** the task lists `app.ts:70` and `worker.ts` as the importers to update, but `packages/api/dogfood/runner.ts:289` calls `isEnvFlagTrue`, which lives in that same file. `runner.ts` is not compiled by `pnpm --filter @usetheo/rag-api typecheck` if the dogfood harness sits outside the tsconfig include, so the break surfaces only at `dogfood-run` time in the Final Phase.
- **Impact:** a late, environment-dependent failure on the one gate that needs real Postgres and a real OpenAI key — the most expensive place to discover a missing import.
- **Suggested fix:** T3.1 runs `grep -rn "graph-token-cap" packages/` and updates every hit, and its acceptance criteria assert zero remaining references to the old module specifier anywhere under `packages/`.

### EC-8 (auto-absorbed): `/v1/collections/{id}/graph` keeps a `level` query parameter that becomes provably inert
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.3
- **Family:** Input
- **Scenario:** `listGraph` uses `level` only to correlate a node against `graph_communities` (`graph-store.ts:280-285`). After this milestone nothing ever writes that table, so `level=0` and `level=99` return byte-identical responses with `community_key: null` throughout. The plan keeps the parameter and rewrites its description.
- **Impact:** the milestone would ship a documented public query parameter that structurally cannot change the response — the same "silent no-op public surface" defect it exists to remove, recreated one layer down. Leaving it undecided also lets a reviewer reasonably read the plan as inconsistent with its own thesis.
- **Suggested fix:** make the decision explicit in ADR D6 — either drop `level` from the route (and from `listGraph`'s options) now, or state in one sentence that it is retained-but-inert pending the wiki-store slice, with the OpenAPI description saying so verbatim.

