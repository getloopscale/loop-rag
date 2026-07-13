# Blueprint — ROADMAP-v7 M3: recall quality (entity-type taxonomy + gleaning-depth tuning)

## Research question

Does a richer extraction (an expanded entity-type taxonomy + deeper gleaning) move the `global_sensemaking`
recall of `strategy:'global'` **above the hybrid ceiling (0.72)** on the real corpus — or is raw
extraction-recall quality NOT the lever (M2 showed hybrid dominates)?

## Reframing from M2 (the honest starting point)

M2 measured, with fair embeddings, that **hybrid dominates every stratum** (global_sensemaking 0.72, multi_hop
1.00) and the global retriever scored only 0.60 on global_sensemaking. So M3's recall-quality work must be
measured against the **hybrid ceiling (0.72)**, NOT vector (0.00, the M1 artifact). If richer extraction does
not lift global recall above 0.72, M3 is a valid gated outcome (the lever is M6's per-collection policy) — a
null result reported honestly (Rule 3), not a forced number.

## The knobs (file:line)

| Knob | Location | M3 change |
|---|---|---|
| entity-type taxonomy | `packages/core/src/domain/extraction/llm-entity-extractor.ts:29` (`DEFAULT_ENTITY_TYPES` = organization/person/geo/event) | pass an EXPANDED taxonomy via `createLlmGraphExtractor({ entityTypes })` — add computing-domain types (machine, technology, concept, publication) so the extractor captures ENIAC/EDVAC/compiler/stored-program as typed entities |
| gleaning depth | `packages/core/src/domain/extraction/llm-graph-extractor.ts:38,50` (`maxGleanings`, default 1; seeds used 0) | raise `maxGleanings` (e.g. 2) so the extractor recovers entities/edges the first pass missed → denser graph → richer communities |
| the extractor accepts both | `createLlmGraphExtractor({ entityTypes, maxGleanings, onUsage })` (`:29-39`) | no new port; reuse |

## The experiment (measured, honest)

Re-seed the real corpus with `createLlmGraphExtractor({ entityTypes: EXPANDED, maxGleanings: 2 })` (+ real
embeddings, the M2 seed fix), then measure `strategy:'global'` `global_sensemaking` recall vs (a) the M2
default-taxonomy global (0.60) and (b) the hybrid ceiling (0.72). GO iff the richer extraction lifts global
recall meaningfully (ideally above 0.72); else a valid gated NOT-NEEDED (the lever is M6).

## ADRs

- **ADR-M3-1 — measure vs the HYBRID CEILING (0.72), not vector.** M2 proved hybrid dominates; a global-recall
  gain only matters if it clears hybrid. *Rejected:* comparing to the M1 vector=0 artifact (dishonest).
- **ADR-M3-2 — expanded taxonomy + gleaning=2 via the existing extractor options (no new port).** *Rejected:*
  a new extraction mechanism (Rule 9 — the knobs exist).
- **ADR-M3-3 — GATED (Rule 3): a null gain (global recall does not clear hybrid) is a valid outcome.** The
  real lever the M2 finding identified is a data-driven per-collection policy (M6), not raw recall. *Rejected:*
  tuning the corpus/config to manufacture a number.
- **ADR-M3-4 — small-corpus caveat is stated.** The 8-doc corpus is where hybrid dominates (community reports
  cover it); the global path's advantage needs a larger corpus. M3 measures what it can + documents the limit.

## Coverage corners

- **Integration tests** — a live experiment (real PG + OpenAI) re-seeding with the richer extraction +
  measuring the global recall vs hybrid, gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses `createLlmGraphExtractor` (entityTypes + maxGleanings), the retrievers,
  the eval harness, the M3 corpus.
- **Tools** — the expanded taxonomy constant; the gleaning knob; the global recall measurement vs hybrid.
- **Techniques** — richer extraction → denser communities; honest gated measurement vs the hybrid ceiling.

## Key evidence citations

- Taxonomy + gleaning knobs: `packages/core/src/domain/extraction/llm-entity-extractor.ts:29`; `llm-graph-extractor.ts:38,49-57`.
- The hybrid ceiling (0.72) + global 0.60: `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md`.
- The live-run template: `packages/core/tests/integration/eval/v7-m2-router-upgrade.integration.test.ts` (seed + embed + eval).
