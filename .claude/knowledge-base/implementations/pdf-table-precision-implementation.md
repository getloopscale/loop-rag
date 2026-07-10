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

## Review (3 independent lenses) + review-fix

- **Correctness/architecture lens:** CLEAN (regex, guard order, median, DIP all verified).
- **Cross-validation/tests lens:** CLEAN with notes → applied: renamed the empty-gutter test to name the guard that actually fires; added §4.1 boundary tests (median==40 rejects / 39 survives; marker-ratio 0.8 boundary); added a probe↔production `MARKER_RE` sync note.
- **Adversarial lens (disagreement protocol — verified, not voted):**
  - **FINDING 1 (precision, VERIFIED real):** exotic pointer glyphs (`►`/`➤`/`»` …) escaped `MARKER_RE` → a bullet list survived as a table (the correctness lens wrongly claimed Guard C caught it — it does not when the text column varies). **Fixed:** `MARKER_RE` glyph class expanded (production + probe, kept in sync) + `test_guardA_arrow_bullet_column_is_not_a_table`. Re-verified: 0 corpus regression.
  - **FINDING 2 (recall, KNOWN TRADE-OFF, not a bug):** a genuine 2-column table whose BOTH columns are long prose (e.g. "Risk | Mitigation" with full-sentence cells) is rejected by Guard B. This is by design — Guard B is the sole killer of T3, which is geometrically identical to 2-column prose; only content-length distinguishes them, and a both-long "table" is content-indistinguishable from prose. On the real 7-PDF corpus this caused **zero** genuine-table loss (53→53). Such truly-ambiguous tables are the exact case the blueprint routes to the **docling opt-in** escalation (OCR/borderless axis). Documented; not actioned (demand-gated).

## Evidence (100% functional)

- Unit: `pdf-tables.test.ts` 19/19 (5 pre-existing + 14 new guard/corpus cases).
- Core suite: 715 pass; typecheck PASS; core lint 0 errors.
- API: `file-to-text` 26/26 (hi_res caller unchanged); api lint 0 errors.
- Probe before/after (sound classifier): tables 153→53, **genuine 53→53 (Δ=0, zero recall loss)**, FP 100→0. Recorded in the audit's "Post-fix (#91)" section.
- `/code-quality`: PASS.
