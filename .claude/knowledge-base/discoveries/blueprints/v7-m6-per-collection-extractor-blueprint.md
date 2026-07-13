# Blueprint — ROADMAP-v7 M6: per-collection auto-extractor selection (cost-quality)

## Research question

Can a cheap per-collection signal (measured after a sample ingest) pick the LLM extractor where it improves
global recall (entity-rich collections) and the heuristic extractor where it does not — dropping extraction
cost on heuristic-selected collections with no global-recall loss where the heuristic was chosen?

## Findings from the discover (file:line)

- **Both extractors exist + share the port.** `createLlmGraphExtractor` (`llm-graph-extractor.ts:48`) and
  `createHeuristicExtractor` (`graph-extractor.ts:124`, a sync capitalized-token co-occurrence extractor, NO
  LLM) both return `GraphExtractor` (`extract(text) → Extraction`). So a selector can swap them behind the
  same port (Strategy pattern; Rule 9 — no new extractor).
- **The per-collection signal is queryable.** After a sample ingest, the graph's richness per collection is
  measurable: level-0 community count + typed-entity density (`graph_communities WHERE collection_id AND
  level=0`, `graph_entities WHERE collection_id AND type <> 'entity'`). The M3/M4 experiments already query
  these. A collection where communities form richly (high level-0 count / typed-entity density) is where the
  LLM extractor's +quality pays off; a sparse one is where the heuristic suffices.
- **The M2/M3/M4 finding frames M6.** Hybrid dominates on the small M3 corpus, and richer extraction did not
  clear hybrid — so the LLM extractor's payoff is CORPUS-DEPENDENT. M6 is exactly the data-driven per-
  collection policy those milestones deferred to: measure the signal, pick the extractor, prove the pick is
  right on ≥2 contrasting collections.

## The build (a REAL build + a live experiment)

M6 ships: (a) a `selectExtractor(signal)` selector (Strategy) that returns the LLM extractor when a per-
collection richness signal exceeds a threshold, else the heuristic; (b) a per-collection signal computed from a
sample ingest (community count / typed-entity density); (c) a live experiment on ≥2 CONTRASTING collections
(one entity-rich, one sparse) proving the selection picks LLM where it improves global recall and heuristic
where it does not, with the cost delta metered. Honest: a WRONG pick is reported, not hidden (Rule 3).

## ADRs

- **ADR-M6-1 — a `selectExtractor(signal)` Strategy selector over the two existing extractors.** *Rejected:* a new hybrid extractor (Rule 9 — both exist); a blanket LLM-everywhere (the M2/M3 finding says the payoff is corpus-dependent).
- **ADR-M6-2 — the signal is a sample-ingest richness metric (level-0 community count / typed-entity density), bounded + cached.** *Rejected:* a full-corpus ingest to decide (cost); a static per-collection config (not data-driven — the DoD wants a measured signal).
- **ADR-M6-3 — measure on ≥2 CONTRASTING collections; a wrong pick is reported (Rule 3).** *Rejected:* measuring on one collection (no contrast proves nothing); tuning the threshold to manufacture a clean split.
- **ADR-M6-4 — cost is metered per 1k chunks; the heuristic-selected collection must show a cost drop with no global-recall loss.** *Rejected:* claiming a cost win without the recall guard.

## Coverage corners

- **Integration tests** — a live experiment (real PG + real OpenAI) on ≥2 contrasting collections: the selector picks LLM on the rich one (recall improves) + heuristic on the sparse one (recall holds, cost drops); gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses both extractors, the community/entity stores, the eval harness, the M3/M4 seed shape.
- **Tools** — the `selectExtractor` selector; the per-collection signal query; the cost + recall metrics.
- **Techniques** — Strategy selection; data-driven per-collection policy; honest contrast measurement; cost/recall guard.

## Key evidence citations

- Both extractors: `packages/core/src/domain/extraction/llm-graph-extractor.ts:48`; `graph-extractor.ts:124`.
- The signal source: `graph_communities` (level) + `graph_entities` (type) per collection — queried in `v7-m3`/`v7-m4` tests.
- The corpus-dependent payoff finding: `.claude/knowledge-base/dogfood/evidence/v7-m3-recall-quality-2026-07-12.md`, `.../v7-m4-hierarchical-communities-2026-07-12.md`.
