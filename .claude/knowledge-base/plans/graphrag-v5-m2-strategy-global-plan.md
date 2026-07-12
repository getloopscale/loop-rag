---
slug: graphrag-v5-m2-strategy-global
milestone_id: M2
roadmap: ROADMAP-v5.md
created_at: 2026-07-12
goal: Add strategy 'global' that answers corpus-level queries from M1 community reports, GATED on a global-sensemaking eval win or a documented NO-GO.
---

# Plan: GraphRAG v5 M2 — `strategy:'global'` (global-sensemaking retrieval over community reports)

> **Version 1.0** — Add a new retrieval `strategy:'global'` that embeds the query, cosine-ranks the
> M1 community reports (at the coarsest level), and returns the top-K report texts as `ScoredChunk`s —
> mapped to their source documents so the existing answer path + eval gate work unchanged. GATED: ship
> `strategy:'global'` selectable on `/v1/answers` ONLY if a multi-config eval proves it beats the best
> of {hybrid+rerank, graph-bounded} on the `global_sensemaking` stratum (win-rate ≥ 60%) with no
> local/multi-hop regression; otherwise close as a documented NO-GO (flag off, code retained) — a valid
> completion. Honest scope: this is "global over the top-K query-relevant community reports," NOT MS's
> whole-corpus map-reduce (Option B, deferred).

## Goal

> "Enable `/v1/answers` callers to select `strategy:'global'` so a corpus-level question is answered
> from the M1 community reports (cosine-ranked, returned as source-document-mapped `ScoredChunk`s that
> the existing answer path synthesizes), measured by `graphrag-global-gate.integration.test.ts`
> asserting `strategy:'global'` beats the best of {hybrid+rerank, graph-bounded} on the
> `global_sensemaking` stratum with win-rate ≥ 60% and no local/multi-hop regression — OR a
> `graphrag-v5-m2-gate-{date}.txt` NO-GO audit is written and the flag stays off."

## Context

ROADMAP-v5 M2 — the terminal must-have of the global-sensemaking spine. M0 detected communities; M1
summarized each into an LLM report + embedding. M2 answers the corpus-level questions ("what are the
themes?", "summarize the direction") that top-k vector RAG structurally cannot. Per the M2 discovery
blueprint, the honest minimal design is **Option A**: `strategy:'global'` is a `Retriever` over the
community reports (embedding-cosine selection), letting the existing Self-RAG/CRAG answer path do the
synthesis — the map-reduce collapsed into the answer LLM call. This fits our `ScoredChunk[]` primitive
and reuses the M22/M23 strategy threading with zero pipeline rewrite. It is GATED (evidence-first,
Rules 10/11): the eval decides GO/NO-GO; NO-GO is a valid, documented completion.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/contract/retrieval/strategy.ts` | 9 | `b832326` (2026-07-11) | `RetrievalStrategySchema` z.enum (canonical) | existing members unchanged; append `'global'` |
| `packages/sdk/src/types.ts` | ~200 | `1140c75` (2026-07-11) | SDK `RetrievalStrategy` union | append `'global'` in lockstep |
| `packages/mcp/src/tools.ts` | ~200 | `1140c75` (2026-07-11) | MCP tool schemas (2 enum literals) | append `'global'` at both :126 + :152 |
| `packages/api/src/server/handlers/retrievals.ts` | ~200 | `b832326` (2026-07-11) | `/v1/retrievals` OpenAPI schema | append `'global'` at :115 |
| `packages/api/src/server/handlers/answers.ts` | ~330 | `88ea4fb` (2026-07-11) | `/v1/answers` OpenAPI + handler | append `'global'` at :138 (openapi desc) |
| `packages/api/src/server/handlers/answers-stream.ts` | ~200 | `88ea4fb` (2026-07-11) | `/v1/answers/stream` schema | append `'global'` at :91 |
| `packages/core/src/domain/retrievers/global-retriever.ts` (NEW) | 0 | — | (NEW) — cosine over community reports | — |
| `packages/core/src/domain/retrievers/global-retriever.test.ts` (NEW) | 0 | — | (NEW unit) | — |
| `packages/core/src/domain/retrievers/index.ts` | ~25 | `cac692d` (2026-07-11) | retrievers barrel | existing unchanged; export the global retriever |
| `packages/api/src/server/providers/retriever-selection.ts` | 103 | `b832326` (2026-07-11) | dispatcher (`byStrategy`) | add `global` entry; inject embedder (already in opts) |
| `packages/core/eval/datasets/graphrag-stage1.json` | ~— | `5102f81` (2026-07-11) | eval dataset (2 cases/stratum) | add global_sensemaking cases (keep existing) |
| `packages/core/eval/run-graphrag-baseline.ts` | ~— | `5102f81` (2026-07-11) | single-config baseline runner | extend to a multi-config global gate (or a new gate module) |
| `packages/core/tests/integration/eval/graphrag-global-gate.integration.test.ts` (NEW) | 0 | — | (NEW) — the M2 GATE | — |
| `packages/core/tests/integration/retrievers/global-retriever.integration.test.ts` (NEW) | 0 | — | (NEW integration) | — |
| `CHANGELOG.md` | — | — | Public contract (Rule 6) | Append under `[Unreleased]` |

### Current callers / dependents

- **Symbol:** `RetrievalStrategySchema` in `packages/core/src/contract/retrieval/strategy.ts:8`
  - **Callers (production):** `retrieve-params.ts:37`, `answers.ts:69` (via schema ref), the 5 mirror literals (sdk/mcp/handlers)
  - **External:** yes — SDK + MCP + OpenAPI are consumed by other repos; append-only keeps back-compat.
- **Symbol:** `createDispatchingRetriever` in `packages/api/src/server/providers/retriever-selection.ts:69`
  - **Callers (production):** the answer/retrieval handlers' composition; `byStrategy: Record<RetrievalStrategy, Retriever>` is exhaustive → the enum append forces the new entry (compile-time guard).
  - **Callers (tests):** dispatcher tests with `overrides`.
- **Symbol:** `runEvaluation` in `packages/core/src/domain/eval/evaluator.ts:144`
  - **Callers:** `run-graphrag-baseline.ts` (single config today), the M20 gate test.
  - **External:** no.

### Domain glossary

- **global-sensemaking** — a corpus-level, aggregative query ("themes across the whole corpus") that top-k vector RAG cannot answer; the `global_sensemaking` eval stratum.
- **community report** — the M1 LLM summary (title/summary/findings) + embedding of a community; M2's retrieval source.
- **report-as-chunk** — a `ScoredChunk` whose text is a community report's content and whose `document_id` is mapped to a representative source document (so the answer path + gate work).
- **win-rate** — the fraction of `global_sensemaking` gold cases where `strategy:'global'` retrieves the gold better than the best comparison config.
- **NO-GO** — the documented, valid completion when the eval does not prove a win: an audit file + the flag/strategy left off.

### Architecture boundaries affected

- **domain (inner)** — new `global-retriever.ts` (implements the `Retriever` port; embeds the query via the injected `Embedder`, cosine over `graph_community_reports.embedding`, maps reports to source docs). DIP: pool + embedder injected.
- **contract** — `RetrievalStrategySchema` gains a member (append-only, back-compat).
- **interface (api/sdk/mcp)** — the enum mirror sites + the dispatcher. The answer path itself is unchanged (strategy already threaded — M22/M23).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/graphrag-v5-m2-strategy-global-blueprint.md` — the M2 deep-research (MS global search + our port/gate baseline + 5 ADRs + 4 gate gaps). Cited throughout.
- **Internal (M1):** `knowledge-base/plans/graphrag-v5-m1-community-reports-plan.md` — the reports M2 retrieves.
- **Reference (MS GraphRAG):** `references/graphrag/packages/graphrag/graphrag/query/structured_search/global_search/search.py:142-214` (map-reduce) — the technique M2 collapses into the answer path (Option A); `docs/query/global_search.md:48-50` (level guidance).
- **Internal (M20 analogue):** `packages/core/src/domain/retrievers/graph-retriever.ts` — the retriever shape M2 mirrors; `vector-retriever.ts:115-129` — the query-embed + cosine path M2 reuses.

## Objective

- [ ] `createGlobalRetriever({pool, embedder})` implements `Retriever`: query-embed → cosine over community reports (coarsest level) → top-K report-as-chunks mapped to source documents, workspace-scoped, fail-closed.
- [ ] `'global'` appended to the strategy enum across all 5 files (7 literals) + the dispatcher `byStrategy` entry.
- [ ] `strategy:'global'` selectable on `/v1/answers` (+ stream) end-to-end (contract test).
- [ ] The eval dataset gains `global_sensemaking` cases; a multi-config gate scores `global` vs {hybrid+rerank, graph-bounded}.
- [ ] The GATE decides GO (win-rate ≥ 60%, no local/multi-hop regression → ship selectable) or NO-GO (audit written, flag off, code retained). Full gate chain green; `/review` = READY_TO_MERGE.

## ADRs

### D1 — Option A: `strategy:'global'` as a community-report Retriever

- **Decision:** `strategy:'global'` is a `Retriever` that cosine-ranks community reports and returns report-as-chunks; the existing answer path synthesizes. NOT a separate map-reduce answer flow.
- **Rationale:** fits the `ScoredChunk[]` port + our primitive ("returns chunks; Agent/answer-path synthesizes"); reuses M1 embeddings + the answer path with zero pipeline rewrite (blueprint ADR-M2-1).
- **Alternatives considered:** Option B — true MS map-reduce answer flow — rejected for M2 (bypasses the port, whole new answer subsystem, returns an answer not chunks); deferred to a later milestone.
- **Consequences:** global-sensemaking answers over the top-K query-relevant reports (not whole-corpus); documented caveat.

### D2 — Embedding-cosine selection over M1 report embeddings

- **Decision:** embed the query (same path as the vector retriever — `embedder.embed` → `pgvectorToSql` → `<=>`), cosine-rank `graph_community_reports.embedding` (or `graph_communities.embedding`), take top-K.
- **Rationale:** reuses M1's embeddings + the proven vector-retriever cosine path; cheap (no per-community LLM rating, which M1's cache already fought).
- **Alternatives considered:** MS shuffle-all-reports (rejected — needs map-reduce to exceed one window); LLM-rated selection (rejected — cost).
- **Consequences:** selection is query-relevant top-K, not whole-corpus.

### D3 — Coarsest level for global themes

- **Decision:** retrieve reports at the coarsest community level (level 0, per M0's convention) by default.
- **Rationale:** global-sensemaking wants broad corpus themes → the fewest, broadest communities; finer levels dilute with sub-topics.
- **Alternatives considered:** all levels (rejected — dilution); a per-query level knob (deferred tuning).
- **Consequences:** M2 answers from the top-level community summaries; a level knob is a later addition.

### D4 — No pipeline rewrite (reuse M22/M23 strategy threading)

- **Decision:** M2 adds only the enum member (5 files/7 literals), the dispatcher `byStrategy` entry, and the retriever. The answer path is untouched — `strategy` already threads through `query.ts` → `retriever.retrieve` → the dispatcher.
- **Rationale:** the answer path synthesizes from whatever `ScoredChunk[]` the retriever returns (blueprint § answer path); the answer cache key already discriminates on strategy.
- **Alternatives considered:** a bespoke global answer endpoint (rejected — duplicates the answer path).
- **Consequences:** minimal surface; the `Record<RetrievalStrategy, Retriever>` exhaustiveness makes the enum append force the dispatcher entry (compile-time lockstep guard).

### D5 — Report-to-source-document mapping (gate + answer coherence)

- **Decision:** each returned report-as-chunk sets `document_id`/`document_name` to a representative source document derived from the report's provenance (`source_chunk_ids` → `chunks.document_id`, the document contributing the most chunks); the full source-document set is carried in `metadata`.
- **Rationale:** the answer path cites documents and the eval gate matches on `document_id` — a report must map to real source documents to be coherent + gate-able. Reconciles the blueprint's gate gap #4.
- **Alternatives considered:** `document_id` = the community id (rejected — not a real document; breaks the gate + citations); one chunk per source doc (rejected — hacky duplication).
- **Consequences:** a report represents its dominant source document for retrieval/citation; the gold global cases point at those source docs.

### D6 — GATED: multi-config eval; NO-GO is a valid completion

- **Decision:** extend the gate to score 3 configs — `strategy:'global'`, hybrid+rerank, graph-bounded — on the `global_sensemaking` stratum; GO iff `global` win-rate ≥ 60% vs the best of the other two AND no local_fact/multi_hop regression vs the committed baseline. Else NO-GO: write `graphrag-v5-m2-gate-{date}.txt`, keep the flag/strategy off, retain the code.
- **Rationale:** evidence-first (Rules 10/11); the eval is the load-bearing gate (arXiv:2506.05690 — GraphRAG often loses outside relational queries). NO-GO is a valid, documented completion (v3 M3/M5 precedent).
- **Alternatives considered:** ship unconditionally (rejected — violates the milestone's own GATE); compare vs the zeroed baseline only (rejected — the DoD requires {hybrid+rerank, graph-bounded}).
- **Consequences:** the runner must score multiple named configs (the evaluator supports it; the runner does not yet) + the dataset needs enough global cases for a meaningful win-rate.
- **Reconciliation (implemented):** the verdict gates on `globalGS > bestGS && localFactOk && multiHopOk` (all three, per this DoD). HONEST CAVEAT: `strategy:'global'` is OPT-IN — selected only for global queries and structurally returning no local/multi-hop chunks — so the `local_fact`/`multi_hop` no-regression criteria are CONSERVATIVE (they can never help a GO; they only guard against a global config that would also be a reasonable default). For a future GO re-run, consider gating an opt-in strategy on its OWN stratum only. The first LIVE gate (2026-07-12) produced **NO-GO** — over-determined by `globalGS 0.00 == bestGS 0.00` (the heuristic extractor forms no communities over the stage-1 corpus's single-sentence thematic docs). Valid, evidence-backed completion; audit: `knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt`.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `strategy:'global'` may LOSE the eval (GraphRAG often loses outside relational queries) | High | the GATE does its job — NO-GO is a valid, documented completion (flag off, code retained) | core |
| "Global over top-K reports" ≠ whole-corpus map-reduce (coverage cap at one answer window) | Medium | documented honestly (D1); Option B (true map-reduce) is a later milestone | core |
| The eval dataset is tiny (2 global cases at k=3) → coarse win-rate | Medium | expand `graphrag-stage1.json` with global_sensemaking cases for a meaningful ≥60% | core |
| Report-to-document mapping picks a wrong representative doc | Low | pick the document contributing the most provenance chunks; carry the full set in metadata (D5) | core |
| Enum append missed in one of 5 files → runtime/compile mismatch | Low | the `Record<RetrievalStrategy, Retriever>` exhaustiveness fails the build if the dispatcher entry is missing; a lockstep test asserts all 5 sites | core |

## Unresolved Questions

- Q1 — How many `global_sensemaking` gold cases are enough for a stable ≥60% win-rate? Resolved at plan time: expand to ≥ 5 global cases (the win-rate is coarse below that); documented in the gate audit.
- Q2 — Does the answer path's `document_id` citation need the FULL source-doc set, not just the representative? Resolved: representative in `document_id` (for the gate), full set in `metadata` (for richer citation later). (documented in D5.)
- Q3 — If GO, should the flag default on? Resolved: NO — ship selectable (opt-in `strategy:'global'`), never a default; the default strategy stays `'vector'`. (documented in D4.)

## Dependency Graph

```
Phase 0 (enum lockstep + dispatcher) ──▶ Phase 2 (answer e2e contract)
Phase 1 (global retriever + report→doc map) ──▶ Phase 2
                    │                              │
                    ▼                              ▼
Phase 3 (dataset + multi-config GATE) ──▶ Final Phase (integration validation + GO/NO-GO)
```

Phase 0 (enum) + Phase 1 (retriever) are parallel; Phase 2 (e2e) needs both; Phase 3 (gate) needs the retriever; the final phase runs the gate → GO/NO-GO.

---

## Phase 0: Strategy enum lockstep + dispatcher

**Objective:** Append `'global'` across the 5 enum sites + wire the dispatcher entry.

### T0.1 — Append `'global'` to the enum (5 files / 7 literals) + dispatcher

#### Objective
Add `'global'` to `RetrievalStrategySchema` + the 4 mirror files (sdk, mcp ×2, retrievals, answers, answers-stream) and add the `global` entry to `createDispatchingRetriever`'s `byStrategy`.

#### Why this step (action + reasoning)
1. **What this step does** — the append-only enum change (back-compat) + the dispatcher wiring, exactly as M22 added `'graph'`.
2. **Why it is necessary now** — the retriever (Phase 1) must be routable; the `Record<RetrievalStrategy, Retriever>` exhaustiveness forces the dispatcher entry once the enum has `'global'` (compile guard). Cited: blueprint § "strategy enum".

#### Evidence
blueprint § "strategy enum (5 mirror sites)"; `retriever-selection.ts:89` (`byStrategy`); the M22 `'graph'` precedent.

#### Files to edit
```
packages/core/src/contract/retrieval/strategy.ts:8 — append 'global'
packages/sdk/src/types.ts:29 — append 'global'
packages/mcp/src/tools.ts:126,152 — append 'global' (both)
packages/api/src/server/handlers/retrievals.ts:115 — append 'global'
packages/api/src/server/handlers/answers.ts:138 — append 'global' (+ openapi desc)
packages/api/src/server/handlers/answers-stream.ts:91 — append 'global'
packages/api/src/server/providers/retriever-selection.ts — add global to byStrategy + dispose
```

#### Deep file dependency analysis
- `strategy.ts` — the canonical enum; `retrieve-params.ts`/`answers.ts` schemas reference it (auto-update). Downstream: the dispatcher's `RetrievalStrategy` type.
- `retriever-selection.ts` — add `const globalBase = overrides?.global ?? createGlobalRetriever({ pool, embedder })`; add `global: globalBase` to `byStrategy`; forward dispose. Downstream: the answer/retrieval handlers.

#### Deep Dives
- **Invariants:** append-only (back-compat for SDK/MCP/OpenAPI consumers); the exhaustive Record fails the build if the entry is missing.
- **Edge cases:** an unknown strategy still defaults to `'vector'` (`params.strategy ?? 'vector'`).

#### TDD
```
RED:     strategy_enum_includes_global_across_all_sites() — a lockstep test grepping the 5 files (or importing each schema) asserts 'global' present
RED:     dispatcher_routes_global_to_the_global_retriever() — overrides.global stub, assert params.strategy='global' routes to it
GREEN:   append 'global' everywhere + dispatcher entry
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test && pnpm -r typecheck
```

#### Concurrency tests

(none — single-threaded) — enum + dispatcher wiring is pure configuration with no shared runtime state.

#### Acceptance Criteria
- [ ] `pnpm -r typecheck` green (the exhaustive Record compiles only with the dispatcher entry present).
- [ ] Lockstep test asserts `'global'` in all 5 enum sites (7 literals) — passes.
- [ ] Dispatcher routes `strategy:'global'` to the injected global retriever (asserted via `overrides`).
- [ ] Pass: `pnpm --filter @usetheo/rag lint` 0 warnings on changed files.

#### DoD
- [ ] Enum + dispatcher wired; typecheck + lockstep test green.

---

## Phase 1: Global retriever

**Objective:** `createGlobalRetriever` — cosine over community reports → report-as-chunks mapped to source docs.

### T1.1 — `global-retriever.ts` — query-embed cosine over reports + report→document mapping

#### Objective
`createGlobalRetriever({pool, embedder})` implements `Retriever`: embed `params.query`, cosine over `graph_community_reports.embedding` (coarsest level) scoped by workspace+collection, take `top_k`, map each report to a representative source document (via `source_chunk_ids`), return `ScoredChunk[]`.

#### Why this step (action + reasoning)
1. **What this step does** — the core M2 retriever, mirroring the M20 graph-retriever shape but reading reports + embedding the query (like the vector retriever), with the D5 report→document mapping.
2. **Why it is necessary now** — this is the routable behavior Phase 0 wired; the gate (Phase 3) scores it. Cited: `graph-retriever.ts` (shape), `vector-retriever.ts:115-129` (embed+cosine).

#### Evidence
blueprint § "graph retriever analogue" + "query embedder"; `vector-retriever.ts:5-10,115-129`; `graph-retriever.ts:61-123`; `community-store.ts` (report rows + `source_chunk_ids`).

#### Files to edit
```
packages/core/src/domain/retrievers/global-retriever.ts (NEW) — the retriever
packages/core/src/domain/retrievers/global-retriever.test.ts (NEW) — unit (mapping with fake pool + fake embedder)
packages/core/src/domain/retrievers/index.ts — export createGlobalRetriever
packages/core/tests/integration/retrievers/global-retriever.integration.test.ts (NEW) — real DB
```

#### Deep file dependency analysis
- `global-retriever.ts` (NEW) — needs `{pool, embedder}` (same seam as vector/graph). Downstream: the dispatcher (Phase 0).

#### Deep Dives
- **Query:** `embedder.embed(params.query)` → dimension-guard (EMBEDDINGS_DIM) → `pgvectorToSql` → cosine `1 - (r.embedding <=> $1::vector) AS score` over `graph_community_reports` (or `graph_communities` where `embedding IS NOT NULL AND level = 0`), scoped `workspace_id=$ AND collection_id=$`, `ORDER BY score DESC LIMIT top_k`.
- **Report→document mapping (D5):** for each returned report, resolve the representative document = `SELECT document_id, count(*) FROM chunks WHERE id = ANY(report.source_chunk_ids) GROUP BY document_id ORDER BY count DESC LIMIT 1`; set `ScoredChunk.document_id`/`document_name` to it; carry the full doc set in `metadata.source_document_ids`.
- **Invariants:** `top_k===0` or no reports → `[]` (fail-closed); `RetrieverError` on DB failure; each row validated via `ScoredChunkSchema`.
- **Edge cases:** a report with null embedding is excluded; a report whose source docs are all deleted → skip (no representative).

#### Pseudo-code / Signatures
```pseudocode
createGlobalRetriever({pool, embedder}).retrieve(params):
  if params.top_k == 0: return []
  vec = embedder.embed(params.query); guardDim(vec)
  rows = pool.query(
    "SELECT r.full_content AS text, r.report_sha, r.source_... , 1-(r.embedding<=>$1::vector) AS score
     FROM graph_community_reports r WHERE r.workspace_id=$2 AND r.collection_id=$3 AND r.embedding IS NOT NULL
     ORDER BY score DESC LIMIT $4", [pgvectorToSql(vec), ws, coll, top_k])
  for each row: doc = representativeDoc(row.source_chunk_ids); yield ScoredChunk{text, score, document_id: doc.id, ...}
  return validated chunks   # RetrieverError on failure
```

#### TDD
```
RED:     retrieve_returns_reports_ranked_by_cosine() — fake pool + fake embedder, assert order by score + report-as-chunk shape
RED:     maps_report_to_representative_source_document() — assert document_id = the doc with most provenance chunks; full set in metadata
RED:     empty_or_top_k_zero_returns_empty() (fail-closed)
RED:     db_failure_raises_RetrieverError() (negative case)
RED:     embed_dimension_mismatch_raises_RetrieverError() (negative case)
GREEN:   implement createGlobalRetriever
REFACTOR: extract representativeDoc helper
VERIFY:  pnpm --filter @usetheo/rag test global-retriever
```

#### Concurrency tests

(none — single-threaded) — the retriever issues read-only queries with no shared mutable state.

#### Acceptance Criteria
- [ ] `global-retriever.test.ts` passes 5/5 via `pnpm --filter @usetheo/rag test global-retriever`, incl. the two negative cases (typed `RetrieverError`).
- [ ] The integration test retrieves real reports ranked by cosine, workspace-isolated, mapped to source docs.
- [ ] Pass: `pnpm --filter @usetheo/rag test:coverage` 100% on `global-retriever.ts`; `lint` 0 warnings; `wc -l` ≤ 500.

#### DoD
- [ ] `createGlobalRetriever` exported + routable; unit + integration green.

---

## Phase 2: Answer-path e2e (contract)

**Objective:** `strategy:'global'` selectable end-to-end on `/v1/answers` (+ stream).

### T2.1 — e2e contract test: `/v1/answers` with `strategy:'global'`

#### Objective
Assert a `POST /v1/answers` with `strategy:'global'` routes to the global retriever and synthesizes an answer from community-report chunks (no pipeline rewrite).

#### Why this step (action + reasoning)
1. **What this step does** — a contract test proving the strategy threads end-to-end (the wiring triad: the answer handler → dispatcher → global retriever → answer synthesis).
2. **Why it is necessary now** — without it `strategy:'global'` is unproven at the API boundary. Cited: `answers.ts:327` (strategy passthrough), blueprint § "answer path".

#### Evidence
blueprint § "answer path — no change"; `answers.ts:69,138,327`; the M23 strategy-selection precedent.

#### Files to edit
```
packages/api/src/server/handlers/answers.test.ts (or the e2e suite) — add a strategy:'global' case
```

#### Deep Dives
- Uses the existing answer test harness with `overrides.global` (a stub retriever) so it is deterministic; asserts the request validates `strategy:'global'` and the dispatcher routed to global.

#### TDD
```
RED:     answers_accepts_and_routes_strategy_global() — POST with strategy:'global', assert 200 + the global retriever was called
GREEN:   (relies on Phase 0 + Phase 1)
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test answers
```

#### Concurrency tests

(none — single-threaded) — a request/response contract assertion.

#### Acceptance Criteria
- [ ] `answers_accepts_and_routes_strategy_global()` passes (200; global retriever invoked; answer synthesized from report chunks).
- [ ] `strategy:'global'` rejected values still 422 (schema back-compat).
- [ ] Pass: `pnpm --filter @usetheo/rag-api lint` no new warnings.

#### DoD
- [ ] e2e contract green; strategy selectable on `/v1/answers` (+ stream schema updated).

---

## Phase 3: Dataset + multi-config GATE

**Objective:** Expand the eval dataset + score `global` vs {hybrid+rerank, graph-bounded} on the global stratum → GO/NO-GO.

### T3.1 — Expand `global_sensemaking` cases + multi-config gate → GO/NO-GO audit

#### Objective
Add ≥ 3 more `global_sensemaking` cases to `graphrag-stage1.json`; write a gate that runs 3 configs (`global`, hybrid+rerank, graph-bounded) via `runEvaluation`, computes the `global_sensemaking` win-rate, and writes a GO or NO-GO audit; assert GO (≥60% + no regression) OR record NO-GO.

#### Why this step (action + reasoning)
1. **What this step does** — the evidence gate: the multi-config eval that ratifies or kills `strategy:'global'` (D6). Extends the single-config runner to multi-config (the evaluator already supports it).
2. **Why it is necessary now** — M2 is GATED; shipping `strategy:'global'` without the eval proof is the speculative expense the milestone forbids. Cited: blueprint § "eval + GATE" gaps 1-3; `evaluator.ts:144` (multi-config).

#### Evidence
blueprint § "eval + GATE (M2 is GATED)"; `graphrag-gate.integration.test.ts:74-88` (the win + audit pattern); `evaluator.ts:123-124` (`by_stratum`); dataset `graphrag-stage1.json`.

#### Files to edit
```
packages/core/eval/datasets/graphrag-stage1.json — add ≥3 global_sensemaking cases (report/theme gold → source docs)
packages/core/eval/run-graphrag-global-gate.ts (NEW) — multi-config runner (global vs hybrid+rerank vs graph-bounded)
packages/core/tests/integration/eval/graphrag-global-gate.integration.test.ts (NEW) — the GATE
```

#### Deep file dependency analysis
- the gate runner uses `runEvaluation(dataset, [globalConfig, hybridRerankConfig, graphConfig], deps)` and reads `by_stratum['global_sensemaking']` per config.

#### Deep Dives
- **Win-rate:** per global case, `global` "wins" if its `global_sensemaking` recall_at_k (or mrr) for that case exceeds the max of the two comparison configs; win-rate = wins / global-cases; GO iff ≥ 0.60 AND `local_fact`/`multi_hop` means do not regress vs the committed baseline.
- **NO-GO:** write `knowledge-base/audits/graphrag-v5-m2-gate-{date}.txt` with the per-config per-stratum numbers + the verdict; keep `strategy:'global'` off (documented).
- **Invariants:** the gate is deterministic (stub embedder + a fixed dataset); real OpenAI only if the harness uses it (the existing harness uses a live config — reuse its determinism approach).
- **Edge cases:** a tie counts as not-a-win (strict >).

#### Pseudo-code / Signatures
```pseudocode
report = runEvaluation(dataset, [global, hybridRerank, graphBounded], deps)
wins = count(case in global_cases where global.byCase[case].recall > max(hybridRerank, graphBounded))
winRate = wins / len(global_cases)
noRegress = global.local_fact >= baseline.local_fact AND global.multi_hop >= baseline.multi_hop
verdict = (winRate >= 0.60 AND noRegress) ? "GO" : "NO-GO"
writeAudit("graphrag-v5-m2-gate-{date}.txt", verdict, numbers)
```

#### TDD
```
RED:     global_gate_scores_three_configs_and_writes_a_verdict() — run the gate, assert a GO/NO-GO audit file is written with per-config global_sensemaking numbers
RED:     gate_verdict_is_GO_only_when_winrate_ge_60_and_no_regression() — assert the verdict logic (with a controlled dataset/configs)
GREEN:   implement the multi-config runner + gate
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag test:integration graphrag-global-gate
```

#### Concurrency tests

(none — single-threaded) — the eval runs configs sequentially over a fixed dataset.

#### Acceptance Criteria
- [ ] The gate runs 3 configs and writes `graphrag-v5-m2-gate-{date}.txt` with per-config `global_sensemaking` numbers + a GO/NO-GO verdict (asserted).
- [ ] The verdict logic is correct: GO iff win-rate ≥ 0.60 AND no local/multi-hop regression (asserted with a controlled fixture).
- [ ] If GO: `strategy:'global'` ships selectable. If NO-GO: the audit is the deliverable, flag/strategy off, code retained.
- [ ] Pass: `test:coverage` ≥ 90% on the gate runner; `lint` 0 warnings.

#### DoD
- [ ] The gate is green (a verdict is produced + asserted); GO ships selectable OR NO-GO audit written.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v5 M2 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `strategy:'global'` behind the `Retriever` port; composes with rerank/filter/recency; no pipeline rewrite | T0.1, T1.1 | global retriever + dispatcher; answer path untouched |
| 2 | Selectable e2e on `/v1/answers` + `/v1/answers/stream` (contract test) | T0.1, T2.1 | enum in both handlers + e2e contract test |
| 3 | Eval on the global_sensemaking stratum: win-rate ≥ 60% vs {hybrid+rerank, graph-bounded}; no local/multi-hop regression | T3.1 | multi-config gate + expanded dataset |
| 4 | If the gate fails: NO-GO audit; flag off; code retained | T3.1 | GO/NO-GO audit; strategy off on NO-GO |
| 5 | Report-to-source-document coherence (answer citations + gate matchability) | T1.1 | D5 report→document mapping |
| 6 | Model-B isolation on the report reads | T1.1 | workspace+collection scoped cosine query + integration isolation |

**Coverage: 6/6 functional requirements covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag test` + `test:integration` + `pnpm --filter @usetheo/rag-api test` green.
- [ ] Zero type errors — `pnpm -r typecheck` (the exhaustive Record proves the enum lockstep).
- [ ] Zero lint warnings — `pnpm -r lint` on changed files.
- [ ] File-size budget respected (every changed file ≤ 500 lines).
- [ ] CHANGELOG.md updated under `[Unreleased]`.
- [ ] Backward compatibility preserved (enum append-only; default strategy stays `'vector'`; `strategy:'global'` never a default).
- [ ] **Gate verdict recorded** — a `graphrag-v5-m2-gate-{date}.txt` audit exists with the GO/NO-GO decision + per-config numbers.
- [ ] **Plan archived** after `/review` = READY_TO_MERGE AND PR merged.

## Failure scenarios (external I/O — Postgres + embedder)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `embedder` (query embed) | embed throws / wrong dim | fake embedder rejecting / returning wrong length | typed `RetrieverError` (dimension guard) — the dispatcher's graph-style fallback MAY fall back to vector; asserted |
| `postgres` (report cosine read) | DB error during the cosine query | broken pool (integration) / rejecting fake (unit) | typed `RetrieverError`; the dispatcher fallback returns vector results (no crash) |
| `postgres` (report→doc mapping) | a report's source docs all deleted | seed a report whose source chunks' docs are removed | that report is skipped (no representative), others still returned |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Prove the full M2 chain + produce the GO/NO-GO verdict.

### Execution
1. `pnpm -r typecheck && pnpm -r lint` — green (enum lockstep compiles).
2. `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` — unit + contract green (retriever, dispatcher routing, answers e2e).
3. `THEORAG_PG_URI=... pnpm --filter @usetheo/rag test:integration` — global-retriever isolation + the multi-config GATE green (a verdict written).
4. Read `knowledge-base/audits/graphrag-v5-m2-gate-{date}.txt` — GO (ship selectable) or NO-GO (flag off, code retained).
5. `/code-quality` PASS on the new modules.

### Done when
- All green AND the gate verdict is recorded AND (GO → `strategy:'global'` selectable e2e) OR (NO-GO → audit + flag off) AND `/review` = READY_TO_MERGE.
