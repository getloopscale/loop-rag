# s018-real-global-sensemaking — expected

ROADMAP-v6 M3: global-sensemaking over the REAL entity-rich corpus with the LLM extractor
(`LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1`). The live GQSR instrument M4's gate / M5's proof build on.

## What it does

1. Seeds the ~8-document computing-pioneers corpus (real recurring entities: Turing, von Neumann, ENIAC,
   EDVAC, Bletchley Park, Manchester Baby, Hopper, Shannon, IBM) into one collection; waits for all ready.
2. `graph_communities_populated` (informative): did communities form over the real corpus? On a real
   entity-rich corpus with the LLM extractor this should PASS (unlike the v5 M2 NO-GO on synthetic prose).
3. **Accept criterion — provably non-fallback:** a `strategy:'global'` retrieval returns ≥1 chunk with
   `metadata.community_id` (a community report, not a vector fallback).
4. Asks the aggregative question via `strategy:'global'` on HTTP `/v1/answers`, the SDK, and MCP.
5. Reports GQSR: `global_queries: 1`; `global_accepted: 1` iff the retrieval proved global AND the answer
   is non-empty; else `0`.

## Expected outcome

- The answer sub-cases PASS (a non-empty answer — `strategy:'global'` fail-closes to vector).
- **GQSR is the genuine signal, not forced.** If the LLM extractor + community detection form a community
  over the real recurring entities, `global_retrieval_returns_community_reports` PASSES → the scenario is
  `pass` and **GQSR = 1**. If not, the provably-non-fallback accept legitimately reads 0 — a valid NO-GO
  input for M4's gate (honest, per Rule 3; the corpus is representative, not rigged).
- Contrast with s017 (v5): s017 used a synthetic entity-rich corpus with the HEURISTIC extractor; s018
  uses the REAL corpus with the LLM extractor — the actual condition M4's gate must judge.

## Evidence emitted

`gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested` in the run's
evidence frontmatter (WARN-only — a low GQSR is recorded, never a hard gate).

## Deferred

- The GO/NO-GO verdict over the full stratified dataset (`graphrag-v6-real.json`) is M4's gate driver.
- Proving GQSR climbs 0→>0 vs the heuristic baseline is M5.
