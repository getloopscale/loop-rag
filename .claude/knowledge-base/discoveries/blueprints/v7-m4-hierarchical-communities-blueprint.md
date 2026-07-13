# Blueprint — ROADMAP-v7 M4: hierarchical (multi-level) community reports

## Research question

Does generating community reports at MULTIPLE Louvain levels (coarse + fine) + letting `strategy:'global'`
retrieve the best-matching level lift the `global_sensemaking` recall **above the hybrid ceiling (0.72)** on
the real corpus — or, like M3, is recall-quality not the lever on this small corpus (M2's finding)?

## Findings from the discover (file:line)

- **The hierarchy ALREADY exists.** `detectCommunities` (`packages/core/src/domain/graph-store/community-detection.ts:11-12,58-59`) produces hierarchical levels: level 0 = coarsest (final Louvain partition), higher = finer sub-communities, each with a parent. So the graph already carries multi-level communities — M4 does NOT change detection (out-of-scope: Louvain stays).
- **Reports ALREADY cover all levels — verified on the real seed.** `listCommunitiesForReport` (`community-store.ts:199-221`) has NO `level` filter (`ORDER BY c.level, c.community_key` over all levels), so `communityReportsStage` generates + embeds a report (`c.summary` + `c.embedding` on `graph_communities`) for EVERY community at EVERY level. Verified on the M3 seed: **3 levels (L0=7, L1=8, L2=15 communities), all with summary + embedding populated (7/7, 8/8, 15/15).** So finer-level reports are NOT the gap.
- **The ONLY gate is the retriever's level filter.** The global retriever filters `c.level = 0` (`global-retriever.ts:69`), so it ranks only the 7 coarsest community summaries — the 23 finer-grained (L1+L2) reports are invisible to retrieval despite existing + being embedded.
- **M4 = generalize the retriever's `c.level = 0` filter** to rank community summaries across ALL levels (best cosine match at any level → 30 candidates instead of 7). NO report-generation change (already multi-level), no new clusterer. A pure retrieval experiment: does ranking finer-grained community reports lift `global_sensemaking` recall above the hybrid ceiling?

## Reframing from M2/M3 + a cheap preview (honest)

M2 proved hybrid dominates (global 0.60 < hybrid 0.72). M3 confirmed richer extraction does not clear hybrid
(0.6833 < 0.7167). A **cheap preview over the M3 seed** (3 real levels: L0=7, L1=8, L2=15 communities, all
reported+embedded) measured the level-generalized retriever directly: **global-L0 0.6833 vs global-ALL-levels
0.3833 vs hybrid 0.7167**. Multi-level retrieval is **WORSE, not better** — the finer L1+L2 reports are more
specific/noisy and out-rank the coarse reports that actually answer corpus-level questions, pushing the right
coarse reports out of top-k. So M4's premise ("finer-grained reports lift global recall") is REFUTED: the
production `c.level = 0` default is VINDICATED (coarsest is the right granularity for global_sensemaking).
M4 is a GATED NO-GO with a stronger conclusion than M3 (multi-level doesn't just fail to clear hybrid — it
actively degrades vs the current level-0 default). The official evidence is a self-contained re-seed run.

## The experiment

Re-seed the real corpus with the LLM extractor + real embeddings, generate reports for ALL levels (not just
level 0), retrieve with the level-generalized global retriever, and measure `global_sensemaking` recall vs
hybrid (0.72). Also record how many levels the hierarchy actually has (the shallow-hierarchy caveat).

## ADRs

- **ADR-M4-1 — report + retrieve ALL Louvain levels (the hierarchy exists; wire it).** *Rejected:* changing the
  clusterer (out-of-scope — Louvain stays); a new hierarchical algorithm (Rule 9).
- **ADR-M4-2 — measure vs the hybrid ceiling (0.72); GATED, a null gain is valid (Rule 3).** *Rejected:*
  tuning to manufacture a number; the lever is M6 + a larger corpus.
- **ADR-M4-3 — record the actual hierarchy depth (the shallow-hierarchy caveat on 8 docs).** *Rejected:*
  claiming a multi-level benefit the corpus can't support.

## Coverage corners

- **Integration tests** — a live experiment (real PG + OpenAI) generating multi-level reports + measuring the
  level-generalized global recall vs hybrid, gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses `detectCommunities` (levels), `communityReportsStage`, the global retriever, the eval harness.
- **Tools** — the multi-level report generation; the level-generalized retriever filter; the recall vs hybrid.
- **Techniques** — wire the existing Louvain hierarchy; honest gated measurement; record the hierarchy depth.

## Key evidence citations

- Hierarchy exists: `packages/core/src/domain/graph-store/community-detection.ts:11-12,58-59`.
- Level-0-only retrieval: `packages/core/src/domain/retrievers/global-retriever.ts:69`.
- Level-0-only reports: `packages/core/src/domain/pipeline/stages/community-reports-stage.ts:62`.
- The hybrid ceiling (0.72): `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md`.
