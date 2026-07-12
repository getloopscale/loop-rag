# Blueprint — ROADMAP-v6 M2: extraction quality (gleaning + relationship descriptions)

> Discover deliverable for ROADMAP-v6 M2. The gleaning method was already deep-researched in M0's
> blueprint (`graphrag-v6-m0-llm-extractor-blueprint.md`) + the M0 reference-mining agents; this
> blueprint focuses on the M2-specific mechanics: the multi-round gleaning loop, persisting
> relationship descriptions (a `graph_edges` migration deferred from M0), and measuring the density
> improvement. Reference: `.claude/knowledge-base/references/graphrag/` (MIT).

## Goal (M2)

Maximize graph density/quality so communities actually form: multi-round **gleaning** (keep extracting
until no new entities), described (not just weighted) relationships persisted on edges, and a measured
density improvement over M0 single-pass.

## The gleaning method (ported, MIT) — cited

From `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/`:

- **CONTINUE_PROMPT** (`prompts/index/extract_graph.py:128`): *"MANY entities and relationships were
  missed in the last extraction. Remember to ONLY emit entities that match any of the previously
  extracted types. Add them below using the same format:"*
- **LOOP_PROMPT** (`:129`): *"It appears some entities and relationships may have still been missed.
  Answer Y if there are still entities or relationships that need to be added, or N ... single letter."*
- **Loop mechanics** (`index/operations/extract_graph/graph_extractor.py:101-122`, default
  `max_gleanings=1` at `config/defaults.py:150`): after the initial extraction, for i in
  range(maxGleanings): append CONTINUE_PROMPT → generate → accumulate; if last round, break; else
  append LOOP_PROMPT → generate → if response != 'Y' break. The message history accumulates
  (system, user, assistant, continue, assistant, loop, ...).

## Architecture findings

- **Gleaning lives in the adapter** (`llm-graph-extractor.ts`). M0's `extract` does one `generate`; M2
  makes it a loop that maintains the message history + accumulates parsed records across rounds, then
  maps to `Extraction`. The port stays `extract(text): Promise<Extraction>` (no signature change).
  **ADR-M2-1.**
- **Token accounting across rounds.** M1's `onUsage` fires once (one generate). With gleaning (N+1
  generates + Y/N checks), the adapter MUST accumulate tokens across ALL rounds for that chunk and call
  `onUsage` ONCE with the cumulative total (so the M1 stage ceiling meters the true per-chunk cost, not
  just the last round). **ADR-M2-2** — a refinement of M1's onUsage timing; the stage's read-once
  contract is unchanged.
- **`graph_edges` needs a `description` column.** Deferred from M0 (ADR-M0-2). M2 adds it via a
  migration (mirror the M0 `graph_entities.type` add — additive, default `''`), threads the parsed
  relationship description → `ExtractedEdge.description?` → `GraphEdgeInput.description?` → the edge
  upsert (concatenate/keep on conflict). **ADR-M2-3.**
- **Determinism preserved.** Temperature 0 + the same seed across rounds; gleaning is deterministic
  given the deterministic model. The Y/N loop check is a string compare (`=== 'Y'`), same as MS-GraphRAG.
- **Cost bound.** Gleaning respects the M1 ceiling: the adapter reports cumulative tokens; the stage
  halts fail-closed on the cap (a chunk that would exceed the cap during gleaning is still bounded by
  the per-chunk maxGleanings + the stage's pre-extract cap check).

## ADRs

- **ADR-M2-1 — gleaning in the adapter, bounded max-rounds, off-config default 1.** *Rejected:* gleaning
  in the stage (the stage is extractor-agnostic; gleaning is an LLM-extractor concern); unbounded
  gleaning (cost runaway — MS-GraphRAG bounds it, we mirror `max_gleanings` default 1).
- **ADR-M2-2 — accumulate tokens across gleaning rounds; onUsage once per chunk with the total.**
  *Rejected:* onUsage per round (the M1 stage reads lastUsage once → would only see the last round's
  tokens, under-metering the ceiling).
- **ADR-M2-3 — add `graph_edges.description` (migration) + thread it.** *Rejected:* keep deferring
  (M2's DoD explicitly requires described relationships persisted); store descriptions in a side table
  (over-engineered — a column mirrors `graph_entities.type`).

## Coverage Corner 1 — Integration Tests

- **Density improvement**: over real PG + real OpenAI (or a deterministic multi-round stub), assert a
  gleaning run (maxGleanings ≥ 1) lands ≥ as many entities/edges as a single-pass run on the same
  entity-rich fixture (density non-decreasing; ideally strictly more on a rich corpus).
- **Relationship descriptions persisted**: assert `graph_edges.description` is non-empty for an edge the
  LLM described.
- **Gleaning respects the ceiling**: with a low `tokenCap`, gleaning halts (the cumulative tokens across
  rounds are metered).
- **Determinism**: two gleaning runs at temperature 0 over the same text produce the same entity set.

## Coverage Corner 2 — Dependencies

- **No new runtime dependency**. Reuses the `LlmProvider` (multi-generate), the parser (already handles
  accumulated records — split on `##` works on concatenated round outputs), drizzle migration. deps-audit
  clean.

## Coverage Corner 3 — Tools

- Vitest (unit: the gleaning loop with a scripted multi-response stub provider + the parser over
  accumulated output; integration: real PG density + description persistence). drizzle migration for
  `graph_edges.description`.

## Coverage Corner 4 — Techniques

- **Multi-round gleaning** (the MS-GraphRAG density technique): re-prompt "what did you miss" until the
  model says done or the round cap is hit; parse the concatenated output; dedupe against the prior
  rounds' entities. **Additive migration** (a nullable/defaulted column, zero-downtime — mirror the M0
  `type` add). **Cumulative metering** (sum tokens across rounds, one onUsage). **Bounded cost**
  (max-rounds + the M1 ceiling).

## What M2 explicitly does NOT do (deferred)

- Cross-chunk LLM-summary entity merge (a global post-pass; the eval gate M3/M4 will tell if it's
  needed — YAGNI until then).
- The real eval corpus + gate re-run (→ M3/M4).
- Changing community detection (v5 M0 — a better graph feeds the same Louvain).

## Citations resolve

Reference (MIT): `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/prompts/index/extract_graph.py`,
`.../index/operations/extract_graph/graph_extractor.py`, `.../config/defaults.py`. Ours (M0/M1 outputs):
`packages/core/src/domain/extraction/llm-graph-extractor.ts`,
`packages/core/src/domain/extraction/llm-entity-extractor.ts`,
`packages/core/src/domain/graph-store/graph-store.ts`,
`packages/core/src/infrastructure/db/schema.ts` (`graph_edges`).
