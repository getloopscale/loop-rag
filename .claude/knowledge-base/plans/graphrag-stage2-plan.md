---
slug: graphrag-stage2
milestone_id: M20
created_at: 2026-07-10
goal: Ship a gated graph retriever (query-anchored entity-linking + bounded recursive-CTE traversal behind the Retriever port) only if it beats the M19 per-stratum baseline on a relational stratum; otherwise record an evidence-backed NO-GO.
---

# GraphRAG Stage 2 — graph retriever (recursive-CTE, bounded hop), GATED on the M19 eval

## Goal

Ship `createGraphRetriever(): Retriever` — a bounded, query-anchored graph-expansion retriever — only when re-running the M19 stratified harness proves it beats the recorded baseline on a relational stratum (global_sensemaking or multi_hop); verified by a real-Postgres eval test that compares per-stratum metrics against `graphrag-stage1-baseline.json` and asserts a strictly-better relational number (else the milestone closes NO-GO with the evidence).

## Context

This plan implements **M20** of `ROADMAP.md` — Stage 2 of the GraphRAG staged build, gated by M19's recorded baseline (blueprint `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md`, `/discover-confidence` SHIPPABLE 98.2, ADR D3 prove-before-build). M19 shipped the store, the cheap extractor, and the stratified baseline (`.claude/knowledge-base/implementations/graphrag-stage1-implementation.md`); the recorded baseline has real headroom — `global_sensemaking` recall 0.0 and `multi_hop` mrr 0.42 — so a graph win is demonstrable, not pre-saturated.

The retriever is **query-anchored, not embedding-anchored**: M19 left `graph_entities.embedding` null (kept Stage 1 cheap), so the entry point matches query n-grams against `graph_entities.normalized_name` (case-insensitive, so lowercase questions still anchor), seeds the matched entities, traverses `graph_edges` up to a **fixed, config-capped hop budget (1-2)** with a recursive CTE, and returns the chunks those edges carry (`source_chunk_ids`). This connects, e.g., `beta inc → acme corp → berlin` to answer a multi-hop question — the canonical GraphRAG win — while staying a bounded expansion, NOT open-ended multi-hop orchestration (`ROADMAP.md § Out of scope`, ratified 2026-07-10: bounded retrieval-quality is in-scope; the hop budget is hard-capped in config + asserted in tests).

Complies with `rules/architecture.md` (implements the existing `Retriever` DIP port; pg imported as a type; SQL in the adapter), `rules/testing.md` (real-Postgres integration for the traversal boundary; hermetic unit for the CTE/n-gram builders), `rules/parsimony-ladder.md` (reuse the M19 store + extractor + eval harness — no new dep), and `rules/error-handling.md` (typed errors; fail-closed to an empty result so `strategy:'graph'` never crashes a query).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/core/src/domain/retrievers/graph-retriever.ts` | 0 (NEW) | — | `createGraphRetriever` implementing the `Retriever` port: query n-gram → entity seed → recursive-CTE hop → chunks. |
| `packages/core/src/domain/retrievers/graph-retriever.test.ts` | 0 (NEW) | — | Hermetic unit tests for the n-gram builder + hop-budget cap (no DB). |
| `packages/core/src/domain/retrievers/index.ts` | 35 | dd3da91 | Retrievers barrel. ADD `createGraphRetriever` + options export. |
| `packages/core/src/domain/retrievers/types.ts` | 76 | dd3da91 | `Retriever` port (L24-28) — the contract the graph retriever satisfies (unchanged; read-only reference). |
| `packages/core/tests/integration/retrievers/graph-retriever.integration.test.ts` | 0 (NEW) | — | Real-PG: seed graph, assert traversal returns the connected gold chunk + workspace isolation + hop-budget bound. |
| `packages/core/tests/integration/eval/graphrag-gate.integration.test.ts` | 0 (NEW) | — | The GATE: run the M19 harness with the graph retriever, compare per-stratum vs the committed baseline, assert a relational win (or record NO-GO). |

### Current callers / dependents

- `Retriever` port (`packages/core/src/domain/retrievers/types.ts:24`) is consumed by the eval harness (`runLiveEvaluation`) and the api retrieval handler; a new retriever is additive — no existing caller changes. The graph retriever's production caller is the eval gate test (T1.2) in Stage 2; a `strategy:'graph'` API wiring is deferred to a follow-up (YAGNI — Stage 2 proves the retrieval win; the API surface is only worth adding once GO is confirmed).
- M19 store (`packages/core/src/domain/graph-store/graph-store.ts`) + tables `graph_entities`/`graph_edges` (migration 0018) — read by the traversal (no schema change).
- M19 extractor (`packages/core/src/domain/extraction/graph-extractor.ts`) — the normalization (`normalize`) is reused so query n-grams match stored `normalized_name` consistently.
- Committed baseline `packages/core/eval/baselines/graphrag-stage1-baseline.json` — the reference the gate compares against.

### Domain glossary

- **Query anchor** — a query n-gram (1-2 tokens, normalized) that matches a `graph_entities.normalized_name` in scope; the traversal seed.
- **Hop budget** — the fixed maximum recursive-CTE depth (default 2, config-capped ≤ 3). A bounded expansion, never open-ended reasoning.
- **Traversal chunk** — a chunk id appearing in `source_chunk_ids` of an edge reached within the hop budget; the retriever's candidate result.
- **Relational win** — a strictly-higher per-stratum metric (recall or mrr) for the graph retriever vs the baseline on `global_sensemaking` or `multi_hop`.
- **NO-GO** — the gate outcome when no relational win is found; a valid, evidence-backed milestone completion (the retriever is not wired into the API).

### Architecture boundaries affected

- **Domain → infrastructure (DIP):** the graph retriever implements the domain `Retriever` port; it holds a `Pool` (injected) and issues SQL — the same boundary the existing vector/keyword/hybrid retrievers occupy (`rules/architecture.md § 2`). No new port.
- **No pipeline change, no API change** in this milestone (YAGNI): the retriever is exercised through the eval harness; the `strategy:'graph'` HTTP wiring is a deferred follow-up gated on GO.
- **Package:** `looprag` (`packages/core`).

## Prior Art & Related Work

- **Internal blueprint:** `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` — Corner 4 (LightRAG retrieval starts with a scoped lookup then expands one bounded hop; `.claude/knowledge-base/references/lightrag/lightrag/operate.py`), and the recursive-CTE-over-cypher recommendation (`.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/indices/property_graph/sub_retrievers/cypher_template.py` shows the cypher path this plan deliberately avoids).
- **In-repo reuse:** the `Retriever` port + `ScoredChunk` contract (the graph retriever returns the same shape as vector/keyword/hybrid); the M19 store + extractor `normalize`; the M19 eval harness + committed baseline.

## Dependencies

No new runtime dependency (reuses `pg`, `drizzle-orm` already declared; enforced by T1.1 DoD via `git diff package.json`).

| Dependency | Version (installed) | Why reused | Rule 9 |
|---|---|---|---|
| `pg` | already declared | the driver for the recursive-CTE traversal query | reuse — no new dep |
| `drizzle-orm` | already declared | table references (read-only) | reuse — no new dep |

CVE posture: no new dependency ⇒ no new CVE surface.

## ADRs

### D1 — Query-anchored entity-linking entry (not embedding-anchored)

**Decision:** the graph retriever tokenizes the query, builds normalized 1-2-grams, and matches them case-insensitively against `graph_entities.normalized_name` (scoped by workspace + collection) to seed the traversal — it does NOT embed the query or entities.

**Rationale:** M19 left `graph_entities.embedding` null to keep Stage 1 cheap; a term-anchored entry needs no entity embeddings and no embedder call, is deterministic (reproducible eval), and directly realizes the multi-hop win (`beta inc` → `acme corp` → `berlin`). Reuses the M19 extractor's `normalize` so query grams and stored names cannot drift.

**Alternatives considered:** (a) embed entities + vector-first entry (blueprint's richer design) — rejected for Stage 2: requires backfilling entity embeddings (embedder cost + a migration of data), premature before the win is proven. (b) full-text match query → chunks then expand — rejected: that is just keyword retrieval with extra steps; the graph value is entity-to-entity traversal.

**Consequences:** queries with no proper-noun anchor (pure common-noun sensemaking questions) seed nothing and the graph returns empty for them — an honest limitation that the per-stratum gate measures (it may yield NO-GO on global_sensemaking; the multi_hop stratum is where the win is expected).

### D2 — Bounded hop budget, hard-capped (anti-orchestration guard)

**Decision:** traversal depth is a fixed `hopBudget` (default 2), clamped to ≤ 3 in the constructor; the recursive CTE terminates at the budget. A unit test asserts the clamp.

**Rationale:** the `ROADMAP.md § Out of scope` boundary — bounded retrieval expansion is in-scope, open-ended multi-hop orchestration is the Agent's job. A hard cap in code + test is the mechanical guarantee the retriever cannot drift into an unbounded reasoner.

**Alternatives considered:** (a) unbounded traversal until frontier empty — rejected: violates the scope boundary + risks pathological latency on dense graphs. (b) hop budget 1 only — rejected: 2 hops is the minimum that demonstrates the multi-hop connection (`beta inc` →edge→ `acme corp` →edge→ `berlin`).

**Consequences:** deep-relation queries (> 2 hops) are out of reach by design; if a query class needs deeper traversal, that is a future milestone with an explicit budget bump + eval.

### D3 — The gate decides GO vs NO-GO from evidence, not intent

**Decision:** T1.2 re-runs the M19 harness with the graph retriever, compares per-stratum against the committed baseline, and asserts a strictly-better relational metric. If met → GO (retriever shipped in core). If not met → NO-GO recorded with the eval numbers; the retriever code is not wired into any production path.

**Rationale:** blueprint ADR D3 — the whole point of the staged build is that the win is measured before it is trusted (arXiv:2506.05690). A green retriever that does not beat baseline is not a feature; it is evidence.

**Alternatives considered:** ship the retriever regardless of the eval — rejected: that is exactly the speculative build the staging exists to prevent.

**Consequences:** the milestone's terminal state is data-driven. On the M19 stub corpus the multi_hop win is expected (entity-linking ranks the gold higher than baseline mrr 0.42).

## Dependency Graph

```
Phase 1
  T1.1 (graph retriever: n-gram anchor + recursive-CTE traversal + Retriever impl)
     ↓ (the gate needs the retriever to score)
  T1.2 (GATE: re-run M19 harness with the graph retriever, compare vs baseline → GO/NO-GO)
     ↓
Phase 2
  T2.1 (integration validation: full-chain green, isolation + hop-budget + gate evidence)
```

T1.1 blocks T1.2 (the gate scores the retriever). T2.1 gates handoff.

## Phase 1 — Graph retriever + the gate

### T1.1 — `createGraphRetriever` — query-anchored, bounded recursive-CTE traversal

#### Why this step
**Action:** implement `createGraphRetriever({ pool, hopBudget? })` returning a `Retriever`. `retrieve(params)`: (1) build normalized 1-2-grams from `params.query`; (2) match them to `graph_entities.normalized_name` (workspace + collection scoped) → seed entity ids; (3) a recursive CTE walks `graph_edges` from the seeds up to `hopBudget` hops, collecting reachable edges + their `source_chunk_ids` with a hop-decayed weight; (4) fetch the referenced chunks (join documents for name), score by summed decayed weight, return the top `params.top_k` as `ScoredChunk[]`. Empty seeds → empty result (fail-closed).
**Reasoning:** ADR D1 (term anchor, no embeddings) + D2 (bounded hop). Reuses the store + `ScoredChunk` shape so it composes with the eval harness and (later) the API exactly like the other retrievers.

#### Files to edit
- `packages/core/src/domain/retrievers/graph-retriever.ts` (NEW), `packages/core/src/domain/retrievers/index.ts` (export), `packages/core/src/domain/retrievers/graph-retriever.test.ts` (NEW).

#### TDD
- RED (unit, no DB): `ngram_builder_produces_normalized_1_and_2_grams` — Given `"acquired Beta Inc"`, When grams are built, Then they include `beta inc` and `beta` and `inc` (normalized lowercase). `hop_budget_is_clamped_to_max_3` — Given `hopBudget: 9`, When constructed, Then the effective budget is 3. `empty_query_yields_empty_result_without_db` — Given a query with no anchorable token, When retrieve runs against a stub pool that returns no seeds, Then it resolves `[]` (fail-closed, no throw).
- GREEN: implement the builder + clamp + the SQL.
- REFACTOR: extract the n-gram builder as a pure helper for the unit test.

#### Concurrency tests
`(none — single-threaded)` — retrieval is a read-only query; no shared mutable state.

#### Failure scenarios
Covered in `## Failure scenarios` (Postgres unreachable → typed error; malformed query → empty result).

#### Acceptance criteria
- `createGraphRetriever` returns a `Retriever` whose `retrieve` yields `ScoredChunk[]` ordered by descending traversal score, capped at `params.top_k`, scoped by `workspaceId` + `collection`.
- The n-gram anchor matches `graph_entities.normalized_name` case-insensitively (a lowercase query still anchors an entity stored from capitalized text).
- `hopBudget` defaults to 2 and is clamped to ≤ 3; the recursive CTE terminates at the budget (no unbounded traversal).
- A query that anchors no entity resolves to `[]` (fail-closed); a Postgres error surfaces as a typed `RetrieverError`.

#### DoD
- `pnpm --filter looprag test retrievers/graph-retriever` (unit) green; `typecheck`/`lint` 0; `git diff package.json` shows no new dependency.

### T1.2 — The GATE: eval the graph retriever vs the M19 baseline

#### Why this step
**Action:** a real-PG test that seeds the same M19 corpus + runs the M19 extractor over it (populating the graph), builds the graph retriever, runs the stratified harness (`runGraphragBaseline` shape), loads the committed baseline, and asserts the graph retriever is strictly better on a relational stratum (`multi_hop` mrr, expected via entity-linking). Writes a gate record to `knowledge-base/audits/graphrag-stage2-gate-2026-07-10.txt` with per-stratum graph-vs-baseline deltas + the GO/NO-GO verdict.
**Reasoning:** ADR D3 — the milestone's terminal state is decided here by evidence. Reuses the M19 harness + baseline so the comparison is apples-to-apples.

#### Files to edit
- `packages/core/tests/integration/eval/graphrag-gate.integration.test.ts` (NEW).
- `knowledge-base/audits/graphrag-stage2-gate-2026-07-10.txt` (NEW — the recorded verdict; a `.txt` evidence artifact).

#### TDD
- RED (integration, real PG): `graph_retriever_beats_baseline_on_a_relational_stratum` — Given the seeded corpus + populated graph, When the harness scores the graph retriever, Then on `multi_hop` the graph `mrr` is strictly greater than the baseline `multi_hop` mrr (0.42). `gate_record_is_written_with_per_stratum_deltas` — Then the gate `.txt` exists and names each stratum's graph-vs-baseline delta + a GO/NO-GO line.
- GREEN: implement the seed + extract + eval + compare + record.
- REFACTOR: reuse the M19 seed helper where possible.

#### Concurrency tests
`(none — single-threaded)` — the gate is a sequential seed → extract → evaluate → compare script.

#### Acceptance criteria
- The graph retriever scores strictly higher than the baseline on at least one relational stratum metric (recall or mrr on `global_sensemaking` or `multi_hop`) — the GO condition — OR the test records a NO-GO verdict with the evidence and is marked accordingly.
- The gate `.txt` record lists per-stratum graph-vs-baseline deltas and a single GO/NO-GO verdict line.
- The comparison uses the committed `graphrag-stage1-baseline.json` (no re-baselining).

#### DoD
- `LOOPKNOWLEDGE_PG_URI=… pnpm --filter looprag test:integration eval/graphrag-gate` green; the gate record committed; CHANGELOG updated.

## Phase 2 — Integration validation

### T2.1 — Full-chain green + evidence

#### Why this step
**Action:** run unit + serial integration + typecheck + lint + `/code-quality`; confirm the retriever unit tests, the real-PG traversal test, and the gate all pass; write the implementation summary with the GO/NO-GO outcome.
**Reasoning:** the eat-your-own-cooking gate — Stage 2 is done only when the retriever works on real Postgres and the gate verdict is recorded.

#### Files to edit
- `packages/core/tests/stage2-evidence.test.ts` (NEW) — evidence guard.

#### TDD
- RED: `test_graphrag_stage2_evidence_is_complete` — Given the repo tree, When the guard runs, Then it asserts (a) `graph-retriever.ts` exists and exports `createGraphRetriever`, and (b) the gate record `.txt` exists and contains a `GO` or `NO-GO` verdict token. Given/When/Then over the filesystem — fails first because the artifacts do not exist yet.
- GREEN: the T1.1/T1.2 artifacts make it pass.

#### Concurrency tests
`(none — single-threaded)` — validation runs suites.

#### Acceptance criteria
- `pnpm -r test` and `LOOPKNOWLEDGE_PG_URI=… pnpm -r test:integration` green (0 failures) including the new graph-retriever + gate tests.
- `typecheck` 0, `lint` 0, `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- CHANGELOG updated; the gate verdict (GO/NO-GO) is recorded and referenced in the implementation summary.

#### DoD
- All gates green; implementation summary at `.claude/knowledge-base/implementations/graphrag-stage2-implementation.md` with the wiring-triad checklist + the recorded GO/NO-GO.

## Coverage Matrix

| Goal claim / M20 DoD item | Task(s) |
|---|---|
| `createGraphRetriever` behind the Retriever port (recursive-CTE, bounded hop) | T1.1 |
| Fixed, config-capped hop budget (anti-orchestration) | T1.1 |
| GATE — beats baseline on a relational stratum OR recorded NO-GO | T1.2 |
| Gate uses the committed M19 baseline | T1.2 |
| Full-chain green + evidence + recorded verdict | T2.1 |

**Coverage: 5/5 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The graph retriever may NOT beat baseline (NO-GO). | HIGH | Accepted by design (ADR D3) — NO-GO is a valid, evidence-backed completion; the milestone records the verdict, does not force a win. On the stub corpus a multi_hop mrr win is expected via entity-linking. | plan owner |
| Recursive-CTE traversal latency on a dense graph. | MEDIUM | Hop budget clamped ≤ 3 + the `graph_edges(workspace_id, src_entity_id)` index (M19); the query is workspace+collection scoped. | plan owner |
| Query n-gram anchoring misses common-noun-only questions. | MEDIUM | Honest limitation surfaced by the per-stratum gate; global_sensemaking may be NO-GO while multi_hop is GO — the gate reports each stratum. | plan owner |
| Scope drift into multi-hop orchestration. | LOW | Hop budget hard-capped in the constructor + asserted by a unit test; the retriever is a bounded expansion, never an open-ended reasoner. | plan owner |

## Unresolved Questions

(none — every decision is resolved at plan time)

## Failure scenarios

External I/O touched: the Postgres driver (`pg`) via the traversal query.

- **Postgres unreachable during retrieval.** Failure mode: the pool rejects. Test reproduces via a stub pool whose query rejects; expected: a typed `RetrieverError` (not a raw driver leak), consistent with the vector/keyword retrievers.
- **Query anchors no entity.** Failure mode: the query has no token matching any `graph_entities.normalized_name`. Test: a query of pure common nouns against a seeded graph; expected: an empty `ScoredChunk[]` (fail-closed to no result — never a throw, never a full-table scan of chunks).
- **Seed entity has no edges (isolated node).** Failure mode: an anchored entity with zero `graph_edges`. Test: seed one entity, no edges; expected: the recursive CTE returns just that entity's chunks (or empty) without error — the traversal degrades gracefully at hop 0.

## Global Definition of Done

- [ ] T1.1–T2.1 committed with atomic commits referencing the task id.
- [ ] `pnpm -r test` green; `LOOPKNOWLEDGE_PG_URI=… pnpm -r test:integration` green (graph-retriever traversal + the gate).
- [ ] `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] `createGraphRetriever` implements the `Retriever` port; hop budget clamped ≤ 3 (asserted).
- [ ] The GATE recorded a GO (strictly-better relational stratum) OR a NO-GO with evidence; no new runtime dependency (`git diff package.json`).
- [ ] CHANGELOG updated; implementation summary written with the GO/NO-GO verdict; `/review` = READY_TO_MERGE.
