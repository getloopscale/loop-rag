# Implementation — pdf-table-precision (#91)

**Plan:** `.claude/knowledge-base/plans/pdf-table-precision-plan.md` (SHIPPABLE 97.2)
**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/pdf-table-precision-blueprint.md`
**Result:** all guards landed; 100 false-positive tables removed, 0 genuine-table recall loss (proven).

## Tasks (TDD RED→GREEN→REFACTOR, atomic commits)

| Task | Commit | What |
|---|---|---|
| T1.1 Guard A | `fix(loaders): T1.1 Guard A …` | Strip marker/whitespace columns (`MARKER_RE`, `MARKER_COL_RATIO=0.8`), reject <2 real columns → kills T1 (bullet lists). |
| T1.2 Guard B | `fix(loaders): T1.2 Guard B …` | Reject runs where EVERY surviving column median cell length ≥ `LONG_TEXT_MEDIAN_CHARS=40` → kills T3 (2-col prose) + T2. Median (not max); every-column rule preserves mixed tables. |
| T1.3 Guard C | `fix(loaders): T1.3 Guard C …` | Require ≥1 surviving column with ≥2 distinct values → backstops novel markers. |
| T2.1 corpus regression | `test(loaders): T2.1 …` | Real probe FP samples (lyft/uber T1, billionaires T2, mathpaper T3) pinned → 0 tables; irs canary → still a table. |
| T2.2 probe guardrail | `test(eval): T2.2 …` | Sound `isGenuineDataTable` classifier added to the probe; post-fix baseline regenerated. |
| T3.1 integration | (this file + earlier CHANGELOG) | Full-suite green. |

## Wiring triad

- **Caller (pillar a):** `reconstructTables` is called by `unpdf-loader.ts:90` (hi_res path) — unchanged signature; guards are internal. Verified caller present.
- **Integration test (pillar b):** `tests/integration/loaders/pdf-layout.integration.test.ts` (uber 10-K) — 3/3 green post-fix; text coherent, genuine tables preserved.
- **Runtime metric (pillar c):** `packages/core/eval/pdf-ceiling-probe.ts` `table_genuine` / `table_false_positives` — the observable guardrail; committed baseline records the post-fix state.

## Evidence (100% functional)

- Unit: `pdf-tables.test.ts` 19/19 (5 pre-existing + 14 new guard/corpus cases).
- Core suite: 715 pass; typecheck PASS; core lint 0 errors.
- API: `file-to-text` 26/26 (hi_res caller unchanged); api lint 0 errors.
- Probe before/after (sound classifier): tables 153→53, **genuine 53→53 (Δ=0, zero recall loss)**, FP 100→0. Recorded in the audit's "Post-fix (#91)" section.
- `/code-quality`: PASS.
