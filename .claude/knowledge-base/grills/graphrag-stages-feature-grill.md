---
slug: graphrag-stages
date: 2026-07-10
generated_by: roadmap-feature
questions_answered: 4
requirements_source: discover-blueprint
status: completed
out_of_scope_overlap_false_positive: "Agentic / multi-hop / multi-tool orchestration — Agent's job, not theo-rag's"
---

# Feature grill: graphrag-stages (M19 + M20)

Requirements were NOT re-interviewed — they are resolved at 95% confidence by the DISCOVER blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md` (/discover-confidence SHIPPABLE 98.2).
The 4 grill dimensions map to the blueprint as follows:

### Q1 — What & why now
GraphRAG staged build (M19 eval+store, M20 gated retriever). Why now: connector catalogue (v4) grew corpus
breadth → relational/global queries start to matter; blueprint recommends GO-STAGED with an eval that must
precede the traversal engine (arXiv:2506.05690 risk that GraphRAG loses outside relational queries).

### Q2 — Dependencies
M19 ← M2 (eval harness), M10 (retrieval parity/baseline), M11 (sha-dedup). M20 ← M19.

### Q3 — Definition of Done
Captured verbatim in ROADMAP.md M19/M20 DoD (eval-harness + pgvector graph_entities/graph_edges + cheap
extraction for M19; gated createGraphRetriever + recursive-CTE bounded-hop for M20).

### Q4 — New risks
M19: cheap-extraction precision; eval representativeness; storage growth.
M20: traversal latency; scope-drift into multi-hop orchestration; NO-GO outcome (treated as valid completion).

## Out-of-scope cross-check (Step 3) — DECISION

The `## Out of scope` item "multi-hop reasoning = Agent's job, not theo-rag's" (2026-06-24) keyword-overlaps
"multi-hop". User decision (2026-07-10): **false-positive-with-nuance — GraphRAG enters as BOUNDED
retrieval-quality expansion (1-2 fixed hops, measurable, single-call), NOT open-ended multi-hop
orchestration.** The out-of-scope item STANDS (still forbids Agent-style open multi-hop). M20's DoD
hard-caps the hop budget in config + tests so it cannot drift into orchestration. No ROADMAP.md
out-of-scope text was edited.
