---
slug: graphrag-strategy-e2e
date: 2026-07-11
generated_by: roadmap-feature
questions_answered: 4
milestone_id: M22
status: completed
out_of_scope_overlap_false_positive: "Agentic / multi-hop orchestration — the M22 feature exposes the BOUNDED (1-2 hop, config-capped) graph retriever already shipped in M20, which the roadmap itself distinguishes from open-ended Agent orchestration ('bounded expansion, not Agent orchestration'). Exposing a bounded strategy is consistent with the out-of-scope boundary, not a revisit of it."
---

# Feature grill: graphrag-strategy-e2e (M22)

### Q1/4: What is this feature and why NOW?

**Answer:** Make the already-shipped GraphRAG engine (M19 store + extraction, M20 bounded recursive-CTE retriever, eval GATE: GO) **user-selectable end-to-end**. Today it is unreachable: `RetrievalStrategySchema` is `['vector','keyword','hybrid']` (no `'graph'`), `createGraphRetriever` has NO production caller (only the offline eval harness), and ingest graph extraction is OFF by default → the graph store is empty in production anyway. **Why now:** a post-release surface audit (2026-07-11) proved the gap and filed **#99** — a built + gated-GO capability with no surface, the exact class of gap M21 just closed for connectors (#97). It is high-value (the multi_hop win recall 0.50→1.00 is inaccessible to users) and low-risk to wire (the engine + eval already exist).

### Q2/4: Dependencies

**Answer:** **M19** (graph store + cheap extraction + eval harness) and **M20** (the `createGraphRetriever` bounded retriever + the GATE evidence). Both `[x]`. No other milestone blocks this — it is pure surface-wiring of shipped components.

### Q3/4: Verifiable Definition of Done

**Answer:** see the M22 block DoD — `'graph'` in the strategy enum + OpenAPI; `createGraphRetriever` wired into the retriever selector at the composition root with fail-closed-to-vector on empty/failed graph; ingest extraction enabled in a controlled way; a dogfood scenario driving `strategy:'graph'` via HTTP + SDK + MCP → `DOGFOOD_PASS`; the eval gate re-run on real data recorded.

### Q4/4: Top NEW risks

**Answer:** (1) **Empty/sparse graph store** — `strategy:'graph'` on a collection with no extracted entities must **fail closed to vector retrieval** (typed, non-error), never 500 or empty-result. (2) **Extraction cost/latency on default-on** — the extractor is LLM-free but adds per-ingest work; keep it bounded + best-effort (already the M19 shape) and consider per-collection opt-in vs global default. (3) **Real-data NO-GO** — the GATE GO was on a small stratified set; re-running on real corpora could under-perform on some strata — treated as valid evidence (bounded strategy stays optional alongside vector/hybrid, not a replacement).
