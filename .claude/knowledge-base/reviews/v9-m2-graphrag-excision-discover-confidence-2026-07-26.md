# Discover-Confidence — v9-m2-graphrag-excision

Date: 2026-07-26 · Blueprint: `.claude/knowledge-base/discoveries/blueprints/v9-m2-graphrag-excision-blueprint.md`

## Verdict: **SHIPPABLE_WITH_CAVEATS** — final score **89.0** (weighted_avg 94.5)

| Dimension | Weight | Score | Detail |
|---|---|---|---|
| research_coverage | 0.30 | 100.0 | all 4 corners populated (tests / deps / tools / techniques) |
| reference_citations | 0.30 | 100.0 | **29 cited, 29 verified, 0 fabricated** |
| blueprint_completeness | 0.25 | 100.0 | 10/10 mandatory sections; **6 ADRs** (D1–D6) |
| structural_risk | 0.15 | 63.0 | 15 smell hits (7 weak imperatives, 7 vague pronouns, 1 subjective adjective) |

## Hard caps triggered

**None.** The sole entry in `hard_caps_triggered` is `soft_floor_citation_density_low` — a SOFT floor capping at 89. Density is 0.80 reference-citations per 200 words over 7258 words; the denominator is inflated by the `## Measured blast radius` section, which is deliberately repo-side (`packages/**:line`) evidence and by design contributes zero reference citations (plan ADR D5). Every one of the four corner sections carries its own reference citations independently.

## Gate

≥ SHIPPABLE_WITH_CAVEATS → `/discover-improve` NOT required (`.claude/rules/cycle-discover.md § Chain` — improve runs only on `NEEDS_REVISION`). Blueprint is ready as the prior-art input to `/to-plan` for M2.
