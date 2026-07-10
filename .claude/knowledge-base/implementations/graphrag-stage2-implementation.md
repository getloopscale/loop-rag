# Implementation summary: graphrag-stage2 (M20)

**Verdict:** IMPLEMENTATION_COMPLETE · **Gate outcome: GO**
**Plan:** `.claude/knowledge-base/plans/graphrag-stage2-plan.md` (SHIPPABLE 95.6)
**Commits:** f9c2b4a (plan), cac692d + 34a2c38 (T1.1), 961a701 (T1.2 gate), e81926c (T2.1)

## What shipped

GraphRAG Stage 2 — the **query-anchored graph retriever**, gated on a proven per-stratum win over the M19 baseline. The gate recorded **GO**: the graph retriever beats the hybrid baseline on the `multi_hop` stratum. Bounded retrieval-quality only — hop budget hard-capped, no orchestration.

## Tasks + wiring triad

| Task | Deliverable | Wiring (a) caller · (b) integration test · (c) observable |
|---|---|---|
| T1.1 | `createGraphRetriever` (Retriever port; query n-gram anchor → recursive-CTE bounded-hop → chunks) | (a) eval gate + barrel export · (b) 5 unit + 3 real-PG traversal/isolation tests · (c) ScoredChunk score |
| T1.2 | the GATE — re-run the M19 harness with the graph retriever vs the committed baseline | (a) gate test · (b) real-PG gate test (GO) · (c) `graphrag-stage2-gate-2026-07-10.txt` record |
| T2.1 | evidence guard + full-chain validation | (a) test · (b) 2 evidence tests · (c) gate verdict token |

## The gate result (blueprint ADR D3 — prove-before-build)

```
                  baseline → graph
local_fact:        recall 1.00 → 0.50 | mrr 0.75 → 0.50   (graph WORSE — vector wins here)
global_sensemaking: recall 0.00 → 0.00 | mrr 0.00 → 0.00   (graph can't anchor common-noun queries)
multi_hop:         recall 0.50 → 1.00 | mrr 0.25 → 1.00   (graph WIN — entity-linking)
VERDICT: GO
```

This is exactly the SOTA-literature-predicted shape (arXiv:2506.05690): GraphRAG **wins on multi-hop / relational** queries and **loses on local-fact** — so the graph retriever is a `strategy:'graph'` **complement**, never a replacement for vector/hybrid. The entity-linking win (`beta inc → acme corp → berlin`; `powerhouse → doc-mh-2`) is the canonical GraphRAG value, demonstrated on real Postgres.

## Key decisions (as built)

- **Query-anchored, not embedding-anchored** (ADR D1): matches query 1-2-grams against `graph_entities.normalized_name` (case-insensitive; reuses the M19 `normalizeEntityName`) — no entity embeddings needed (M19 left them null), deterministic, reproducible.
- **Bounded hop budget** (ADR D2): default 2, clamped ≤ 3 in the constructor + asserted by a unit test — the mechanical anti-orchestration guard (respects `ROADMAP.md § Out of scope`).
- **Gate decides GO/NO-GO from evidence** (ADR D3): the milestone's terminal state is the recorded verdict; here GO, with the retriever shipped in `@usetheo/rag`. No API `strategy:'graph'` wiring yet (deferred follow-up now that GO is confirmed — YAGNI until GO).
- **Unified corpus**: baseline + gate share one `graphrag-corpus.ts` fixture (capitalized so the extractor populates a graph) — apples-to-apples comparison.

## Gates (final)

- core unit **947 passed** | typecheck **0** (core + api) | lint **0**
- integration (serial, real PG) **18/18**: graph-store + extract-stage + graph-retriever traversal/isolation + baseline + gate + workspace-isolation
- `/code-quality` **PASS**, `hard_caps_triggered: []`
- gate record: `VERDICT: GO` with per-stratum deltas

## Notes for reviewers

- The graph retriever is intentionally NOT wired as an API `strategy:'graph'` in this milestone — Stage 2 proves the retrieval win; exposing it over HTTP is a small follow-up now unblocked by the GO. The retriever is exercised end-to-end through the eval harness on real Postgres.
- The `local_fact` regression (1.0 → 0.5) is expected and correct — it is why the graph is an additive strategy, not the default. A reviewer should NOT read it as a bug.
