# Edge Case Review — edge-scopes-foundation (M10 implementation plan)

Date: 2026-07-01
Plan analyzed: .claude/knowledge-base/plans/edge-scopes-foundation-plan.md
Tasks analyzed: 5 (T1.1, T2.1, T3.1, T3.2, T4.1)
Cases found: 5 (EDGE: 2, NEGATIVE: 3 | MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 2)

> Note: the DISCOVER-phase edge-case review already absorbed the five structural
> edges (six Principal-construction sites, migration 0010, no-widen, per-site scope
> set, two-axis doc) into the blueprint. This review targets NEW **implementation-level**
> edges/negatives introduced by the plan's task decomposition — chiefly the JSONB read
> boundary in the pg-verifier row-map.

## MUST FIX

### EC-1: JSONB `scopes` read must guard against a malformed (non-array) stored value
- **Affected task:** T3.1
- **Kind:** NEGATIVE (invalid/unexpected stored value)
- **Family:** Format / Boundary
- **Scenario:** T3.1 maps `scopes: (r.scopes as string[] | null) ?? [...RAG_DATA_SCOPES]`. `drizzle`'s `jsonb('scopes')` is typed loosely; the `as string[]` cast is a trust boundary that lies at runtime. `??` only substitutes for `null`/`undefined` — a malformed row storing a JSON object `{}`, a string, or a number would pass the cast at compile time and yield a `Principal.scopes` that is NOT an array (every downstream `scopeSatisfies`/`.includes` then throws or misbehaves). M10 writes no scopes today (all rows NULL), but M12 WILL write this column — building the read defensively now (≤1 line) prevents a future corrupt row from breaking auth cluster-wide.
- **Impact:** A non-array JSONB value silently produces a broken Principal → runtime `TypeError` or a 403/500 on every data verb for that key.
- **Suggested fix:** Replace `?? ` with an `Array.isArray` guard — one predicate that handles NULL **and** malformed in one shot: `scopes: Array.isArray(r.scopes) ? (r.scopes as string[]) : [...RAG_DATA_SCOPES]`. Add the corresponding negative test (EC below). This strictly subsumes the `?? RAG_DATA_SCOPES` behavior (NULL still backfills) while also backfilling malformed.

## SHOULD TEST

### EC-2: empty-array `[]` stored scopes must be PRESERVED (no widen), not backfilled
- **Affected task:** T3.1
- **Kind:** EDGE (extreme of a valid stored value — the minimal non-null set)
- **Suggested test:** `pg_verifier_empty_array_scopes_stays_empty` — a row with stored `scopes = []` resolves to `Principal.scopes === []` (a future M12 "no-data-access" key must NOT be silently widened to `RAG_DATA_SCOPES`). This is the boundary companion to T3.1's `['rag:read']` no-widen test: `[]` is `Array.isArray`-true, so the EC-1 guard passes it through unchanged. Assert exactly `[]` (zero data scopes), NOT the backfill set.

### EC-3: malformed non-array JSONB backfills to RAG_DATA_SCOPES (the EC-1 negative)
- **Affected task:** T3.1
- **Kind:** NEGATIVE (invalid stored value)
- **Suggested test:** `pg_verifier_malformed_scopes_backfills_to_rag_data_scopes` — a row whose `scopes` column holds `{}` (or a bare string) resolves to `Principal.scopes === RAG_DATA_SCOPES`, proving the `Array.isArray` guard treats corruption as "unset" rather than propagating a broken value. Assert the result IS an array AND equals the data-scope set.

## DOCUMENT

### EC-4: `scopeSatisfies(granted, '')` with an empty required string returns false (no crash)
- **Kind:** NEGATIVE (degenerate input)
- **Accepted risk:** `granted.includes('')` is `false` and the implication loop finds no edge → returns `false`. No caller ever passes an empty required scope (the guard names a literal `rag:<verb>`), and false is the safe (deny) answer. The copied-verbatim theo-memory algorithm already behaves this way; no extra guard needed (fail-closed by construction).

### EC-5: the `as string[]` cast is a DB-trust boundary; writes are M12-controlled
- **Kind:** NEGATIVE (type-erasure at the JSONB boundary)
- **Accepted risk:** With the EC-1 `Array.isArray` guard in place, a non-array is coerced to the backfill; the remaining trust assumption is that an array's ELEMENTS are strings. Validating each element is a string is YAGNI for M10 (the DB is ours; M12's mint is the only writer and it writes `string[]` by construction). Recorded so M12 can add per-element validation if it ever accepts externally-supplied scope arrays.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 1 (EC-4) | 0 | 0 | 1 |
| T2.1 | 0 | 0 | 0 | 0 | 0 |
| T3.1 | 1 (EC-2) | 2 (EC-1,EC-3) | 1 (EC-1) | 2 (EC-2,EC-3) | 1 (EC-5) |
| T3.2 | 0 | 0 | 0 | 0 | 0 |
| T4.1 | 0 | 0 | 0 | 0 | 0 |

**Coverage check:** T3.1 (the only new I/O boundary — the JSONB read) has both an EDGE (`[]` preserved) and NEGATIVE (`{}`/null backfill) case. T1.1 is a pure function (negative degenerate covered, no I/O). T2.1/T3.2/T4.1 introduce no new input boundary.

**Verdict:** PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1: `Array.isArray` guard replaces `??` in the T3.1 row-map; strictly subsumes NULL-backfill and also handles malformed) + fold EC-2/EC-3 into T3.1's TDD. EC-4/EC-5 documented. Plan otherwise sound (5/5 Coverage-Matrix DoD items mapped, blueprint-backed).
