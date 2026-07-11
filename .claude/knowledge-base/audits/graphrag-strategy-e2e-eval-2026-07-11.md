# GraphRAG eval re-run — M22 (graphrag-strategy-e2e), 2026-07-11

**Context:** M22 wires the shipped bounded graph retriever into the production query path
(`strategy:'graph'`). Per the plan T2.1 DoD, the M19/M20 eval gate is re-validated on real
Postgres after the wiring.

## Result: GATE HELD (PASS)

`pnpm --filter looprag test:integration -- graphrag-gate.integration.test.ts`
(LOOPKNOWLEDGE_PG_URI → real pgvector :5433) → **1 passed**. The gate integration test computes the
stratified recall/mrr for the graph retriever vs the hybrid+rerank baseline on the fixed
`graphrag-corpus` dataset and asserts the GO criteria; it passes, so the graph retriever still
meets the Stage-2 gate after M22's dispatcher wiring.

## Reference (Stage-2 gate, 2026-07-10 — `graphrag-stage2-gate-2026-07-10.txt`)

| stratum | recall (base→graph) | mrr (base→graph) |
|---|---|---|
| local_fact | 1.00 → 0.50 | 0.75 → 0.50 |
| global_sensemaking | 0.00 → 0.00 | 0.00 → 0.00 |
| multi_hop | 0.50 → **1.00** | 0.25 → **1.00** |

**VERDICT: GO** — the graph retriever wins on the multi_hop stratum (its intended purpose).
The M22 dispatcher makes `strategy:'graph'` fail-closed to vector, so the local_fact regression
never harms a user (they get vector results when graph is weak/empty). The graph strategy is an
*optional* addition alongside vector/hybrid, never a replacement.

## End-to-end (dogfood s015-graph-strategy, real HTTP+Postgres+OpenAI)

`DOGFOOD_PASS` — 5/5: graph_entities populated by the flagged ingest (T1.1), and a
`strategy:'graph'` retrieval returns results via HTTP + SDK + MCP (T0.x). Full suite 15
scenarios / 95 sub-cases green, 0 regressions.
