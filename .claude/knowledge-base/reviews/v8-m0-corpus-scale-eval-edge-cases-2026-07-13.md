# Discover Edge Case Review — v8-m0-corpus-scale-eval

Date: 2026-07-13
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/v8-m0-corpus-scale-eval-plan.md
Research questions analyzed: 7
Edge cases found: 4 (MUST FIX: 2, SHOULD TEST: 1, DOCUMENT: 1)

## MUST FIX

### EC-1: D3 frames measurement as a single choice, but the honest answer is per-stratum HYBRID
- **Affected question:** Q1, Q2, Q4, Q5 (all feed D3)
- **Family:** Interpretation
- **Scenario:** During `/discover-execute`, Q4 (hipporag Recall@k needs gold passage ids) and Q2 (lightrag LLM-as-judge on open-ended global questions) will show they measure DIFFERENT question types. If the blueprint is pushed to pick ONE design (as D3's wording "recall_at_k vs LLM-as-judge" implies), it will mis-design M0: `local_fact`/`multi_hop` strata HAVE gold (recall applies), `global_sensemaking` does NOT (needs LLM-judge or a gold-community proxy).
- **Impact:** A single-design blueprint makes the v8 north-star either unmeasurable (recall on open-ended global) or inconsistent (LLM-judge on factoid strata that already have gold). The whole v8 verdict rests on measuring these apples-to-apples.
- **Suggested fix:** Reframe D3 to expect a PER-STRATUM measurement recommendation (recall_at_k where gold exists — factoid strata; LLM-as-judge pairwise OR a provably-non-fallback community-report-hit proxy for `global_sensemaking`), and require the blueprint to reconcile this with the ROADMAP-v8 M0 DoD "recall" wording (flagging a DoD refinement if needed).

### EC-2: Q6 may find NO shipped corpus is both scale AND global-sensemaking — it must still recommend one
- **Affected question:** Q6
- **Family:** Scope / Interpretation
- **Scenario:** The inventory will likely show: Operation Dulce = single ~123KB doc (scale-ish content but ONE document, not a multi-doc corpus); HotpotQA/2Wiki/MusiQue = large but FACTOID multi-hop (not global-sensemaking). So no ref ships a ready-made scale global-sensemaking gold set. If Q6 stops at "inventory", the M0 plan is left without a corpus decision.
- **Impact:** M0's first DoD ("a committed PUBLIC corpus") is unactionable — the plan would guess.
- **Suggested fix:** Require Q6 to CONCLUDE with a concrete corpus recommendation — which public corpus to adopt/adapt (e.g., a bounded Wikipedia-domain subset, or repurpose the HotpotQA passage corpus as the document set) AND how to derive global-sensemaking questions over it (per the Q3 graphrag question-gen protocol), not just a comparison table.

## SHOULD TEST

### EC-3: Corpus size must be bounded to stay committable + affordable to ingest
- **Affected question:** Q6
- **Suggested halt-loop checkpoint:** Before closing Q6, assert the corpus recommendation includes a BOUNDED doc-count/size (~300–1000 docs, committable ≤ ~10MB, ingest cost estimable under a declared ceiling) with provenance — not "the full 6–12MB multi-thousand-passage corpus". A too-large corpus bloats the repo and makes M0's ingest cost/time budget (DoD #3) unbounded.

## DOCUMENT

### EC-4: graphrag community-build is hierarchical LEIDEN; theo-rag is seeded LOUVAIN (locked)
- **Accepted risk:** Q7 reads graphrag's `cluster_graph.py` / `hierarchical_leiden.py` for the COST/PROFILING pattern (WorkflowProfiler, MetricsAggregator, max_data_tokens), not the clustering algorithm. The blueprint must borrow the cost-bounding pattern WITHOUT borrowing Leiden — theo-rag's seeded Louvain is locked (`ROADMAP-v8.md § out-of-scope`, `theo-rag/CLAUDE.md`). This is already covered by the out-of-scope table ("Neo4j / graph-DB backends" + "replacing Louvain"); noting explicitly so `/discover-execute` does not drift into borrowing Leiden as a technique.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 (shared D3) | — | — | — |
| Q2 | 1 (shared D3) | 1 (EC-1) | — | — |
| Q3 | 0 | — | — | — |
| Q4 | 1 (shared D3) | 1 (EC-1) | — | — |
| Q5 | 0 | — | — | — |
| Q6 | 2 | 1 (EC-2) | 1 (EC-3) | — |
| Q7 | 1 | — | — | 1 (EC-4) |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT (absorb EC-1, EC-2 into the plan; add EC-3 checkpoint; EC-4 documented)
