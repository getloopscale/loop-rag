# Discover Edge Case Review — filter-parity-sql

Date: 2026-06-23
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/filter-parity-sql-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

All cited paths verified to exist AND to contain the claimed content:
- `r2r/py/core/providers/database/filters.py` — NULL handling at l.357-363, `!=` l.372, `NOT IN` l.424, vacuous-truth l.107/132 (confirmed by read).
- `llama-index/.../vector_stores/types.py` — `FilterOperator.NE="!="` l.70, `NIN="nin"` l.74, `FilterCondition.NOT` l.91 ("negates the filter condition") (confirmed by grep).

## SHOULD TEST

### EC-1: Q1 conflates two distinct NULL cases — filter-value-is-NULL vs row-key-ABSENT (the actual footgun)
- **Affected question:** Q1
- **Scenario:** r2r's NULL branch (`filters.py:357-363`) handles when the **filter value** is `None` (`$eq null` → `IS NULL`, `$ne null` → `IS NOT NULL`). But the M4 footgun is different: when the **row's key is absent**, `metadata->>'k'` is SQL NULL, so r2r's standard `field != placeholder` (l.372) yields `NULL != 'v'` → `NULL` → the absent-key row is **dropped** from a `$ne`. If the blueprint reads l.357-363 and concludes "r2r handles NULL", it draws the WRONG lesson for our absent-key case.
- **Impact:** blueprint recommends r2r's pattern verbatim and the M4 `$ne`/`$nin`/`$not` silently drops absent-key rows — the exact bug M4 exists to avoid.
- **Suggested halt-loop checkpoint:** before marking Q1 done, the blueprint MUST explicitly separate "filter value is NULL" (r2r l.357-363) from "row key is absent" (does r2r wrap negation with `IS NULL OR …`? grep `filters.py` for `IS NULL OR` — if absent, record "r2r does NOT special-case absent-key negation" and recommend our composer add the `IS NULL OR NOT(...)` guard).

## DOCUMENT

### EC-2: llama-index core is an operator MODEL, not a SQL translator
- **Accepted risk:** `llama-index-core/.../vector_stores/types.py` defines the `FilterOperator`/`FilterCondition` enums (incl. `NOT`), but the actual SQL emit lives in provider packages under `llama-index-integrations/` (out of scope per DA1, non-JSONB-text dialects). So Q3 answers "how negation is MODELED" (operator vs condition-wrapper), NOT "how it's translated to SQL". That's the intended use — llama-index informs our API shape (`$not` as a wrapper vs a value-op), r2r informs the SQL emit. Recorded so the executor does not go hunting for SQL in llama-index core and burn budget.

### EC-3: r2r may not test absent-key negation (Q4 could come back empty)
- **Accepted risk:** Q4 may find r2r's filter tests do not cover the absent-key-negation case. The plan already permits an honest "r2r does not test this" answer (with the proving grep). That negative result is itself valuable — it tells M4 to ADD that integration test ourselves. No plan change needed; flagged so the executor treats a null finding as a valid answer, not a failure.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 (EC-1) | 0 |
| Q2 | 0 | 0 | 0 | 0 |
| Q3 | 1 | 0 | 0 | 1 (EC-2) |
| Q4 | 1 | 0 | 0 | 1 (EC-3) |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 0 | 0 | 0 | 0 |

**Verdict:** DISCOVERY PLAN OK — 0 MUST FIX. EC-1 (the NULL-value vs absent-key distinction) is the crux of the whole discovery; absorb it as a halt-loop checkpoint so the blueprint cannot hand-wave it. EC-2/EC-3 documented to keep the executor on-budget and to treat negative findings as valid.
