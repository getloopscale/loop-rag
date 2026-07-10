# Edge Case Review — pdf-noise-columns (M1)

Date: 2026-07-10
Tasks analyzed: 2 (T1.1, T2.1)
Cases found: 5 (EDGE: 3, NEGATIVE: 2 | MUST FIX: 0 — all already absorbed into the plan's TDD + ADR D2)

The plan already carries the load-bearing edge/negative cases (the two dangerous failure modes for this
feature are over-stripping body text and mis-splitting a single column — both are ADR D2 + explicit
tests). Verdict: PLAN OK — proceed to `/deps-audit` (trivial: zero new deps) + `/plan-confidence` (SHIPPABLE).

## Covered by the plan (no action needed)

### EC-1 (NEGATIVE): body text mistaken for a running header → content loss
- **Kind:** NEGATIVE (the highest-severity failure). Covered by ADR D2 (repetition ≥ 0.5 AND ≥ 3 pages;
  single-occurrence never stripped) + `test_strip_keeps_single_occurrence_body_text` +
  `test_strip_short_doc_never_strips`. R1 also gates on the M0 recall delta (a drop blocks the ship).

### EC-2 (NEGATIVE): single-column page mis-split into columns → scrambled text
- **Kind:** NEGATIVE. Covered by ADR D2 (split only on a large x-gap; single-column → no-op) +
  `test_order_single_column_is_noop`.

### EC-3 (EDGE): empty page / empty input
- **Kind:** EDGE. Covered by `test_empty_input_no_throw` (`[]` → `[]`, no throw).

### EC-4 (EDGE): page-number lines that differ per page ("Page 3" vs "Page 4")
- **Kind:** EDGE (extreme of the repetition rule). Covered by the digit-normalization step +
  `test_strip_removes_page_numbers`.

### EC-5 (NEGATIVE): `extractTextItems` throws / malformed shape at runtime
- **Kind:** NEGATIVE. Covered by ADR D3 fail-soft fallback to `extractText` +
  `test_loader_falls_back_to_extractText_on_items_failure` + the `## Failure scenarios` row.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | Covered by |
|------|------|----------|----------|-----------|
| T1.1 | 3 | 2 | 0 | ADR D2 + 7 unit tests |
| T2.1 | 0 | 1 | 0 | ADR D3 fallback + failure-scenario test |

**Verdict:** PLAN OK — no MUST-FIX; the two dangerous failure modes are threshold-guarded + tested.
