# Review: pdf-table-precision (#91) — tier-1 table false-positive guards

**Date:** 2026-07-10
**Reviewers:** 3 independent lenses — correctness/architecture, cross-validation/tests, adversarial recall/precision
**Findings:** 0 BLOCKER, 0 HIGH, 3 MEDIUM (all resolved/documented), 1 LOW (resolved)
**Verdict:** READY_TO_MERGE

## Disagreement protocol — the review caught a real precision gap

The correctness lens returned CLEAN; the adversarial lens found FINDING 1 (exotic pointer glyphs escaping `MARKER_RE`). Per honesty (Rule 3) the disagreement was **verified empirically, not voted**: a RED test (`test_guardA_arrow_bullet_column_is_not_a_table`) confirmed a `►`-led bullet list survived as a table pre-fix. The correctness lens's claim that "Guard C backstops exotic markers" was **wrong** — Guard C only fires when ALL surviving columns are constant, and here the text column varies. The adversarial lens was right.

## Findings + resolution

| # | Lens | Severity | Finding | Resolution |
|---|---|---|---|---|
| F1 | adversarial | MEDIUM→resolved | Exotic pointer glyphs (`►`/`➤`/`»`…) escaped `MARKER_RE` → bullet list mislabeled as table | `MARKER_RE` glyph class expanded (production + probe kept in sync); `test_guardA_arrow_bullet_column_is_not_a_table`; re-verified 0 corpus regression |
| F2 | adversarial | MEDIUM→documented | Genuine 2-col table with BOTH columns long prose ("Risk\|Mitigation") rejected by Guard B | Intentional trade-off (Guard B is the sole T3 killer; both-long is content-indistinguishable from prose). Zero impact on real corpus (53→53). Documented in code + impl summary; routes to docling opt-in (demand-gated) |
| F3 | cross-validation | MEDIUM→resolved | Empty-gutter test name misrepresented which guard fires | Renamed `test_guardA_strips_single_prose_column_after_empty_gutter_strip` |
| F4 | cross-validation | MEDIUM→resolved | Missing §4.1 boundary tests (0.8 marker ratio, 40-char median) | Added `test_guardB_median_exactly_40_rejects`, `test_guardB_median_39_survives`, `test_guardA_marker_ratio_at_0_8_boundary_strips_column` |
| F5 | cross-validation | LOW→resolved | Probe duplicates guard constants (DRY hazard) | Sync note added to both `MARKER_RE` sites; duplication justified (independent oracle breaks circularity) |

## What all lenses agreed on (verified)

- **Correctness:** `MARKER_RE` matches markers/ordinals and not data (`30`, `Revenue`, `1,234`); no ReDoS; guard order A→B→C correct; median resists outliers; grid indexing safe.
- **Cross-validation:** every plan task T1.1–T3.1 maps to a commit with backing evidence; all ACs satisfied; guard tests are genuine (not tautological); recall proven by both unit canaries AND the sound probe classifier.
- **Non-destructive (ADR-2):** a rejected run pushes nothing → items stay as text.
- **DIP:** pure functions, zero new dependency.

## Quality gates

- Unit: `pdf-tables.test.ts` 23/23. Core suite: 719 pass. Typecheck: PASS. Core + api lint: 0 errors.
- API `file-to-text`: 26/26 (hi_res caller unchanged). Uber 10-K integration: 3/3.
- Probe (sound classifier): tables 153→53, **genuine 53→53 (Δ=0, zero recall loss)**, residual FP 0.
- `/code-quality`: PASS.

## Handoff

**READY_TO_MERGE.** The adversarial-verified precision gap (F1) is fixed + re-verified; the recall trade-off (F2) is an intentional, documented, zero-impact design choice routing truly-ambiguous tables to the docling opt-in. Proceed to `/release`.
