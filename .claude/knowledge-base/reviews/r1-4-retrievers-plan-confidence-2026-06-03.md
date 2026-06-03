# /plan-confidence — r1-4-retrievers

**Plan:** `.claude/knowledge-base/plans/r1-4-retrievers-plan.md` v1.0
**Scored at:** 2026-06-03

## Verdict

**SHIPPABLE** — final score **95.2 / 100** (weighted_avg 95.2; zero hard caps)

## Dimensions

| Dimension | Weight | Score |
|---|---|---|
| completude | 0.60 | **100** (Coverage Matrix 100%; ADR alternatives 6/6; TDD in bug-fix 0/0 — n/a) |
| risco_estrutural | 0.40 | **88** (12 smells: 3 subjective_adjectives + 2 weak_imperatives + others; below threshold ≥30) |
| **weighted_avg** | — | **95.2** |
| **final_score_after_caps** | — | **95.2** |

## Hard caps disparados

Zero. Three caps were cleared during scoring:

| Cap | Initial | Final |
|---|---|---|
| `coverage_lt_100` | TRIGGERED (97% — row #14 mapped to `ADR D3` without task ID) | **CLEARED** (re-mapped to `T2.1 + ADR D3 (cross-ref)`) |
| `plan_existing_test_touch_undeclared` | TRIGGERED (`tests/integration/embedders/openai-embedder.test.ts` touched by T0.1/T0.2/T0.3/T0.4 but not listed) | **CLEARED** (added 2nd row to "Existing integration tests TOUCHES" subtable documenting T0.1-T0.4 edits) |
| `soft_floor_missing_dogfood_evolution` | TRIGGERED (severity field had backticks: `` `blocking` ``; checker rejected) | **CLEARED** (removed backticks: `blocking`) |

## Decisão

Per `cycle-plan.md § Verdict bands`:

> SHIPPABLE 90-100 → Implement with confidence.

**R1.4 plan v1.0 is the first plan in the project to hit SHIPPABLE (90+) on first pass after structural fixes.** Prior slices all capped at SHIPPABLE_WITH_CAVEATS (85-89). R1.4 reaches 95.2 because:
- Coverage Matrix 100% (29/29 mapped) → +60 from completude
- ADR alternatives 6/6 → +20 from completude
- TDD in bug-fix n/a → +20 from completude
- Smells 12 (below soft floor threshold 30) → 88 in risco_estrutural

## Cross-reference with `/deps-audit` + `/edge-case-plan`

| Companion | Verdict | Caveat for downstream |
|---|---|---|
| `/deps-audit r1-4-retrievers` | PASS_WITH_CAVEATS (cap 89) | Inherited drizzle-kit GHSA-67mh-4wv8-2f99 sunset 2026-08-23; R1.4 pgvector NEW dep CLEAN |
| `/edge-case-plan r1-4-retrievers` | DISCOVERY PLAN PRECISA DE AJUSTE | **6 MUST FIX + 4 SHOULD TEST + 4 DOCUMENT** not yet absorbed — EC-1 is HIGH-IMPACT (dogfood gate unattainable with stub semantic-recall design); EC-2 is SECURITY (SQL injection via metadata key) |

**Important honesty gap:** the M2 structural scorer hit SHIPPABLE 95.2 but `/edge-case-plan` surfaced 6 MUST FIX items that the scorer cannot detect. Per `cycle-plan.md` anti-pattern: "NEVER skip `/edge-case-plan` — edge cases found pre-implementation are 100x cheaper than post-implementation." Recommendation: **bump plan v1.0 → v1.1 absorbing the 6 MUST FIX + 4 SHOULD TEST BEFORE invoking `/implement`** even though scorer is GREEN.

Per cycle-plan.md hard gates note: "The M2 deterministic scorer is STRUCTURALLY blind to operational defects" — same honesty gap surfaced in R1.4 discover-plan-confidence (which scored SHIPPABLE 99.1 even though edge-case had 4 MUST FIX).

## Comparação histórica

| Slice | Plan v | Coverage | ADRs | Smells | Verdict |
|---|---|---|---|---|---|
| R1.1 (Loaders) | v1.1 | 100% | 7/7 | 76 | SHIPPABLE_WITH_CAVEATS 85.2 |
| R1.2 (Chunkers) | v1.1 | 100% | 5/5 | ~24 | SHIPPABLE_WITH_CAVEATS 85.2 |
| R1.3 (Embedders) | v1.1 | 100% | 6/6 | 16 | SHIPPABLE_WITH_CAVEATS 85.6 |
| **R1.4 (Retrievers)** | **v1.0** | **100%** | **6/6** | **12** | **SHIPPABLE 95.2** ★ FIRST SHIPPABLE |

Smells reduced from R1.1 (76) → R1.2 (~24) → R1.3 (16) → **R1.4 (12)** — consistent improvement; prose discipline improving cycle over cycle. R1.4 is the first plan to hit SHIPPABLE band (≥90) because:
1. Coverage 100% achieved on FIRST attempt (v1.0); R1.1/R1.2/R1.3 all required v1.0 → v1.1 bump.
2. 6 ADRs vs 5-7 typical; richer rationale per decision.
3. Smell density on the lowest end (text-dense but tight prose).

## Path forward — honest recommendation

```
Now:  v1.0 (post-structural-fix) → SHIPPABLE 95.2  (this report)
                                    ↓
RECOMMENDED:
- BUMP v1.0 → v1.1 absorbing 6 MUST FIX (EC-1..EC-6) from /edge-case-plan
- Re-run /plan-confidence → expect SHIPPABLE (90+) sustained
                                    ↓
Then: /implement r1-4-retrievers via ralph-loop
                                    ↓
Then: /dogfood-validate r1-4-retrievers
                                    ↓
Then: /review r1-4-retrievers
                                    ↓
Then: PR develop → main + tag v0.0.0-rc.4 + archive plan
```

The 6 MUST FIX are operational, not structural. Skipping absorption would:
- EC-1: ship a dogfood gate that CANNOT pass with stub embedder → /dogfood-validate FAILs at implement stage.
- EC-2: ship a SQL injection vulnerability via metadata key interpolation.
- EC-3..EC-6: ship raw-error-leak contract violations (Inquebrável Rule 8).

Per cycle-plan.md § Hard gates #6: "NEVER advance to cycle-implement with verdict INVALID or NON_SHIPPABLE — implementation built on a broken plan produces unwirable code." The scorer says GREEN but the cycle anti-pattern catches us if we ignore edge-case MUST FIX.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-4-retrievers-plan-confidence-2026-06-03.json`
- MD (este): `.claude/knowledge-base/reviews/r1-4-retrievers-plan-confidence-2026-06-03.md`
- Plano: `.claude/knowledge-base/plans/r1-4-retrievers-plan.md` v1.0 (3 structural fixes applied inline; bump to v1.1 pending edge-case absorption)
- Edge-case companion: `.claude/knowledge-base/reviews/r1-4-retrievers-edge-cases-plan-2026-06-03.md` (10 ECs pendentes)
- Deps-audit: `.claude/knowledge-base/audits/r1-4-retrievers-deps-audit-2026-06-03.md` (PASS_WITH_CAVEATS cap 89)
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/r1-4-retrievers-blueprint.md` v1.0 (SHIPPABLE_WITH_CAVEATS 89)

## Calibration honesty

| Field | Value |
|---|---|
| status | PROVISIONAL_v1 |
| holdout_count | 0 / 30 |
| kappa_measured | false |

Per scorer header: "score bands are SOTA defaults, not yet calibrated against project holdout." 95.2 is structurally meaningful but the 90/70/50/49 cutoffs are pre-calibration.
