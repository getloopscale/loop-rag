# Edge Case Review — v8-m5-hierarchical-at-scale

Date: 2026-07-14
Tasks analyzed: 3 (T1.1 allLevels knob, T2.1 verdict, T3.1 driver)
Cases found: 3 (EDGE: 1, NEGATIVE: 2 | MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 1)

## MUST FIX

### EC-1: the default SQL MUST keep `c.level = 0` exactly — a whitespace/param slip silently changes production
- **Affected task:** T1.1
- **Kind:** NEGATIVE (a wrong-default failure)
- **Family:** State / Format
- **Scenario:** The conditional-filter construction (`levelFilter = allLevels ? '' : 'AND c.level = 0'`) must, on
  the DEFAULT path, produce a query byte-equivalent to today's (which filters level 0). A slip (wrong branch,
  dropped `AND`, a param-index shift) would silently make production retrieve ALL levels — a production behavior
  change disguised as a measurement knob.
- **Impact:** Production `strategy:'global'` silently changes hierarchy policy (the exact thing v7-M4 discipline
  forbids without evidence).
- **Suggested fix:** The T1.1 test `test_global_retriever_defaults_to_level_zero` MUST assert the DEFAULT path
  still filters level 0 (assert on the executed SQL string containing `c.level = 0`, OR a behavioral test where a
  level-1 community is NOT returned by the default retriever but IS by `allLevels:true`). Already in the plan
  TDD — this promotes it to a MUST-verify: the default-path assertion is non-negotiable.

## SHOULD TEST

### EC-2: all-levels retriever with zero level-1+ communities (shallow hierarchy)
- **Affected task:** T3.1
- **Kind:** EDGE (a valid-but-degenerate extreme)
- **Suggested test:** `test_v8_m5_all_levels_equals_l0_when_hierarchy_is_shallow` — when the Louvain hierarchy has
  only level 0 (small/flat corpus), `global_all` retrieves the SAME set as `global_l0`, so the delta is ~0 →
  STAY_LEVEL_0. EDGE → the verdict is correct (STAY) at the shallow-hierarchy boundary; the audit notes the
  hierarchy depth (per v7-M4's "2 levels" context). Covered at the verdict level by `test_m5_stay_when_below_margin`.

## DOCUMENT

### EC-3: community-hit structurally favors all-levels (more reports to hit)
- **Kind:** NEGATIVE (a metric bias, consciously accepted)
- **Accepted risk:** `communityReportHitRate` counts ANY `community_id` hit; all-levels has strictly ≥ the reports
  level-0 has, so its hit-rate is ≥ level-0 by construction — a coverage artifact, NOT answer quality. Already
  the load-bearing D2 decision + Drawbacks row 1: the verdict requires a MARGIN and the audit states the
  coverage-not-quality caveat; production stays level-0 unless a real margin AND (future M8) answer-quality
  confirm. No code fix — the honest framing + the margin gate + the STAY-by-default posture handle it.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 1 | 1 | 0 | 0 |
| T2.1 | 0 | 0 | 0 | 0 | 0 |
| T3.1 | 1 | 1 | 0 | 1 | 1 |

**Coverage check:** T1.1's default-preservation NEGATIVE is the load-bearing production-safety case (MUST verify
the default still filters level 0). T3.1's shallow-hierarchy EDGE + the metric-bias DOCUMENT are handled by the
verdict margin + the honest caveat. No new MUST-FIX beyond EC-1's promotion.

**Verdict:** PLAN OK — EC-1 is already in the plan TDD (promoted to non-negotiable); EC-2/EC-3 folded into the
verdict tests + the documented D2 caveat.
