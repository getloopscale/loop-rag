# /discover-confidence — r1-4-retrievers

**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/r1-4-retrievers-blueprint.md` v1.0
**Scored at:** 2026-06-03

## Verdict

**SHIPPABLE_WITH_CAVEATS** — final score **89/100** (capped by `soft_floor_citation_density_low`; weighted_avg 98.7)

## Dimensions

| Dimension | Weight | Score | Contributors |
|---|---|---|---|
| research_coverage | 0.30 | **100** | All 4 corners populated (tests/deps/tools/techniques); 5th `prior_art` populated (forward-compatible) |
| reference_citations | 0.30 | **100** | 16 verified `.claude/knowledge-base/references/` citations (25 total references; 0 fabricated) |
| blueprint_completeness | 0.25 | **100** | 10/10 mandatory sections present; **5 ADRs (D1-D5)** present under `## ADRs` |
| risco_estrutural | 0.15 | **91** | Only 4 smells total (2 vague_pronouns + 1 subjective_adjective + 1 weak_imperative) — best smell rating among 4 blueprints to date |
| **weighted_avg** | — | **98.7** | |
| **final_score_after_caps** | — | **89** (cap `soft_floor_citation_density_low`) | |

## Caps disparados

| Cap | Type | Status | Razão |
|---|---|---|---|
| `soft_floor_citation_density_low` | SOFT FLOOR (cap 89) | TRIGGERED | < 1 citation per 200 words of prose. Blueprint is text-dense (~4500 words; 25 citation refs needed ~22, threshold borderline). Pattern consistent with R1.1 (89), R1.2 (87), R1.3 (89) — text-dense synthesis blueprints all hit this floor. |
| `no_adrs` | HARD CAP (49) | FIXED | Initial scoring caught `### ADR-R1.4-D{N}` header format (scorer expects `### D\d+`). Headers renamed to canonical `### D1..D5`; re-score cleared the cap. |
| `empty_corner_*` | HARD CAP (49) | NOT TRIGGERED | All 4 mandatory v1.0 corners + 5th prior_art populated. |
| `fabricated_citation` | HARD CAP (49) | NOT TRIGGERED | 16/16 paths verified via `Path.exists()`. |
| `mandatory_section_missing` | CAP 70 | NOT TRIGGERED | 10/10 sections present. |

## Decisão

Per `cycle-discover.md § Soft gates`:

> SHIPPABLE_WITH_CAVEATS — at most. Skill distillation tail still runs but candidate skill gets careful review.

Verdict ≥ SHIPPABLE_WITH_CAVEATS → **blueprint apto para downstream consumption** (`/to-plan r1-4-retrievers` OR skill distillation tail).

## Smells: 4 (penalty -9 from base 100)

| Category | Count |
|---|---|
| vague_pronouns | 2 |
| subjective_adjectives | 1 |
| weak_imperatives | 1 |

Threshold for `soft_floor_smell_density_high` ≥ 20 hits (NOT triggered). 4 hits is the LOWEST smell density across 4 blueprints (R1.1: 14, R1.2: ~10, R1.3: 14). Text-dense synthesis pattern continues but prose quality improved.

## Comparação com discovery anteriores

| Slice | Final score | Caps | Citations | Smells |
|---|---|---|---|---|
| R1.1 (Loaders) | 89 | citation_density_low | ~20 | 14 |
| R1.2 (Chunkers) | 87 | citation_density_low + smells | ~18 | ~10 |
| R1.3 (Embedders) | 89 | citation_density_low | ~12 | 14 |
| **R1.4 (Retrievers)** | **89** | **citation_density_low** | **25 refs / 16 unique** | **4** |

R1.4 has highest citation count + lowest smell density among 4 blueprints — but citation density is per 200 words of prose, and text-dense synthesis (5 ADRs + 14 recommendations + cross-cutting comparison + 5 corners detailed) pushes word count up faster than citation count.

## Path forward

```
Now:  v1.0 → /discover-confidence → SHIPPABLE_WITH_CAVEATS 89  (this report)
                                    ↓
(Optional)  /discover-improve → /discover-confidence re-score
            (Phase A: deterministic smell mitigation; can shave 4 smells → ~0)
            (Phase B: LLM citation density refinement — add ~5-10 more cites)
                                    ↓
Next:        /to-plan r1-4-retrievers
                                    ↓
Then:        /edge-case-plan → /deps-audit → /plan-confidence
                                    ↓
Then:        /implement → /dogfood-validate → /review
                                    ↓
Then:        PR develop → main + tag v0.0.0-rc.4 + archive plan
```

The `soft_floor_citation_density_low` floor cap is acceptable per the R1.1+R1.2+R1.3 precedent. R1.4 already has 25 citation refs (HIGHEST count); pushing for `/discover-improve` to clear the soft cap would yield diminishing returns. Recommendation: **PROCEED directly to `/to-plan r1-4-retrievers`** absorbing the caveats inline.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-4-retrievers-discover-confidence-2026-06-03.json`
- MD (este): `.claude/knowledge-base/reviews/r1-4-retrievers-discover-confidence-2026-06-03.md`
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/r1-4-retrievers-blueprint.md` v1.0
- Discovery plan: `.claude/knowledge-base/discoveries/plans/r1-4-retrievers-plan.md` v1.0
- Edge-case companion: `.claude/knowledge-base/reviews/r1-4-retrievers-edge-cases-2026-06-03.md` (10 ECs surfaced; not absorbed into plan but handled mid-execute)
- Discover-plan-confidence: `.claude/knowledge-base/reviews/r1-4-retrievers-discover-plan-confidence-2026-06-03.{json,md}` (SHIPPABLE 99.1)
- Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-4-retrievers/{98b148aa0c15470b,9006fa04960630b0,af8f357007455891,bebec19dda3a76e4,0a62f88ba425736d}.md` (5 URL snapshots — Q8 Rule 9 evaluation)

## Calibration honesty

| Field | Value |
|---|---|
| status | PROVISIONAL_v1 |
| holdout_count | 0 / 30 |
| kappa_measured | false |

Per scorer header: "score bands are SOTA defaults, not yet calibrated against project holdout." 89 is structurally meaningful but the 90/70/50/49 cutoffs are pre-calibration.
