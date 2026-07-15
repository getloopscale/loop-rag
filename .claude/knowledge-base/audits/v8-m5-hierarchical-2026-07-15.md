# ROADMAP-v8 M5 hierarchical-at-scale — level-0 vs all-levels — 2026-07-15

Corpus size context: V8_MAX_DOCS=4. Runs per level: l0=3, all=3.

| level policy | community-hit (mean±std) |
|---|---|
| global_l0 (production) | 0.3148±0.0262 |
| global_all (all levels) | 0.0370±0.0262 |

delta (all − l0): -0.2778 · margin: 0.1000 · verdict: **STAY_LEVEL_0**

> Caveat (Rule 3): community-hit is a COVERAGE proxy — all-levels has strictly ≥ the reports level-0
> has, so a positive delta reflects coverage, NOT proven answer quality. Production `c.level = 0` stays
> unless the margin is cleared AND (M8) an answer-quality signal confirms.

Reproduce: `pnpm --filter looprag eval:v8-m5` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).
