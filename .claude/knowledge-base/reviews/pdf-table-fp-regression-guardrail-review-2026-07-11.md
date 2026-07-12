# Review: pdf-table-fp-regression-guardrail (#91 DoD-gap closure)

**Date:** 2026-07-11
**Reviewers (spawned agents):** 2 parallel (test-quality/guard-strength, honesty/cross-validation) + 1 re-verification
**Findings:** 0 BLOCKER; 1 MEDIUM + 1 LOW — both fixed
**Verdict:** READY_TO_MERGE

## Scope

`git diff a295e11..HEAD` — the #91 guardrail slice (commits a3085b4 + review-fix 518ded2). Automates the table false-positive regression guardrail #91's own "Sugestão de fix" called for but never delivered (the FP metric was a manual eval probe with 0 assertions, absent from CI). It: (1) extracts the sound `isGenuineDataTable` oracle from `eval/pdf-ceiling-probe.ts` into a first-class, unit-tested module `genuine-table-oracle.ts` (eval imports it — one DRY oracle); (2) adds `pdf-table-fp-regression.test.ts` running the LIVE `reconstructTables` over committed corpus-representative fixtures, asserting FP=0 + genuine-table recall. **The shipped #91 fix (`pdf-tables.ts`) is UNTOUCHED — this is a guard around it, not re-work.** Plan: `pdf-table-fp-regression-guardrail-plan.md` (SHIPPABLE 93.6). Code-quality: PASS.

## Findings (all resolved before merge)

| Sev | Summary | Status |
|---|---|---|
| MEDIUM | the 2-row "two-column prose" FP fixture was rejected by `reconstructTables`' `minRows` gate BEFORE reaching Guard B → Guard B (`LONG_TEXT_MEDIAN_CHARS`) was only covered at the oracle, not the live loader; a Guard B regression would slip through | **FIXED** 518ded2 — the prose fixture now has 3 rows so it reaches Guard B; **mutation-verified**: breaking `LONG_TEXT_MEDIAN_CHARS` (40→9999) now FAILS the FP=0 test, restore → passes. Re-verified RESOLVED |
| LOW | the FP-side `expect(tables.every(oracle))` is vacuous while the guards hold; the "defense-in-depth" comment oversold it | **FIXED** 518ded2 — comment retitled to "the FP=0 catch: dormant while the guards hold, fires if a regression emits over an FP shape" (accurate) |

## The critical question — is it a REAL guard? — YES (mutation-proven, twice)

Both reviewers independently ran mutation tests on the shipped (untouched) `pdf-tables.ts`:

| Guard mutation | Guardrail result |
|---|---|
| Guard A (`MARKER_COL_RATIO` 0.8→999): bullet/ordinal cols not stripped | **FP=0 test FAILS** — "lyft bullet-list: a false-positive table was emitted" |
| Guard B (`LONG_TEXT_MEDIAN_CHARS` 40→9999): prose not rejected | **FP=0 test FAILS** — "billionaires two-column prose: a false-positive table was emitted" (after the 3-row fix) |
| Guard C (variation `>=2`→`>=999`): genuine tables dropped | **recall test FAILS** — "a genuine table was dropped" |

Restore → all pass. The guardrail bites on all three shipped content guards. It is not a rubber-stamp.

## Correctness

- **No re-work / no workaround (goal hard constraint):** `git diff a295e11..HEAD -- packages/core/src/domain/loaders/pdf-tables.ts` is EMPTY — the shipped #91 fix is untouched. Genuine new value: at `a295e11`, `isGenuineDataTable` was a local, non-exported, 0-assertion function in a manual eval runner not in CI (verified via `git show`).
- **Oracle independence (D1):** `genuine-table-oracle.ts` re-implements its own content check (own `MARKER_RE`), imports nothing from `pdf-tables.ts` — a genuine independent judge (its byte-verbatim move from the eval script is DRY, not a re-export of the loader's predicates).
- **CI-safety (D2, the #103 lesson):** fixtures are committed geometry + the tracked `pdf-ceiling-probe.json` (`git check-ignore` → not ignored); zero dependency on gitignored corpus PDFs → no silent no-op in CI.
- **Recall non-vacuous:** `committedGenuineSamples()` returns 9 real genuine grids; each still emits ≥1 oracle-genuine table.
- **DRY:** the eval script now imports the shared oracle; no duplicate logic remains (verified).
- **CHANGELOG accurate (Rule 6):** describes a test guardrail + oracle extraction, explicitly states the shipped fix is untouched — no overclaim.

## Gates

- `pnpm -r test` — PASS (core 767, sdk 68, api 1323, mcp 59)
- `pnpm -r typecheck` — 0 errors
- `pnpm -r lint` — exit 0
- `/code-quality` — PASS
- guard mutation-proven load-bearing on Guards A, B, and C

## Handoff decision

READY_TO_MERGE. This closes the automated-regression-guardrail gap in #91's Definition of Done (the issue's "Sugestão de fix" explicitly listed "a métrica `table_false_positives` do probe como guardrail") — genuine new CYCLE work for #91, not re-work of the shipped precision fix. Next: `/release` (queued behind the open M23 release PR #102 — one develop→main release PR at a time; ad-hoc, no `milestone_id`, so the release skips the ROADMAP checkbox flip with a WARN).
