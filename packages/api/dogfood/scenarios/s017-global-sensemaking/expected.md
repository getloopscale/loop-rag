# s017-global-sensemaking — expected

Exercises ROADMAP-v5 M3: `strategy:'global'` end-to-end + the GQSR north-star signal.

## What it does

1. Seeds an entity-rich thematic corpus (Marine Lab / coral reefs / Poseidon Bay / warming currents).
2. Asserts `graph_communities` are populated for the collection (the runner builds M0 communities +
   M1 reports during ingest — M3 ADR-M3-1). This is the **global-path accept signal**.
3. Asks an aggregative global question via `strategy:'global'` on HTTP `/v1/answers`, the SDK
   (`ctx.sdk.answers.create`), and MCP (`ask` tool).
4. Reports GQSR counts: `global_queries: 1`; `global_accepted: 1` iff communities populated AND the
   answer is non-empty; else `0`. Reports `chunks_ingested` (the cost-per-1k-chunks denominator).

## Expected outcome (honest, given M2 NO-GO)

- The three answer sub-cases PASS (a non-empty answer — `strategy:'global'` fail-closes to vector, so
  an answer is always returned).
- `graph_communities_populated` **FAILS** today: M2's gate proved the heuristic (non-LLM) extractor
  forms no communities over this corpus → the scenario `outcome` is `partial`, and **GQSR = 0**.
- This is the CORRECT measurement of a not-yet-working capability. Accepting the vector-fallback
  answer as a "global answer" would be dogfood theatre. GQSR moves to > 0 only when global-sensemaking
  actually works (M2 reopen: LLM-based extraction or an entity-rich corpus that forms communities).

## Evidence emitted

`gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested` in the run's
evidence frontmatter (WARN-only — a low GQSR is recorded, never a hard gate).
