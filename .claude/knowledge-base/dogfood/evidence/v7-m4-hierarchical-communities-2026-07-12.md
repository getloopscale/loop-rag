---
scenario: v7-m4-hierarchical-communities
date: 2026-07-12
operator: v7-m4-hierarchical-communities-driver
outcome: partial
summary: multi-level global retrieval (all 2 Louvain levels) global_sensemaking recall 0.5500 vs level-0-only 0.6000 vs hybrid 0.7167 — multi-level did NOT help (vindicates the level-0 default)
---

# ROADMAP-v7 M4 — hierarchical (multi-level) community reports, real corpus + real embeddings

<!-- machine-readable: global_l0=0.6000 global_all=0.5500 hybrid=0.7167 hybrid_ceiling=0.72 levels=2 all_levels_helped=false cleared_hybrid=false -->

Config: DEFAULT extraction taxonomy (M4 isolates the retrieval-level variable). Real chunk embeddings.
The report stage already generates+embeds reports for ALL levels (verified: L0/L1/L2 fully populated);
the only lever is the global retriever's `c.level = 0` filter, generalized in-test to all levels.

## global_sensemaking recall_at_k
- **level-0-only (production default): 0.6000**
- **all-levels (generalized): 0.5500**
- hybrid: 0.7167
- hierarchy depth: 2 Louvain levels (all reported+embedded)

## Honest reading (Rule 3, ADR-M4-2/3)
- Ranking finer-grained (all-level) community reports did **NOT help** — global recall 0.5500 ≤
  level-0-only 0.6000. The finer L1/L2 reports are more specific/noisy and out-rank the coarse
  reports that answer corpus-level questions, pushing the right coarse reports out of top-k. This is a
  valid GATED NO-GO (ADR-M4-2) that **VINDICATES the production `c.level = 0` default** — coarsest is
  the right granularity for global_sensemaking on this corpus. The lever for corpus-level gains is a
  data-driven per-collection policy (M6) + a larger corpus (ADR-M4-3), not finer community reports.
