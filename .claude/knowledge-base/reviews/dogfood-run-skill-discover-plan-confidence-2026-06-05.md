# Discover-Plan-Confidence Report — dogfood-run-skill

**Date:** 2026-06-05
**Plan scored:** `.claude/knowledge-base/discoveries/plans/dogfood-run-skill-plan.md` (v1.1)
**Calibration status:** PROVISIONAL_v1 (no holdout — bands are SOTA defaults)

## Verdict

**SHIPPABLE** — final score `96.1/100`. Zero hard caps triggered. Plan structurally sound for `/discover-execute`.

## Per-dimension scores

| Dimension | Score | Weight | Contribution |
|---|---|---|---|
| research_coverage | 100.0 | 0.30 | 30.00 |
| reference_citations | 100.0 | 0.30 | 30.00 |
| plan_completeness | 100.0 | 0.25 | 25.00 |
| structural_risk | 74.0 | 0.15 | 11.10 |
| **Weighted avg** | — | 1.00 | **96.10** |

## Strengths

- **All 4 coverage corners populated** — tests (2 Qs), deps (1 Q), tools (2 Qs), techniques (3 Qs). Min ≥ 1 ✓, max ≤ 3 ✓.
- **All 10 mandatory sections present** — header, context, objective, in-scope, ADRs, research questions, coverage matrix, halt-loop checkpoints, acceptance criteria, global definition of done.
- **5 ADRs** — D1 (no external refs), D2 (time budget), D3 (Fase A skip for text-shape), D4 (evolutive operationalization), D5 (ADR 0002 ghost handling, v1.1).
- **Question budget OK** — 8 questions within the 5-10 range.
- **Zero fabricated citations** — by construction (ADR D1 forbids `knowledge-base/references/` citations; verified by checker: `total: 0, fabricated: 0`).

## Detractors (structural_risk -26 penalty)

| Category | Hits | Note |
|---|---|---|
| weak_imperatives | 6 | Verb choices like "should" / "may" where "MUST" / "MUST NOT" would lock semantics. Tolerable in advisory ADR prose. |
| vague_pronouns | 3 | "this", "it", "they" without explicit antecedent in a few sentences. |
| subjective_adjectives | 1 | One value judgment ("excellent", "good", or similar). |

Total smell hits: 10 (well below the soft_floor threshold of 20). Penalty -26 reduces structural_risk to 74/100, capped contribution at 11.1 — acceptable for a discovery plan.

## Hard caps audit

`hard_caps_triggered: []` — explicitly empty. None of the following fired:

- `empty_corner_{tests,deps,tools,techniques}` — all 4 covered
- `fabricated_citation` — zero `knowledge-base/references/` citations made
- `mandatory_section_missing` — 10/10 present
- `insufficient_adrs` — 5 ADRs (≥ 2 required)
- `question_budget_violated` — 8 questions (≤ 15 limit)
- `method_missing` — every question has explicit Fase A or "SKIP (D3)" + Fase B method

## Tooling note (transparency)

This score was produced AFTER fixing `.claude/rules/discover-plan-thresholds.txt`. The pre-existing file used `KEY = VALUE` format incompatible with the parser at `skills/discover-plan-confidence/scripts/run_discover_plan_score.py:89` (which uses `split("|")` — pipe separator, aligned with sibling files `discover-blueprint-thresholds.txt` and `plan-confidence-thresholds.txt`). The fix is independent of this slice and is committed as `fix(rules)` ahead of this report.

## Next action

Per the cycle-discover chain: proceed to `/discover-execute dogfood-run-skill` (halt-loop). Verdict SHIPPABLE ≥ SHIPPABLE_WITH_CAVEATS → no `/discover-plan-improve` needed.
