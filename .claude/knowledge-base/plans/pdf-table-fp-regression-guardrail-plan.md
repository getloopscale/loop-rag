---
slug: pdf-table-fp-regression-guardrail
issue: 91
created_at: 2026-07-11
goal: Automate the table false-positive regression guardrail #91's DoD called for — an independent isGenuineDataTable oracle wired as a CI test asserting the live reconstructTables emits zero false-positive tables (FP=0) with genuine-table recall preserved, over committed corpus-representative fixtures
---

# Plan: #91 — automate the table-FP regression guardrail (close the DoD gap)

> **Version 1.0** — #91's shipped fix (Guards A/B/C in `pdf-tables.ts`, rc.66) eliminated 100 false-positive tables (153→53) with zero recall loss (53→53). But the regression guardrail the issue's "Sugestão de fix" explicitly called for — *"a métrica `table_false_positives` do probe como guardrail"* — was never automated: `pdf-ceiling-probe.ts` is a MANUAL eval runner (0 assertions, not in CI) and the sound `isGenuineDataTable` oracle lives trapped inside it. A future change to the loader could silently reintroduce false positives and no CI gate would catch it. This plan closes that gap: it extracts `isGenuineDataTable` into an independent, exported, unit-tested oracle and adds an automated regression test that runs the LIVE `reconstructTables` over committed corpus-representative geometry fixtures, asserting the audit invariant (every emitted table is genuine → FP=0; genuine tables preserved → no recall loss). Zero new runtime dependencies; committed fixtures only (no gitignored PDF dependency). Closes the #91 DoD guardrail gap.

## Goal

> "Enable CI to catch a table false-positive regression in the PDF loader by wiring the independent `isGenuineDataTable` oracle into an automated test that runs the live `reconstructTables` over a committed corpus-representative fixture set, measured by that test asserting FP=0 (every emitted table passes the oracle) AND genuine-table recall preserved — failing if a future change reintroduces a bullet-list/prose false positive."

## Context

#91 (CLOSED/shipped rc.66, PR #92) fixed the tier-1 table-precision defect. Its own "Sugestão de fix" listed a regression contract: *"os 7 PDFs do corpus + a métrica `table_false_positives` do probe como guardrail (alvo: redução material de FP% sem perda de recall)."* The found false-positive cases were captured as unit tests in `pdf-tables.test.ts` (4 corpus-sample tests — bullet lists / prose → no table), which IS committed regression coverage for those specific shapes. What was NOT delivered: (a) the sound `isGenuineDataTable` content-oracle the audit used to prove 53→53 is trapped in the eval script (not exported, not tested, duplicated); (b) there is no automated invariant test tying the loader's OUTPUT to that oracle (FP=0) — the `153→53` proof was a one-time MANUAL `pdf-ceiling-probe.ts` run (0 assertions, absent from `package.json`/CI). This plan automates that guardrail.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/loaders/genuine-table-oracle.ts` (NEW) | 0 | — | the independent sound genuine-table oracle | — |
| `packages/core/src/domain/loaders/genuine-table-oracle.test.ts` (NEW) | 0 | — | oracle unit tests | — |
| `packages/core/eval/pdf-ceiling-probe.ts` | ~200 | `#91`-era | manual ceiling probe; defines a LOCAL `isGenuineDataTable` (dup) + `MARKER_RE` | probe output unchanged; import the shared oracle instead of the local dup (DRY) |
| `packages/core/src/domain/loaders/pdf-tables.ts` | 164 | `5605d72` (#91) | `reconstructTables` (Guards A/B/C) — the code under regression guard | UNTOUCHED (this slice adds a guard around it, does not modify the shipped fix — no re-work) |
| `packages/core/src/domain/loaders/pdf-tables.test.ts` | ~300 | `#91` | 23 guard tests incl. 4 corpus-sample regression tests | existing tests unchanged; a consolidated FP-invariant test is added |
| `packages/core/src/domain/loaders/pdf-table-fp-regression.test.ts` (NEW) | 0 | — | the automated FP=0 / recall guardrail over committed fixtures | — |
| `packages/core/eval/baselines/pdf-ceiling-probe.json` | (tracked) | `#91` | committed probe baseline: per-PDF `table_samples` (real genuine table rows) + `table_false_positives`/`table_genuine` invariant | read-only fixture source; not modified |

Every file in a `#### Files to edit` block appears here.

### Current callers / dependents

- **Symbol:** `isGenuineDataTable(rows)` — currently a LOCAL function in `packages/core/eval/pdf-ceiling-probe.ts:36` (not exported, not reused). It is an INDEPENDENT content check (mirrors, but does not import, `pdf-tables.ts` `MARKER_RE`), which is exactly what makes it a valid oracle against `reconstructTables`. Extracting it to `genuine-table-oracle.ts` and importing it back into the eval script keeps ONE oracle (DRY) while preserving independence from the code under test.
- **Symbol:** `reconstructTables(run: PdfTextItem[][]): ReconstructedTable[]` in `pdf-tables.ts` — the code under regression guard. Callers: `unpdf-loader.ts` (hi_res path). The guardrail test calls it directly over committed geometry fixtures. NOT modified by this slice.
- **Symbol:** `groupIntoRows` / the existing test helper `runFromRows(rows, widths)` in `pdf-tables.test.ts` — builds `PdfTextItem[][]` geometry from string rows; the guardrail reuses this idiom to turn committed `table_samples` rows into loader input.
- **Data:** `pdf-ceiling-probe.json` is git-**tracked** (verified: `git ls-files` lists it; `git check-ignore` returns nothing) — so it is a CI-safe fixture source (unlike the gitignored corpus PDFs, the lesson from #103).

### Domain glossary

- **false-positive table** — a run the loader emits as `content_type='table'` that is actually a bullet list or multi-column prose (not tabular data). The #91 defect.
- **`isGenuineDataTable(rows)`** — the independent content oracle: strip marker/whitespace columns, require ≥2 surviving columns, not-all-long-text (prose), and per-column variation. Returns true only for a real data grid.
- **FP=0 invariant** — the audit's post-fix result: `table_chunks == table_genuine`, i.e., every table the loader emits passes `isGenuineDataTable`. This slice makes that an automated CI assertion.
- **recall preserved** — genuine data tables (e.g., the lyft 10-K financial tables in the committed `table_samples`) are STILL emitted by `reconstructTables` — the guard must fail on recall loss, not only on FP.

### Architecture boundaries affected

- `rules/architecture.md § 3` (cohesion): the oracle is a small pure module with one responsibility; the eval script + the guardrail test compose it. No dependency direction change (oracle depends on nothing; both consumers depend on it).
- `rules/testing.md § 6` (no gitignored/flaky fixtures — the #103 lesson): the guardrail uses committed geometry fixtures (derived from the tracked probe JSON `table_samples` + the known FP shapes), never the gitignored corpus PDFs, so it runs deterministically in CI.

## Prior Art & Related Work

- **Internal audit (the source):** `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md § Post-fix (#91)` — the manual 153→53 / 53→53 proof + the note that the old `table_false_positives` proxy under-counted (34/100), which is why the SOUND `isGenuineDataTable` oracle is the honest gate this slice automates.
- **In-repo pattern (corpus-sample regression):** `packages/core/src/domain/loaders/pdf-tables.test.ts` `test_corpus_lyft_bullet_sample_yields_no_table` etc. + the `runFromRows(rows, widths)` helper — the committed-geometry idiom this guardrail generalizes into an oracle-verified FP=0 invariant.
- **In-repo oracle (to extract):** `packages/core/eval/pdf-ceiling-probe.ts:36` `isGenuineDataTable` — the sound classifier, moved to a first-class exported+tested module.
- **In-repo data (committed fixture source):** `packages/core/eval/baselines/pdf-ceiling-probe.json` `results[].hi_res.table_samples` — real genuine table rows from the corpus (tracked).
- **Discovery (honest):** external `/discover` SKIPPED — this is entirely in-repo regression hardening of shipped #91 code; the deep-research phase was an internal sweep of the probe + oracle + committed baseline (`cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`).
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — `isGenuineDataTable` is a first-class exported oracle (`genuine-table-oracle.ts`), unit-tested, with the eval script importing it (single DRY oracle).
- [ ] Sub-goal 2 — an automated regression test runs the LIVE `reconstructTables` over committed corpus-representative geometry fixtures and asserts FP=0 (every emitted table passes the oracle).
- [ ] Sub-goal 3 — the same test asserts genuine-table recall is preserved (real data tables from the committed `table_samples` are still emitted) — a recall regression also fails CI.

## ADRs

### D1 — The oracle stays INDEPENDENT of `pdf-tables.ts` (a separate content check, not a re-export of the loader's guards)

- **Decision:** `genuine-table-oracle.ts` implements `isGenuineDataTable` as its OWN content check (its own `MARKER_RE` + column/prose/variation logic), NOT by importing `reconstructTables`' internal predicates.
- **Rationale:** the guardrail's value is that the oracle is an INDEPENDENT judge of the loader's output. If the oracle imported the loader's own guards, a bug in those guards would be invisible to both (they'd agree by construction). The audit deliberately used an independent classifier (it caught FPs the proxy missed). Keeping independence preserves that power.
- **Alternatives considered:** (a) export the loader's internal `realColumnIndices`/guards and reuse them in the oracle — rejected: destroys independence. (b) leave the oracle duplicated in the eval script — rejected: not reusable, not tested, drifts from the loader over time (the very silent-regression risk this slice closes).
- **Consequences:** two independent implementations of "is this a data table" (the loader's emission guards + the oracle) that must AGREE on the corpus — their agreement (FP=0) is exactly the regression signal.

### D2 — Committed geometry fixtures, never the gitignored corpus PDFs (the #103 lesson)

- **Decision:** the guardrail builds `PdfTextItem[][]` inputs from (a) the real genuine table rows in the tracked `pdf-ceiling-probe.json` `table_samples` and (b) the known FP shapes (bullet lists, 2-col prose) already encoded in `pdf-tables.test.ts`, via the `runFromRows` idiom. It does NOT read the corpus PDFs.
- **Rationale:** the corpus PDFs (`r2r/…`) are gitignored — a test depending on them silently no-ops in CI (the exact anti-pattern #103's review caught). Committed geometry fixtures run deterministically everywhere.
- **Alternatives considered:** (a) run the full `pdf-ceiling-probe.ts` over the real PDFs in CI — rejected: gitignored inputs → silent skip + slow + flaky. (b) vendor the 7 heavy PDFs — rejected: large binaries, licensing, slow.
- **Consequences:** the guard covers the representative FP + genuine shapes (not all 153 historical rows), which is the right-sized, deterministic net; the manual full-corpus probe remains available for periodic deep audits.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Oracle drifts from the loader's guards over time (two impls) | Medium | D1: that is BY DESIGN — their agreement is the signal; oracle unit tests pin its behavior; if they disagree on the corpus the guard fails loudly (the intended catch) | eng |
| Representative fixtures miss a novel FP shape a future change introduces | Medium | the guard covers the known FP families (bullet/marker cols, multi-col prose) + genuine grids; a novel shape is a new test when found — the manual probe stays for deep sweeps; documented, not hidden | eng |
| Extracting the oracle changes probe output | Low | D1: identical logic moved verbatim + imported back; a probe-parity check (oracle result unchanged on a sample) guards it | eng |

## Unresolved Questions

- Q1 — Should the oracle eventually GATE emission inside `reconstructTables` (reject a non-genuine table at source) rather than only judge it in tests? (Assumption: NO for this slice — that would modify the shipped #91 fix (re-work/behavior change, out of scope). The oracle here is a test-time regression judge only; gating-at-source is a separate future decision. `/edge-case-plan` to confirm no behavior change is introduced.)

## Dependency Graph

```
Phase 0 (extract + test the independent oracle; eval imports it) ──▶ Phase 1 (automated FP=0 + recall guardrail over committed fixtures)
                                                                            ▼
                                                                    Final Phase (integration validation)
```

Phase 0 → 1 sequential. Phase 1 depends on 0 (the exported oracle).

---

## Phase 0: Extract the independent genuine-table oracle

**Objective:** `isGenuineDataTable` is a first-class, exported, unit-tested oracle; the eval script imports it (one DRY oracle, still independent of `pdf-tables.ts`).

### T0.1 — `genuine-table-oracle.ts` + unit tests; eval imports it

#### Objective
Move `isGenuineDataTable` (+ its `MARKER_RE`) verbatim from `pdf-ceiling-probe.ts` into `genuine-table-oracle.ts`, export it, unit-test it, and refactor the eval script to import it (removing the duplicate).

#### Why this step (action + reasoning)
1. **What:** extract + export + test the oracle; dedup the eval script.
2. **Why now:** D1 — the guardrail (Phase 1) needs a reusable, tested, INDEPENDENT oracle. Today it is trapped in a 0-assertion eval script. This makes it first-class without touching `pdf-tables.ts` (no re-work of the shipped fix).

#### Evidence
`pdf-ceiling-probe.ts:36` — the local `isGenuineDataTable`. The eval script's comment already says it is "an independent oracle, #91" and "kept in sync with pdf-tables.ts MARKER_RE" — this slice makes that sync a single source.

#### Files to edit
```
packages/core/src/domain/loaders/genuine-table-oracle.ts (NEW) — export isGenuineDataTable
packages/core/src/domain/loaders/genuine-table-oracle.test.ts (NEW) — RED tests
packages/core/eval/pdf-ceiling-probe.ts — import the shared oracle; delete the local dup
```

#### Deep file dependency analysis
- The oracle is pure (`(rows: string[][]) => boolean`), zero imports. The eval script replaces its local `isGenuineDataTable` + `MARKER_RE` with an import — behavior identical (verbatim move). No `pdf-tables.ts` change.

#### Deep Dives
- `export function isGenuineDataTable(rows: readonly string[][]): boolean` — verbatim from the eval script (strip marker/ws cols → ≥2 real cols → not-all-long-text → variation).

#### Tasks
1. Create `genuine-table-oracle.ts` with the verbatim logic.
2. Refactor the eval script to import it.

#### TDD
```
RED:  oracle_flags_genuine_financial_grid() — isGenuineDataTable([['Revenue','1,000','2,000'],['Costs','800','1,500']]) === true
RED:  oracle_rejects_bullet_list() — isGenuineDataTable([['•','the demand for our platform'],['•','our ability to attract drivers']]) === false
RED:  oracle_rejects_two_column_prose() — two long-text columns (median ≥ 40) → false
RED:  oracle_rejects_single_data_column() — < 2 real columns → false
RED:  oracle_rejects_constant_columns() — no per-column variation → false
GREEN: implement the oracle
REFACTOR: eval script imports it (dedup)
VERIFY: pnpm --filter @usetheo/rag test -- genuine-table-oracle
```

#### Concurrency tests

(none — single-threaded). Pure function over its input rows; no shared state.

#### Acceptance Criteria
- [ ] `genuine-table-oracle.test.ts` asserts the oracle flags a genuine financial grid and rejects bullet lists, 2-col prose, single-data-column, and constant-column runs
- [ ] `pdf-ceiling-probe.ts` imports the shared oracle (no local duplicate); its output is unchanged
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- genuine-table-oracle` green; `pnpm --filter @usetheo/rag typecheck` exits 0; `CHANGELOG.md [Unreleased]` has the guardrail entry

---

## Phase 1: Automated FP=0 + recall regression guardrail

**Objective:** the live `reconstructTables` over committed corpus-representative fixtures emits ONLY genuine tables (FP=0) and still emits genuine data tables (recall) — asserted in CI.

### T1.1 — `pdf-table-fp-regression.test.ts` (live loader × independent oracle)

#### Objective
Add a regression test that (a) runs `reconstructTables` over committed FP-shape geometry fixtures and asserts it emits ZERO tables that fail `isGenuineDataTable` (FP=0), and (b) runs it over committed genuine-table geometry (from the tracked `pdf-ceiling-probe.json` `table_samples`) and asserts the genuine tables ARE emitted (recall preserved).

#### Why this step
1. **What:** the automated guardrail — the audit's manual FP=0 / recall invariant as a CI test.
2. **Why now:** last; depends on the Phase 0 oracle. This is the guardrail #91's DoD called for.

#### Evidence
`pdf-ceiling-probe.json` `results[].hi_res.table_samples` — real genuine table rows (e.g. lyft financial grids) + `table_false_positives: 0`, `table_chunks == table_genuine`. `pdf-tables.test.ts` corpus tests — the FP shapes + `runFromRows` helper.

#### Files to edit
```
packages/core/src/domain/loaders/pdf-table-fp-regression.test.ts (NEW) — the guardrail
```

#### Deep file dependency analysis
- The test imports `reconstructTables` (live loader), `isGenuineDataTable` (Phase 0 oracle), and the `runFromRows` geometry-builder idiom. FP fixtures: bullet-list + 2-col-prose runs (the #91 defect shapes). Genuine fixtures: real table rows read from the committed `pdf-ceiling-probe.json` `table_samples`. Assertions:
  - FP=0: `reconstructTables(fpRun)` → for every emitted table, `isGenuineDataTable(table.rows)` is true — and for pure bullet/prose runs, it emits 0 tables (the shipped Guards A/B/C). A regression that re-emits a bullet-list table → the emitted table fails the oracle → test FAILS.
  - recall: `reconstructTables(genuineRun)` emits a table AND `isGenuineDataTable` is true for it — a regression that drops a genuine table → test FAILS.

#### Deep Dives
- Build a small committed set (bullet-list, marker-ordinal, 2-col-prose FP shapes + ≥2 genuine financial grids from the JSON). For each FP shape assert `reconstructTables` → 0 tables OR only oracle-genuine tables. For each genuine grid assert `reconstructTables` → ≥1 table, all oracle-genuine.

#### Pseudo-code / Signatures
```pseudocode
for fp in [bulletList, ordinalMarkerCols, twoColProse]:
    tables = reconstructTables(runFromRows(fp.rows, fp.widths))
    assert tables.every(t => isGenuineDataTable(t.rows))   -- FP=0 (bullet/prose emit none)
for genuine in tableSamplesFrom('pdf-ceiling-probe.json'):
    tables = reconstructTables(runFromRows(genuine.rows, genuine.widths))
    assert tables.length >= 1 && tables.every(t => isGenuineDataTable(t.rows))  -- recall + genuine
```

#### Tasks
1. Write the FP=0 assertions over committed FP shapes.
2. Write the recall assertions over committed genuine `table_samples`.

#### TDD
```
RED:  fp_zero_over_committed_fp_shapes() — every table reconstructTables emits over the FP fixtures passes isGenuineDataTable (bullet/prose → 0 tables)
RED:  recall_preserved_over_committed_genuine_samples() — genuine financial grids from pdf-ceiling-probe.json are still emitted AND oracle-genuine
GREEN: (the shipped #91 guards already satisfy both — the test PINS them; to prove it is a real guard, a scratch revert of a Guard makes it fail)
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag test -- pdf-table-fp-regression
```

#### Concurrency tests

(none — single-threaded). Deterministic pure-function fixtures; no shared state.

#### Acceptance Criteria
- [ ] the guardrail asserts FP=0 (every table `reconstructTables` emits over the committed FP-shape fixtures passes `isGenuineDataTable`; bullet/prose runs emit 0 tables)
- [ ] the guardrail asserts genuine-table recall (≥ 2 real financial grids from the committed `pdf-ceiling-probe.json` `table_samples` are still emitted and oracle-genuine)
- [ ] the test is proven to be a REAL guard — documented that reverting any Guard A/B/C makes it fail (verified once locally on a scratch branch, not committed)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- pdf-table-fp-regression` green; `pnpm --filter @usetheo/rag typecheck` exits 0; `CHANGELOG.md [Unreleased]` updated

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | sound oracle trapped in a 0-assertion eval script | T0.1 | extract to `genuine-table-oracle.ts`, exported + unit-tested |
| 2 | oracle duplicated / drifts | T0.1 | eval imports the single shared oracle (DRY) |
| 3 | no automated FP=0 gate on the loader | T1.1 | live `reconstructTables` × oracle over committed FP shapes |
| 4 | no automated recall gate | T1.1 | genuine `table_samples` from the committed JSON still emitted |
| 5 | guard must be CI-safe (no gitignored PDFs — #103 lesson) | T1.1 (D2) | committed geometry fixtures only |
| 6 | must not modify the shipped #91 fix (no re-work) | T1.1 | `pdf-tables.ts` untouched; the test guards it from outside |

**Coverage: 6/6 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `pdf-tables.ts` (the shipped #91 fix) is UNTOUCHED; only new oracle + tests are added
- [ ] Plan-specific: the FP=0 + recall guardrail runs in CI over committed fixtures and would fail on a Guard A/B/C regression
- [ ] Runtime-metric proof — the guardrail test IS the regression signal (FP count asserted 0)
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

(none — no external I/O touched). The oracle + guardrail are pure functions over committed in-memory fixtures; no DB, network, LLM, or filesystem-of-gitignored-inputs. The one file read (`pdf-ceiling-probe.json`) is a committed, tracked fixture bundled with the package.

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] the new guardrail (`pdf-table-fp-regression.test.ts`) + oracle tests are green in the full `pnpm -r test` run
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] `/review` = READY_TO_MERGE
