# /discover-plan-confidence — r1-4-retrievers

**Plan:** `.claude/knowledge-base/discoveries/plans/r1-4-retrievers-plan.md` v1.0
**Scored at:** 2026-06-03

## Verdict

**SHIPPABLE** — final score **99.1 / 100**

## Dimensions

| Dimension | Weight | Score | Contributors |
|---|---|---|---|
| research_coverage | 0.30 | **100** | 4 corners populated (tests/deps/tools/techniques); prior_art recognized as 5th corner forward-compatible |
| reference_citations | 0.30 | **100** | 22 verified `.claude/knowledge-base/references/` citations |
| plan_completeness | 0.25 | **100** | 10/10 mandatory sections present; 4 ADRs (D1-D4); question budget OK (8 Qs within 5-10 range) |
| risco_estrutural | 0.15 | **94** | Only 2 `weak_imperatives` hits (text-dense plan stays clean) |
| **weighted_avg** | — | **99.1** | |
| **final_score_after_caps** | — | **99.1** | |

## Hard caps

| Cap | Status |
|---|---|
| `empty_corner_*` | NOT triggered (all 4 v1.0 corners populated) |
| `fabricated_citation` | NOT triggered (all 22 paths Path.exists() → true) |
| `mandatory_section_missing` | NOT triggered (10/10 sections) |
| `insufficient_adrs` | NOT triggered (4 ADRs ≥ 2 minimum) |
| `question_budget_violated` | NOT triggered (8 Qs in [5,10]; ≤3 per corner; ≥1 per corner) |
| `method_missing` | NOT triggered (all 8 Qs have Fase A + Fase B columns) |

Zero HARD CAPS, zero soft floors.

## Calibration honesty

| Field | Value |
|---|---|
| status | PROVISIONAL_v1 |
| holdout_count | 0 / 30 |
| kappa_measured | false |

Per scorer header: "score bands are SOTA defaults, not yet calibrated against project holdout." 99.1 is structurally meaningful but the 90/70/50/49 cutoffs are pre-calibration.

## Cross-reference with `/discover-edge-cases`

`/discover-edge-cases r1-4-retrievers` (2026-06-03) returned **DISCOVERY PLAN PRECISA DE AJUSTE** — 4 MUST FIX + 3 SHOULD TEST + 3 DOCUMENT.

The M2 deterministic scorer is **STRUCTURALLY blind** to operational defects:
- EC-1 (wrong path for `CREATE EXTENSION vector`)
- EC-2 (referenced dir contains only 2 files)
- EC-3 (ast-grep pattern mismatched against sync `def test_`)
- EC-4 (D1 time-budget arithmetic mismatch — "4 questions" vs 6 actual)

All 4 MUST FIX would pass the citation-existence check (they cite real paths) AND the section-completeness check, so the scorer cannot catch them. This is the documented M2 ceiling: structural soundness ≠ execution-readiness.

## Decisão

Per `cycle-discover.md § Soft gates`:

> Verdict SHIPPABLE → blueprint apto para downstream consumption (`/discover-execute r1-4-retrievers`).

HOWEVER, the edge-case report's 4 MUST FIX would cause `/discover-execute` to BLOCK 3-4 questions on Fase A exhaustion + waste budget on wrong arithmetic. Honest path:

1. **Bump plan v1.0 → v1.1 absorbing 4 MUST FIX (EC-1..4) + 3 SHOULD TEST (EC-5..7) inline.**
2. Re-run `/discover-plan-confidence r1-4-retrievers` to confirm v1.1 still ≥ SHIPPABLE_WITH_CAVEATS (expected; absorption only refines paths/patterns).
3. Proceed with `/discover-execute r1-4-retrievers`.

Skipping step 1 violates the cycle-discover anti-pattern "NEVER run `/discover-execute` with an unincorporated MUST FIX" even though the scorer is SHIPPABLE.

## Path forward

```
Now:  v1.0 → /discover-plan-confidence → SHIPPABLE 99.1  (this report)
                       ↓
Next: absorb 7 ECs → v1.1
                       ↓
Then: re-run /discover-plan-confidence → confirm verdict
                       ↓
Then: /discover-execute r1-4-retrievers (halt-loop ralph)
                       ↓
Then: /discover-confidence → blueprint score
                       ↓
Then: /to-plan r1-4-retrievers
```

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-4-retrievers-discover-plan-confidence-2026-06-03.json`
- MD (este): `.claude/knowledge-base/reviews/r1-4-retrievers-discover-plan-confidence-2026-06-03.md`
- Plano: `.claude/knowledge-base/discoveries/plans/r1-4-retrievers-plan.md` v1.0
- Edge-case companion: `.claude/knowledge-base/reviews/r1-4-retrievers-edge-cases-2026-06-03.md` (4 MUST FIX pendentes)

## Comparação com discovery anteriores

| Slice | Plan v final | Coverage | Citations | Smells | Verdict |
|---|---|---|---|---|---|
| R1.2 (Chunkers) discover plan | v1.1 | 4/4 | ~18 | 12 | SHIPPABLE_WITH_CAVEATS 87 |
| R1.3 (Embedders) discover plan | v1.1 | 4/4 | ~20 | 14 | SHIPPABLE_WITH_CAVEATS 89 |
| **R1.4 (Retrievers) discover plan** | **v1.0** | **4/4 + prior_art** | **22** | **2** | **SHIPPABLE 99.1** |

R1.4 v1.0 é o discovery plan estruturalmente mais limpo até hoje. Smells reduzidos (2 vs 12-14) refletem prose tighter; coverage maior (5 corners explicit) reflete cycle-discover v1.1 absorção.
