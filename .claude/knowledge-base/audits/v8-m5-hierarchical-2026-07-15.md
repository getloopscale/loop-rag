# ROADMAP-v8 M5 hierarchical-at-scale — level-0 vs all-levels — 2026-07-15

Corpus size context: V8_MAX_DOCS=4. Runs per level: l0=3, all=3.

| level policy | community-hit (mean±std) |
|---|---|
| global_l0 (production) | 0.1852±0.1048 |
| global_all (all levels) | 0.0185±0.0262 |

delta (all − l0): -0.1667 · margin: 0.1000 · verdict: **STAY_LEVEL_0**

> Caveat (Rule 3): the NEGATIVE delta is a RETRIEVAL ARTIFACT, NOT a quality signal — on this
> coverage-SUPERSET metric all-levels cannot legitimately score below level-0 unless finer
> (L1/L2) communities out-rank level-0 yet resolve to a source document far less often
> (≈36% vs ≈96%), filling the top-K then being skipped. STAY holds (no measured advantage +
> lossy as implemented); do NOT cite this as "all-levels worse by coverage". Fairness fix + an
> answer-quality signal are deferred (M8 / all-levels retrieval hardening).

Reproduce: `pnpm --filter looprag eval:v8-m5` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).
