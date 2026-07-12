# s017-global-sensemaking — expected

Exercises ROADMAP-v5 M3: `strategy:'global'` end-to-end + the GQSR north-star signal.

## What it does

1. Seeds an ENTITY-RICH thematic corpus (Marine Lab / coral reefs / Poseidon Bay / warming currents,
   recurring across sentences).
2. Asserts `graph_communities` are populated for the collection (the runner builds M0 communities +
   M1 reports during ingest — M3 ADR-M3-1). Informative sub-case.
3. **Proves the global path** (the accept criterion): a `strategy:'global'` RETRIEVAL
   (`POST /v1/retrievals`) returns ≥1 chunk carrying `metadata.community_id` — i.e. an actual community
   report, NOT a vector fallback (which returns raw chunks without it).
4. Asks the aggregative global question via `strategy:'global'` on HTTP `/v1/answers`, the SDK, and MCP.
5. Reports GQSR counts: `global_queries: 1`; `global_accepted: 1` iff the retrieval provably returned a
   report AND the answer is non-empty; else `0`. Reports `chunks_ingested` (the cost-per-1k denominator).

## Expected outcome

- The answer sub-cases PASS (a non-empty answer — `strategy:'global'` fail-closes to vector, so an
  answer is always returned).
- On THIS entity-rich corpus the heuristic extractor DOES form a community → the
  `global_retrieval_returns_community_reports` accept-check PASSES → the scenario `outcome` is `pass`
  and **GQSR = 1.00** (verified live: `dogfood/evidence/2026-07-12-133705-graphrag-v5-m3/`).
- Contrast (honest): on a corpus of single-sentence THEMATIC prose with no entities (the M2 stage-1
  corpus that produced the M2 NO-GO), no community forms → the global retrieval falls back to vector →
  `global_retrieval_returns_community_reports` FAILS → GQSR = 0. Global-sensemaking works when the
  corpus is entity-rich enough for communities to form.
- Accepting a vector-fallback answer as "global" is deliberately excluded (the accept signal requires a
  `community_id`-tagged report), so GQSR is never dogfood theatre.

## Evidence emitted

`gqsr`, `gqsr_global_queries`, `gqsr_accepted`, `cost_per_1k_chunks`, `chunks_ingested` in the run's
evidence frontmatter (WARN-only — a low GQSR is recorded, never a hard gate). GQSR from a single global
query is coarse (1.0-or-0.0); a stronger trend needs more global scenarios.
