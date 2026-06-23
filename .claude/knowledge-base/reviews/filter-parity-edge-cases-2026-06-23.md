# Edge Case Review — filter-parity (M4)

Date: 2026-06-23
Tasks analyzed: 5 (T1.1, T1.2, T2.1, T3.1, T3.2)
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: empty `$or: []` returns match-ALL instead of match-NONE (correctness hole exposed by M4)
- **Affected task:** T1.2 (logical operators)
- **Family:** Boundary
- **Scenario:** `composeLogical` (`filter-composer.ts:126`) returns `''` when every child is empty, and the schema does NOT reject an empty `$or:[]` (no `.min(1)`, `metadata-filter.ts:74`). `''` means "no constraint" → match ALL rows. For `$and:[]` that is correct (vacuously true); for `$or:[]` it is WRONG — an empty disjunction is vacuously FALSE (match none, per r2r `filters.py:132`). Today `$or` is walled off at HTTP; M4 exposes it, making this reachable by external callers.
- **Impact:** a caller sending `{$or: []}` (often a query-builder bug) gets EVERY row back instead of none — a silent over-retrieval / potential data-exposure-across-filter-intent. Exactly the precision hole M4 exists to close.
- **Suggested fix:** in `composeLogical`, when `nonEmpty.length === 0`: return `'FALSE'` for `$or` and `''` (vacuous-true) for `$and` (mirror r2r `filters.py:107/132`). 3 lines. Add to T1.2.

## SHOULD TEST

### EC-2: `$not` over an operator-object / multi-field inner — absent-key NULL-safety not guaranteed
- **Affected task:** T1.2
- **Suggested test:** `test_not_over_operator_object_absent_key()` — assert the documented behavior of `{$not:{score:{$gt:5}}}` and `{$not:{a:"x",b:"y"}}` against the emitted SQL. The plan's NULL-safe wrap (`IS NULL OR NOT(...)`) is specified only for the single-field bare-eq inner; for an operator-object or multi-field inner, `$not` emits plain `NOT(inner)` with SQL three-valued logic (absent keys may NOT match). The test must PIN whichever behavior is chosen so it cannot drift silently. Recommended: NULL-safe wrap when the inner is a single field key (detectable: inner object has exactly one non-`$` key); plain `NOT(...)` otherwise, documented (EC-4).

### EC-3: `findUnsupportedOperator` must reject a disallowed op nested inside `$not` AND inside `$or`
- **Affected task:** T2.1
- **Suggested test:** `test_unsupported_op_inside_not_and_or_rejected()` — `{$not:{$regex:...}}` → 422 (object recursion) AND `{$or:[{a:{$regex:...}}]}` → 422 (array recursion). The current code recurses into arrays for `$`-keys (`retrievals.ts:119-126`) but a non-`$` field with an operator-object value inside an `$or` child goes through the `else` branch (`:127`) — confirm that path catches `$regex` too. Pin both recursion directions.

## DOCUMENT

### EC-4: group-level `$not` deliberately diverges from MongoDB's field-level `$not`
- **Affected task:** T1.2
- **Accepted risk:** In MongoDB, `$not` is a FIELD-level operator (`{field:{$not:{$gt:5}}}`); top-level logical ops are `$and`/`$or`/`$nor`. This plan adopts llama-index's GROUP-level `$not` (`{$not:{...}}`, `types.py:91`) per ADR D1. That is a conscious divergence from strict Mongo semantics, chosen for a single coherent wrapper shape. Document it in the composer doc-comment + CHANGELOG so callers expecting Mongo field-level `$not` are not surprised. No code change beyond the doc note; the ADR already records the decision.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 3 | 1 (EC-1) | 1 (EC-2) | 1 (EC-4) |
| T2.1 | 1 | 0 | 1 (EC-3) | 0 |
| T3.1 | 0 | 0 | 0 | 0 |
| T3.2 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1 empty-`$or` match-all bug, cheap 3-line fix in `composeLogical`). EC-2/EC-3 add tests that pin behavior; EC-4 is a doc note. Absorb EC-1 into T1.2 + add the EC-2/EC-3 tests, then re-score.
