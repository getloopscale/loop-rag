---
slug: pdf-table-precision
created_at: 2026-07-10
goal: Kill tier-1 geometry false-positive tables (bullet-lists / multi-column prose) via content-aware guards, with zero genuine-table recall loss.
issue: 91
---

# Plan — PDF table precision (kill geometry-heuristic false positives) — fixes #91

## Context

Post-release M4 dogfood (`.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md`) proved the tier-1 pure-TS geometry backend (`reconstructTables`) is **content-blind**: any run of ≥3 y-aligned rows with equal cell count (≥2) and left-aligned columns becomes a `content_type='table'` chunk — so **bullet lists** and **multi-column prose** are misclassified as data tables. Because the hi_res caller (`packages/core/src/domain/loaders/unpdf-loader.ts:90-95`) REMOVES matched items from the text stream and re-emits them as table markdown, the defect is not benign: prose is fragmented out of context AND the table-chunk population is polluted → degraded retrieval. Filed as issue #91.

The design is fully specified by the discovery blueprint `.claude/knowledge-base/discoveries/blueprints/pdf-table-precision-blueprint.md` (3 false-positive classes T1/T2/T3, 3 guards A/B/C, recall-protection contract, 2 ADRs). This plan implements that blueprint.

## Goal

Add content-aware guards to `reconstructTables` so bullet-list (T1), prose-column (T2), and 2-column-prose (T3) runs are rejected, such that on the 7-PDF corpus the probe's false-positive table samples vanish AND the genuine-table count on `lyft_2021` / `uber_2021` / `irs_1040` does not decrease — measured by `packages/core/eval/pdf-ceiling-probe.ts`.

**Single observable metric:** after the fix, re-running `pdf-ceiling-probe.ts` shows (a) the T1/T2/T3 sample grids are no longer emitted as tables, AND (b) `table_chunks − table_false_positives` (genuine tables) for `lyft_2021`, `uber_2021`, `irs_1040` is ≥ its pre-fix value. A decrease in genuine-table count is a BLOCKER.

## Baseline Context

### Files that will be touched

| File | LoC today | Last touch | Role |
|---|---|---|---|
| `packages/core/src/domain/loaders/pdf-tables.ts` | 99 | `f00f102` 2026-07-10 | The heuristic under fix (`reconstructTables`, `groupIntoRows`, `columnsAlign`, `gridToMarkdown`). |
| `packages/core/src/domain/loaders/pdf-tables.test.ts` | 60 | `f00f102` 2026-07-10 | 5 existing unit cases (aligned grid, prose-not-table, 2-row floor, isolate-from-prose, empty). |
| `packages/core/eval/baselines/pdf-ceiling-probe.json` | (baseline) | `1a71faf` 2026-07-10 | Regenerated as the new guardrail baseline after guards land. |
| `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` | (evidence) | `1a71faf` 2026-07-10 | Append post-fix results (before/after FP%). |
| `CHANGELOG.md` | — | — | `### Fixed` entry (#91). |

### Current callers / dependents

- `reconstructTables` — **sole caller** `packages/core/src/domain/loaders/unpdf-loader.ts:90` (hi_res path). No cross-repo caller (internal loader symbol).
- `gridToMarkdown` (from pdf-tables) — `unpdf-loader.ts:95`. (Note: `office-table.ts` and `docling-map.ts` define their OWN `gridToMarkdown` — separate symbols, NOT touched.)
- The guards are internal to `reconstructTables`; its signature and the caller are unchanged → no wiring change, no API change.

### Domain glossary

- **run** — a maximal sequence of consecutive y-clustered rows sharing equal cell count with left-aligned columns (`pdf-tables.ts:86-90`).
- **marker column** — a column whose cells are ≥80% bullet/ordinal glyphs or whitespace (blueprint T1).
- **surviving column** — a column that remains after Guard A strips marker/whitespace columns.
- **genuine table** — `table_chunks − table_false_positives` from the probe (audit finding 3).

### Architecture boundaries affected

`pdf-tables.ts` is a pure domain module (no I/O, no imports beyond `PdfTextItem` type from `pdf-layout.js`). Guards are pure functions operating on `PdfTextItem[][]`. Per `rules/architecture.md § 2` (DIP) nothing external is introduced. Per `rules/parsimony-ladder.md` rung 4: reuse installed capability — the marker check is stdlib `RegExp`, the median is a `sort()[mid]` (same pattern already at `pdf-tables.ts:36`).

## Prior Art & Related Work

- **Discovery blueprint (this cycle):** `.claude/knowledge-base/discoveries/blueprints/pdf-table-precision-blueprint.md` — the authoritative design (taxonomy, guards, thresholds, ADRs, recall contract).
- **Evidence study:** `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` — the failure modes with real samples.
- **Local non-destructive pattern:** llama-index `unstructured_element.py:127` (keep non-tables as text) — adopted in ADR-2.
- **Local shape-guard precedent:** our own `packages/core/src/domain/loaders/office-table.ts:61` (`isEmittableTable`, `width >= 2`) — guards A extends it with content.
- **Domain knowledge (labeled, not local-file-cited):** pdfplumber `text` strategy (short word-runs make columns), camelot `stream` (whitespace-gap columns) — frame the *why*; the *numbers* are ours (blueprint §3).

## ADRs

### ADR-1 — Guard inside the cheap geometry heuristic, do NOT escalate to docling

**Decision:** Add content-aware guards (A/B/C) to `reconstructTables`; keep docling as the opt-in escalation it already is.
**Rejected alternative — route all hi_res PDFs to docling for "real" table detection:** rejected because the evidence study shows tier-1 *over-detects*, not garbles (audit finding 3) — docling would treat the wrong problem; docling is a 4–11 GB in-cluster service (heavyweight for a ~100-line heuristic defect — YAGNI/KISS/Don't-Reinvent, `CLAUDE.md §§ 9-11`); the fix inspects `PdfTextItem.str` we already have (zero new dependency). Cited: blueprint ADR-1.

### ADR-2 — Reject-to-text on guard failure; strip-and-recount markers rather than blanket-reject

**Decision:** A rejected run pushes NO `ReconstructedTable`; its items stay in the text stream (non-destructive, per llama-index `unstructured_element.py:127`). Guard A *strips* marker columns and re-counts, rather than rejecting any run that merely *contains* a marker column.
**Rejected alternative — reject any run containing a marker column outright:** rejected because a legitimate table can carry a leading bullet/numbering column (numbered line items with real value columns); blanket rejection would create a recall regression violating the blueprint §4 contract. Cited: blueprint ADR-2.

## Dependencies

**No new runtime or dev dependencies** (ADR-1, blueprint Coverage Corner 2 + `rules/parsimony-ladder.md` rung 4). The guards use only stdlib `RegExp` and array `sort()` (median), operating on `PdfTextItem.str` already extracted by the M1 loader. Rule 9 (Don't Reinvent) column: N/A — no library is added; the rejected heavyweight alternative (camelot/pandas via docling) is declined in ADR-1.

| Package | Version | Change | Rule-9 justification |
|---|---|---|---|
| (none) | — | no dependency added or bumped | The fix inspects data already in memory; no external capability required. |

## Dependency Graph

```
Phase 1 (guards, TDD unit)  →  Phase 2 (corpus regression + probe guardrail)  →  Phase 3 (integration validation)
  T1.1 Guard A ─┐
  T1.2 Guard B ─┼─ (compose in reconstructTables)  →  T2.1 corpus-derived tests  →  T3.1 full-suite + probe contract
  T1.3 Guard C ─┘                                      T2.2 probe before/after
```
T1.1 → T1.2 → T1.3 are ordered (Guard A must strip before B/C read surviving columns). Phase 2 depends on all of Phase 1. Phase 3 depends on Phase 2.

## Phase 1 — Content-aware guards in `reconstructTables`

### T1.1 — Guard A: strip marker/whitespace columns, re-count, reject if <2 real columns

#### Why this step
Kills T1 (marker/bullet column — the class the probe proxy under-counts). A bullet run `["•"," ","text"]` has a constant `•` column and a whitespace gutter; after stripping both, one real column remains → not a table. Must run first because B/C read *surviving* columns. Rationale: content-aware refinement of the ≥2-column consensus (llama-index `filter_table`, our `isEmittableTable`); cited blueprint Guard A.

#### Files to edit
- `packages/core/src/domain/loaders/pdf-tables.ts` — add `MARKER_RE`, `MARKER_COL_RATIO=0.8`, a pure `realColumnIndices(run)` helper; apply in `reconstructTables` before push.
- `packages/core/src/domain/loaders/pdf-tables.test.ts` — RED cases below.

#### TDD
- RED `test_guardA_bullet_column_run_is_not_a_table`: a 3-row run `["•","","the demand for our platform"]` / `["•","","our ability to attract"]` / `["•","","our ability to develop"]` → `reconstructTables` returns `[]` (after strip, 1 real column).
- RED `test_guardA_ordinal_marker_column_stripped`: rows led by `"1."`,`"2."`,`"3."` + one prose column → `[]`.
- RED `test_guardA_leading_bullet_with_two_value_columns_survives` (recall guard): rows `["•","Alice","30"]`,`["•","Bob","25"]`,`["•","Cara","41"]` → still ONE table with the 2 real value columns (strip the `•` column, 2 real remain). Assert rows drop the marker column.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_guardA_bullet_column_run_is_not_a_table` asserts `reconstructTables(bulletRun).length === 0`.
- `test_guardA_leading_bullet_with_two_value_columns_survives` asserts `reconstructTables(run)` returns exactly 1 table whose `rows[0]` equals `['Alice','30']` (marker column removed).
- A unit test asserts `MARKER_RE.test(x)` is `true` for each of `• · ▪ ◦ ‣ * - – 1. 2) a) (i)` and `false` for each of `30`, `Revenue`, `December 31`.

#### DoD
- `pnpm --filter @usetheo/rag test pdf-tables` green; `pnpm --filter @usetheo/rag typecheck` clean; lint clean on the file.

### T1.2 — Guard B: reject runs where every surviving column is long-text (median ≥ 40 chars)

#### Why this step
Kills T2 (prose column) and is the ONLY killer of T3 (2-column prose — geometrically a real grid, distinguishable only by content). Uses MEDIAN (resists one long header) and requires EVERY surviving column long (preserves mixed label+numeric tables). Rationale: pdfplumber philosophy (short word-runs make columns); cited blueprint Guard B + §4.2/§4.3.

#### Files to edit
- `packages/core/src/domain/loaders/pdf-tables.ts` — add `LONG_TEXT_MEDIAN_CHARS=40`, a pure `medianCellLen(colCells)` helper; apply to surviving columns.
- `packages/core/src/domain/loaders/pdf-tables.test.ts` — RED cases below.

#### TDD
- RED `test_guardB_two_column_prose_is_not_a_table`: 3 rows, both cells long sentences (≥45 chars each, mathpaper-style) → `[]`.
- RED `test_guardB_empty_gutter_plus_prose_column_is_not_a_table`: rows `["","<long 60-char prose>"]`×3 (billionaires-style; after Guard A drops the empty gutter, the surviving prose column median ≥40) → `[]`.
- RED `test_guardB_mixed_label_and_numeric_table_survives` (recall guard): rows `["Total revenue","17,455"]`,`["Cost of revenue","9,351"]`,`["Gross profit","8,104"]` → still a table (numeric column median short → guard does not fire, EVERY-column rule protects it).
- RED `test_guardB_uses_median_not_max`: a genuine numeric table with ONE long footnote cell in an otherwise-short column → still a table (median short).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_guardB_two_column_prose_is_not_a_table` and `test_guardB_empty_gutter_plus_prose_column_is_not_a_table` each assert `reconstructTables(run).length === 0`.
- `test_guardB_mixed_label_and_numeric_table_survives` asserts `reconstructTables(run).length === 1` (a run with ≥1 short-median column is preserved).
- `test_guardB_uses_median_not_max` asserts `reconstructTables(run).length === 1` when a numeric column has one long footnote cell (median short → not rejected).

#### DoD
- `pnpm --filter @usetheo/rag test pdf-tables` green; typecheck clean; lint clean.

### T1.3 — Guard C: require ≥1 surviving column with ≥2 distinct values

#### Why this step
Defense-in-depth backstop to Guard A: if a novel marker glyph escapes `MARKER_RE`, its column is still constant → caught here (a data column varies down the rows). Rationale: "a constant column carries no data" table-mining heuristic; cited blueprint Guard C.

#### Files to edit
- `packages/core/src/domain/loaders/pdf-tables.ts` — add a pure `hasVaryingColumn(survivingCols)` check; apply after A/B.
- `packages/core/src/domain/loaders/pdf-tables.test.ts` — RED cases below.

#### TDD
- RED `test_guardC_all_constant_columns_is_not_a_table`: 3 rows where every surviving column repeats one value (e.g. `["→","→"]`×3 with a non-regex glyph) → `[]`.
- RED `test_guardC_varying_column_survives` (recall guard): the `alignedTable()` fixture (Name/Age varies) → still a table (regression: existing behavior preserved).

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_guardC_all_constant_columns_is_not_a_table` asserts `reconstructTables(run).length === 0`.
- `test_guardC_varying_column_survives` asserts `reconstructTables(alignedTable()).length === 1`.
- `pnpm --filter @usetheo/rag test pdf-tables` shows all 5 pre-existing cases still passing (0 failures).

#### DoD
- Full `pdf-tables` suite green; typecheck + lint clean.

## Phase 2 — Corpus regression + probe guardrail

### T2.1 — Corpus-derived regression fixtures from the real FP samples

#### Why this step
The unit tests above use synthetic grids; this task pins the fix to the ACTUAL probe samples (lyft/uber T1, billionaires T2, mathpaper T3) so a future refactor cannot silently reintroduce the FP. Cited blueprint Coverage Corner 1.

#### Files to edit
- `packages/core/src/domain/loaders/pdf-tables.test.ts` — add a `describe('FP corpus regression')` block reconstructing the exact `table_samples` grids from `pdf-ceiling-probe.json` as `PdfTextItem[]` (plausible coordinates) and asserting `reconstructTables` returns `[]` for each; plus an `irs_1040`-style short-token grid asserting it STILL returns a table (canary, blueprint §4.4).

#### TDD
- RED `test_corpus_lyft_bullet_sample_yields_no_table` (T1 real sample) → `[]`.
- RED `test_corpus_billionaires_prose_sample_yields_no_table` (T2 real sample) → `[]`.
- RED `test_corpus_mathpaper_2col_prose_sample_yields_no_table` (T3 real sample) → `[]`.
- RED `test_corpus_irs1040_short_token_grid_still_a_table` (recall canary) → 1 table.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `test_corpus_lyft_bullet_sample_yields_no_table`, `test_corpus_billionaires_prose_sample_yields_no_table`, and `test_corpus_mathpaper_2col_prose_sample_yields_no_table` each assert `reconstructTables(sample).length === 0`.
- `test_corpus_irs1040_short_token_grid_still_a_table` asserts `reconstructTables(grid).length === 1`.

#### DoD
- `pnpm --filter @usetheo/rag test pdf-tables` green; typecheck + lint clean.

### T2.2 — Probe before/after guardrail + regenerate baseline

#### Why this step
The end-to-end proof against the 7 real PDFs (not synthetic). The probe's `table_false_positives` proxy + the vanished-samples check is the observable metric from the Goal. Regenerating the committed baseline records the improved state (reproducibility evidence, per `rules/cycle-analysis.md § 7`). This is the wiring "runtime metric" pillar for a pure-heuristic change.

#### Files to edit
- `packages/core/eval/baselines/pdf-ceiling-probe.json` — regenerate after guards land.
- `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` — append a "Post-fix (#91)" section with the before/after FP table.

#### TDD
- This task is a measurement, not a unit under TDD. Its acceptance is asserted by the probe run + the §4.1 contract check (below), executed as a command and recorded in the audit. No production symbol is added here (blueprint Coverage Corner 3).

#### Concurrency tests
(none — single-threaded)

#### Failure scenarios
(none — no external I/O; the probe reads local PDF buffers, no network/DB/queue.)

#### Acceptance criteria
- Running `pnpm --filter @usetheo/rag exec node --import tsx eval/pdf-ceiling-probe.ts --extra irs_1040=<local>` produces a `pdf-ceiling-probe.json` where summed `table_false_positives` across the corpus is strictly lower than the pre-fix baseline value.
- A diff of the new `table_samples` against the pre-fix JSON shows the lyft/uber (T1), billionaires (T2), and mathpaper (T3) sample grids are absent.
- For `lyft_2021`, `uber_2021`, `irs_1040`, the computed `table_chunks − table_false_positives` in the new JSON is ≥ its value in the pre-fix baseline (BLOCKER if any decreases).
- The audit file gains a "Post-fix (#91)" section rendering the before/after FP table.

#### DoD
- New baseline committed; audit updated; the genuine-table-count contract holds (BLOCKER if violated).

## Phase 3 — Integration Validation

### T3.1 — Full-suite + gates + evidence

#### Why this step
The "eat your own cooking" gate: the fix is not done until the full chain is green and the evidence is recorded.

#### Files to edit
- `CHANGELOG.md` — `### Fixed` entry (#91).

#### TDD
- No new unit; this is the aggregate gate.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` exits 0 with 0 failures (all core tests, incl. the M4 `pdf-layout.integration.test.ts` uber 10-K case).
- `pnpm --filter @usetheo/rag typecheck` exits 0; `pnpm --filter @usetheo/rag lint` and `pnpm --filter @usetheo/rag-api lint` each exit 0.
- `pnpm --filter @usetheo/rag-api test file-to-text` exits 0 with 0 failures (the hi_res caller unchanged; no regression).
- The T2.2 genuine-table-count contract holds (asserted by the diff described in T2.2).

#### DoD
- All gates green; CHANGELOG updated; `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.

## Coverage Matrix

| Goal claim / blueprint element | Task(s) |
|---|---|
| Kill T1 (marker/bullet column) | T1.1 (Guard A), T1.3 (Guard C backstop), T2.1 (lyft/uber sample) |
| Kill T2 (prose column) | T1.2 (Guard B), T2.1 (billionaires sample) |
| Kill T3 (2-column prose) | T1.2 (Guard B — sole killer), T2.1 (mathpaper sample) |
| No genuine-table recall loss (BLOCKER) | T1.1/T1.2/T1.3 recall-guard tests, T2.1 irs canary, T2.2 genuine-count contract |
| Zero new dependency | ADR-1; all tasks (stdlib RegExp + median only) |
| Reject-to-text, non-destructive | ADR-2; Guard design (reject = no push) |
| Observable metric (probe) | T2.2 |
| Full-chain green | T3.1 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Guard B threshold (40) rejects a genuine table of long-label rows | HIGH | MEDIAN not max + EVERY-column-long rule (mixed tables survive); `irs_1040` + 10-K canaries in T1.2/T2.1; probe genuine-count contract in T2.2 is a BLOCKER gate. | plan |
| `MARKER_RE` misses an exotic bullet glyph → residual T1 | MEDIUM | Guard C (constant-column) backstops any marker the regex misses (blueprint Guard C). | plan |
| Thresholds are heuristics-we-chose (not library defaults) → may need tuning on new corpora | MEDIUM | Labeled honestly (blueprint §3); the probe is the tuning harness; any change documented in CHANGELOG. | plan |
| Over-stripping a whitespace column that was a real (empty-valued) data cell | LOW | Guard A strips only ≥80% marker/whitespace columns; a genuinely-populated column is never ≥80% whitespace. | plan |

## Unresolved Questions

(none — every decision is resolved by the blueprint; thresholds are chosen and tunable via the probe.)

## Failure scenarios

(none — no external I/O touched. `reconstructTables` is a pure function over in-memory `PdfTextItem[]`; the probe reads local file buffers only, no network/DB/queue.)

## Global Definition of Done

- All Phase 1-3 tasks' DoD met.
- `pnpm --filter @usetheo/rag test` + `typecheck` + lint: PASS (core). `pnpm --filter @usetheo/rag-api test` + typecheck + lint: PASS (caller unchanged).
- Probe §4.1 contract: FP down AND genuine-table count not down (BLOCKER).
- File size budget: `pdf-tables.ts` stays < 250 LoC (currently 99; guards add ~60).
- CHANGELOG `### Fixed` entry referencing #91.
- `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
