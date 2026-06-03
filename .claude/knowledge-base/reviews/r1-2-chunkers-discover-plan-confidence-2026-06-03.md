# /discover-plan-confidence — r1-2-chunkers

**Plan:** `.claude/knowledge-base/discoveries/plans/r1-2-chunkers-plan.md` v1.1
**Scored at:** 2026-06-03T06:58:17Z
**Calibration:** PROVISIONAL_v1 (bands não calibrados; holdout 0/30)

## Verdict

**SHIPPABLE_WITH_CAVEATS** — final score **89/100**

## Dimensions

| Dimension | Weight | Score | Note |
|---|---|---|---|
| research_coverage | 0.30 | **100.0** | 4 corners populated (tests/deps/tools/techniques). M2 checker ignora prior_art (5º corner v1.1-only); D3 documenta a escolha de não deferir. |
| reference_citations | 0.30 | **100.0** | 15/15 paths verificados; 0 fabricated; 0 blocked. |
| plan_completeness | 0.25 | **100.0** | 10/10 mandatory sections; 6 ADRs (D1-D6); question budget 8 OK (5-10 / max 3 per corner). |
| risco_estrutural | 0.15 | **89.0** | 4 smells (1 loophole, 1 vague pronoun, 2 weak imperatives, penalty -11). |
| **weighted_avg** | — | **98.3** | |
| **final_score_after_caps** | — | **89** | Cap aplicado pelo soft floor abaixo. |

## Hard / soft caps triggered

| Cap | Type | Stable ID | Why |
|---|---|---|---|
| Citation density low | SOFT FLOOR (cap 89) | `soft_floor_citation_density_low` | 0.66 citações / 200 palavras (threshold < 1.0). 15 citações em 4517 palavras. Não bloqueia avanço; cap apenas. |

Nenhum HARD CAP disparado (sem `empty_corner_*`, sem `fabricated_citation`, sem `mandatory_section_missing`, sem `insufficient_adrs`, sem `question_budget_violated`, sem `method_missing`).

## Smells detected (4 hits)

| Category | Count | Severity |
|---|---|---|
| weak_imperatives | 2 | penalty -3 each |
| loopholes | 1 | penalty -3 |
| vague_pronouns | 1 | penalty -2 |
| **Total penalty** | — | **-11** |

(Detalhe por linha está no JSON report.)

## Decision

Per `cycle-discover.md § Soft gates`:
> "SHIPPABLE_WITH_CAVEATS — at most. Skill distillation tail still runs but candidate skill gets careful review."

Verdict ≥ SHIPPABLE_WITH_CAVEATS → **plano apto para `/discover-execute r1-2-chunkers`**. O cap por citation density é informativo (4517 palavras é um plano substancial; muitas decisões são derivadas dos paths já citados em D2/Q1-Q8 sem novos paths necessários). Risk acceptable per § Soft gates.

## Artefatos persistidos

- JSON: `.claude/knowledge-base/reviews/r1-2-chunkers-discover-plan-confidence-2026-06-03.json`
- MD (este): `.claude/knowledge-base/reviews/r1-2-chunkers-discover-plan-confidence-2026-06-03.md`
