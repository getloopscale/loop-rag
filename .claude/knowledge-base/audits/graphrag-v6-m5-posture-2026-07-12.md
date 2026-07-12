# ROADMAP-v6 M5 — `strategy:'global'` default-posture recommendation

**Date:** 2026-07-12
**Evidence:** `.claude/knowledge-base/dogfood/evidence/graphrag-v6-m5-gqsr-2026-07-12.md` (M5),
`.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md` (M4 gate = GO).

## The north-star result (GQSR 0 → >0, honest)

On the real M3 corpus, `global_sensemaking` recall_at_k (the provably-non-fallback GQSR proxy — a
`metadata.community_id`-tagged community report returned by `strategy:'global'`, which a vector fallback
never carries):

| Retrieval path (real corpus, real OpenAI) | global_sensemaking recall | evaluated / errored |
|---|---|---|
| **default** — hybrid+rerank (chunk-level RRF) | **0.0000** | 7 / 0 |
| **default** — graph-bounded (entity-anchor) | **0.0000** | 7 / 0 |
| `strategy:'global'` + **heuristic** extractor | 0.2167 | 7 / 0 |
| `strategy:'global'` + **LLM** extractor | **0.3667** | 7 / 0 |

**The north-star is met:** the DEFAULT retrievals (hybrid, graph) score **0.00** on global-sensemaking —
they structurally cannot surface corpus-level community reports. `strategy:'global'` with the LLM extractor
moves that to **0.3667** — **GQSR 0 → >0** on a real corpus (M4 gate = GO, empirically `errored=0` so it is
a genuine win, not a crashed baseline). This is the v6 payoff the whole spine (M0 LLM extractor → M1 cost
control → M2 gleaning/quality → M3 real corpus → M4 gate) was built to produce.

## Honest refinement of the M5 DoD hypothesis (Rule 3)

The M5 DoD hypothesized "the same corpus/pipeline with the **heuristic** extractor records GQSR = **0**".
Measurement refutes that on an **entity-rich** corpus: the heuristic reaches **0.2167** (> 0). A probe
confirmed why — the heuristic (capitalized-span co-occurrence) DOES form communities over prose dense with
real named entities (Turing, von Neumann, ENIAC…), 4 level-0 communities, so `strategy:'global'` has reports
to return. The heuristic scored 0.00 in v5 M2 only because that corpus was single-sentence THEMATIC prose
with no capitalized entities.

So the v6 differentiator over an entity-rich corpus is **community QUALITY, not binary formation**: the LLM
extractor's typed entities + described relationships yield more coherent communities whose reports
cosine-match global queries better — a **+0.1500** recall advantage over the heuristic. We report this
honestly rather than rig the corpus to force a heuristic-0 (which would violate Rule 3). The north-star
(GQSR 0→>0 vs the shipping DEFAULT retrievals) stands cleanly; the extra finding is that the LLM extractor's
value is measurable *quality*, above an entity-aware heuristic floor.

## Recommendation: `strategy:'global'` STAYS opt-in (do not flip the default)

**Recommendation:** keep `strategy:'global'` **opt-in** (never the default), fail-closing to vector — with a
documented relax path, NOT a blanket flip. Rationale, keyed to the evidence:

1. **Recall is 0.37, not ≈1.0.** A 0.37 global-sensemaking recall is a real but PARTIAL win. Defaulting all
   queries to `strategy:'global'` would regress the many non-global queries (local_fact, multi_hop) that the
   chunk/entity retrievers serve better. The gate's `local_fact` no-regression guard protects the global
   config, but that is a *comparison* guard, not a promise that global is best for every query class.
2. **The win is corpus-conditional.** Global-sensemaking only pays off when the corpus is **entity-rich with
   recurring entities across documents** (so communities form). On thematic/entity-sparse corpora (the v5 M2
   case) it fail-closes to vector — correct, but no benefit. A blanket default would add community-retrieval
   cost with zero payoff on such corpora.
3. **Cost.** `strategy:'global'` depends on community reports (LLM-generated). The M1 sha-cache makes
   unchanged-community re-runs zero-LLM, but a default-on posture would pressure report freshness for every
   collection. Opt-in scopes the cost to collections whose owners want global-sensemaking.

### Relax condition (evidence-gated, for a future milestone)

`strategy:'global'` MAY be surfaced more aggressively (e.g., auto-selected by a query-class router, still
fail-closing to vector) **when** ALL hold, measured per collection:
- the collection is entity-rich (communities form — `graph_communities` level-0 count > 0 after ingest);
- a query is classified global/aggregative (a router signal, not yet built);
- `global_sensemaking` recall on that collection's eval slice is materially > the best baseline (as M4/M5
  measured: 0.37 vs 0.00) — re-measured, not assumed.

Until a query-class router + per-collection eval exist, opt-in with fail-closed-to-vector is the honest,
safe posture. The LLM extractor (default-off, `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM`) + `strategy:'global'`
(opt-in) are the two knobs; both are retained and documented, neither is flipped on by v6.
