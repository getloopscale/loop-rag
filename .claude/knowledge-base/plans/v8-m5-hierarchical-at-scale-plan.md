---
slug: v8-m5-hierarchical-at-scale
milestone_id: M5
created_at: 2026-07-14
goal: Measure global_l0 vs global_all community-hit at scale over ≥3 runs and emit the per-level verdict.
---

# Plan: v8 M5 — Community-report quality at scale (hierarchical revisited)

> **Version 1.0** — Re-run the v7-M4 per-level comparison (level-0-only vs all-levels community reports) on the
> v8 scale corpus. v7-M4 found level-0 wins on the SMALL corpus (`global_l0` 0.60 > `global_all` 0.55, recall_at_k).
> M5 measures whether scale flips it — on the gold-free community-hit proxy the v8 corpus supports — and changes
> the production `c.level = 0` policy ONLY if the evidence says so (v7-M4 discipline). THIN: a retriever level
> knob + a measurement driver; NO clusterer swap.

## Goal

> "Enable ROADMAP-v8 to decide the hierarchical level policy at scale, so that the level-0-vs-all-levels
> community-report advantage is measured on the v8 corpus over ≥3 runs with a per-level verdict, measured by
> `run-v8-m5-hierarchical.ts` emitting a dated per-level audit (global_l0 vs global_all community-hit, mean±std)
> and `computeM5Verdict` returning CHANGE_TO_ALL_LEVELS only when all-levels beats level-0 by a declared margin."

## Context

ROADMAP-v8 M3 (ADR 0006) decided CONDITIONAL GO → M5 executes the GO-path hierarchical revisit. The Explore
baseline found: the production global retriever hardcodes `c.level = 0` (`global-retriever.ts:69`); the report
stage already generates+embeds reports for ALL Louvain levels (`community-store.ts:199-222`, no level filter);
v7-M4 measured `global_l0` (0.60) vs `global_all` (0.55) via a test-only `createAllLevelsGlobalRetriever` and
concluded level-0 wins (small-corpus NO-GO,
`.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md`). No runtime level knob
exists. M5 adds a minimal knob + measures at scale + emits the verdict honestly.

**Honest metric caveat (load-bearing):** v7-M4 used recall_at_k (answer-shaped, gold-based) on a corpus WITH
gold. The v8 global stratum is GOLD-FREE (community-hit proxy). community-hit counts whether ANY community_id
chunk was retrieved — all-levels can hit MORE reports by construction, so a higher all-levels community-hit does
NOT prove answer-quality superiority. M5 measures what the v8 corpus supports and states this limitation; a STAY
(production unchanged) is the expected honest outcome absent a real answer-quality signal (deferred to M8).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/retrievers/global-retriever.ts` | ~140 | (v5/v7) | The community-report retriever; hardcodes `c.level = 0` (line 69) | Default (no option) stays `c.level = 0` — production byte-identical |
| `packages/core/src/domain/retrievers/global-retriever.test.ts` | (exists) | (v5/v7) | Global retriever unit tests | Existing tests stay green |
| `packages/core/eval/run-v8-m5-hierarchical.ts` (NEW) | 0 | — | (the per-level measurement driver) | — |
| `packages/core/src/domain/eval/m5-verdict.ts` (NEW) | 0 | — | (pure per-level verdict) | — |
| `packages/core/src/domain/eval/m5-verdict.test.ts` (NEW) | 0 | — | (verdict unit tests) | — |
| `packages/core/tests/integration/eval/v8-m5-hierarchical.integration.test.ts` (NEW) | 0 | — | (driver wiring test, injected fakes) | — |
| `packages/core/src/domain/eval/index.ts` | (exists) | — | eval barrel | additive re-export only |
| `packages/core/package.json` | (exists) | — | scripts | additive `eval:v8-m5` script |

Every file in a task `#### Files to edit` appears here.

### Current callers / dependents

- **Symbol:** `createGlobalRetriever` in `global-retriever.ts` — called by the worker composition + the v8 eval
  drivers (`run-v8-m1/m2` via `run-v8-scale-eval`). Adding an OPTIONAL `allLevels?` option is backward-compatible
  (default false = level-0, production unchanged).
- **Symbol:** `computeM1Verdict` / `aggregatePerStratum` (`src/domain/eval/`) — reused for the per-run aggregation.
- **External (public API consumed by other repos):** no.

### Domain glossary

- **level-0 (l0)** — the coarsest Louvain community level; the production `c.level = 0` default.
- **all-levels** — every Louvain level's community reports retrievable (the v7-M4 `global_all` variant).
- **community-hit** — the gold-free proxy: fraction of global cases retrieving a `community_id`-tagged chunk.

### Architecture boundaries affected

Per `rules/architecture.md`: the `allLevels?` option is a retriever-factory parameter (domain layer, no DIP
crossing). The driver is an application-layer eval tool reusing the M1/M2 harness. No clusterer/schema change.

## Prior Art & Related Work

- **v7-M4 baseline (the finding M5 revisits):** `.claude/knowledge-base/dogfood/evidence/v7-m4-hierarchical-communities-2026-07-12.md`
  (global_l0 0.60 > global_all 0.55, level-0 vindicated) + its test `packages/core/tests/integration/eval/v7-m4-hierarchical-communities.integration.test.ts`
  (the `createAllLevelsGlobalRetriever` no-level-filter pattern M5 lifts into a retriever option).
- **M1/M2 harness (reused):** `packages/core/eval/run-v8-m1-hypothesis.ts` (`runV8M1`, multi-run + aggregate),
  `run-v8-scale-eval.ts` (`runV8ScaleEval`, `ingestV8Corpus`), `src/domain/eval/{community-hit,aggregate-runs,m1-verdict}.ts`.
- **Roadmap:** `ROADMAP-v8.md § M5` (DoD + v7-M4 discipline: change production only on evidence), ADR `0006`.

## Objective

- [ ] `createGlobalRetriever` gains an optional `allLevels?` (default false = `c.level = 0`, production unchanged) — asserted by a retriever unit test.
- [ ] `computeM5Verdict` (pure) emits CHANGE_TO_ALL_LEVELS iff all-levels community-hit beats level-0 by a declared margin, else STAY_LEVEL_0 — asserted by unit tests.
- [ ] A driver measures global_l0 vs global_all community-hit on the v8 corpus over ≥3 runs, mean±std, per-level audit.
- [ ] Production `c.level = 0` UNCHANGED unless the verdict is CHANGE_TO_ALL_LEVELS (v7-M4 discipline).
- [ ] Wiring triad: the level knob measured behind the retriever seam; the per-level curve is a committed audit; reproducible.

## ADRs

### D1 — A retriever-factory `allLevels?` option, not a `RetrieveParams` schema field

- **Decision:** Add `allLevels?: boolean` to `GlobalRetrieverOptions` (default false → `c.level = 0`). When true,
  the SQL drops the level filter (retrieves all Louvain levels). Do NOT add a `communityLevel` field to the
  `.strict()` `RetrieveParamsSchema`.
- **Rationale:** The level policy is a COMPOSITION-time decision (which retriever the worker/eval wires), not a
  per-request caller input. A factory option is the minimal, backward-compatible knob (default preserves
  production `c.level = 0`), mirrors v7-M4's factory approach, and avoids touching the public contract schema +
  every downstream consumer (KISS + YAGNI — no caller asked for per-request level).
- **Alternatives considered:** **Add `RetrieveParams.communityLevel`.** REJECTED — the schema is `.strict()`;
  adding a field ripples through the contract, the API surface, and every retriever, for a knob no external
  caller requested. **A second `createAllLevelsGlobalRetriever` factory (v7-M4's test approach).** REJECTED for
  production — duplicates the retriever (DRY); an option on the one factory is cleaner.
- **Consequences:** Enables per-level measurement + a future evidence-gated production flip (flip the composition
  option, not a code rewrite). Constrains the knob to composition-time (acceptable — level is not per-request).

### D2 — community-hit proxy measurement with an explicit answer-quality caveat

- **Decision:** Measure per-level with the gold-free `communityReportHitRate` (the v8 metric), and state in the
  audit that community-hit is a COVERAGE proxy (all-levels can hit more by construction), NOT answer quality —
  the STAY verdict is the honest default absent an answer-quality signal (deferred to M8).
- **Rationale:** The v8 global stratum has no gold; recall_at_k (v7-M4's metric) is unmeasurable. community-hit
  is the honest available signal; the caveat prevents overclaiming a coverage delta as a quality win (Rule 3).
- **Alternatives considered:** **Fabricate gold for the global questions.** REJECTED — rigging the corpus
  (`ROADMAP-v8 § out of scope`). **Skip M5 measurement.** REJECTED — the DoD requires the per-level table.
- **Consequences:** M5 produces an honest per-level coverage table + a STAY-by-default verdict; the true
  answer-quality per-level question is explicitly M8's.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| community-hit favors all-levels by construction (more reports to hit) → a spurious "all-levels wins" | High | The verdict requires a MARGIN and the audit states the coverage-not-quality caveat; production stays level-0 unless a real margin AND (future) M8 answer-quality confirm | author |
| Adding `allLevels?` could change production if wired wrong | Medium | Default false = `c.level = 0`; a retriever unit test asserts the default SQL still filters level 0 | author |
| Real 3-run measurement is slow (real OpenAI ingest + retrieval) | Medium | Bounded via V8_MAX_DOCS + reuse of the M1 driver; the driver's aggregation is unit-tested with injected fakes | author |

## Unresolved Questions

- Q1 — Does all-levels beat level-0 on ANSWER QUALITY at scale (not just coverage)? UNMEASURABLE here (gold-free
  global stratum); explicitly deferred to M8's answer-quality validation. M5 records the coverage delta only.
- Q2 — What margin declares CHANGE_TO_ALL_LEVELS? Set to the M1 hitMargin (0.10 absolute) for consistency; the
  audit reports the raw delta so a human can override.

## Dependency Graph

```
Phase 1 (allLevels knob) ──▶ Phase 3 (driver + real run)
Phase 2 (m5-verdict) ───────▶ Phase 3
Phase 1 ∥ Phase 2 ; both feed Phase 3 ; then Final: Integration Validation
```

---

## Phase 1: The `allLevels` retriever knob (DoD 1)

**Objective:** Add the optional `allLevels` option to the global retriever, default preserving `c.level = 0`.

### T1.1 — `allLevels?` option on `createGlobalRetriever`

#### Objective
Add `allLevels?: boolean` to `GlobalRetrieverOptions`; when true, the SQL drops the `c.level = 0` filter. Default
(absent/false) keeps `c.level = 0` — production byte-identical.

#### Why this step (action + reasoning)

1. **What this step does** — parameterizes the hardcoded `c.level = 0` (global-retriever.ts:69) behind an
   optional factory flag.
2. **Why it is necessary now** — the per-level measurement (Phase 3) needs to retrieve level-0-only AND
   all-levels; no runtime knob exists (Explore (a)). D1 chose a factory option over a schema field.

#### Evidence
- Hardcoded filter: `global-retriever.ts:69` (`AND ... c.level = 0`).
- v7-M4 all-levels SQL (no level filter): `v7-m4-hierarchical-communities.integration.test.ts:61-101`.

#### Files to edit
```
packages/core/src/domain/retrievers/global-retriever.ts — add allLevels? option; conditional level filter
packages/core/src/domain/retrievers/global-retriever.test.ts — RED: default still filters level 0; allLevels drops it
```

#### Deep file dependency analysis
- `createGlobalRetriever({ pool, embedder })` → `createGlobalRetriever({ pool, embedder, allLevels? })`. Callers
  (worker composition, v8 drivers) pass no `allLevels` → default false → unchanged. The eval driver (Phase 3)
  passes `allLevels: true` for the `global_all` variant.

#### Deep Dives
- **Invariant:** absent/false `allLevels` → the SQL still contains `c.level = 0` (production unchanged).
- **SQL:** conditionally include `AND c.level = 0` only when NOT allLevels (string concat or a param guard).

#### Pseudo-code / Signatures
```pseudocode
createGlobalRetriever(opts: { pool, embedder, allLevels?: boolean })
  levelFilter = opts.allLevels === true ? '' : 'AND c.level = 0'
  sql = `SELECT ... FROM graph_communities c WHERE ... AND c.embedding IS NOT NULL AND c.summary IS NOT NULL ${levelFilter} ORDER BY ...`
```

#### Concurrency tests

(none — single-threaded)

#### Tasks
1. RED: retriever unit tests (default filters level 0; allLevels drops the filter — assert on the built SQL or behavior).
2. GREEN: add the option + conditional filter.
3. Verify existing global-retriever tests green.

#### TDD
```
RED:  test_global_retriever_defaults_to_level_zero — no allLevels → the query filters c.level = 0 (production default)
RED:  test_global_retriever_all_levels_drops_level_filter — allLevels:true → no c.level = 0 filter (all Louvain levels retrievable)
GREEN: add allLevels? + conditional filter
REFACTOR: None expected
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.contract.config.ts global-retriever
```

#### Acceptance Criteria
- [ ] `test_global_retriever_defaults_to_level_zero` green — default keeps `c.level = 0`.
- [ ] `test_global_retriever_all_levels_drops_level_filter` green.
- [ ] `cd packages/core && pnpm test` exits 0 (existing retriever tests green).
- [ ] `pnpm lint` exits 0 on changed files.

#### DoD
- [ ] `pnpm test` green; 0 type errors; 0 lint warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Phase 2: The per-level verdict (DoD 2)

**Objective:** A pure `computeM5Verdict` emitting CHANGE_TO_ALL_LEVELS vs STAY_LEVEL_0.

### T2.1 — `computeM5Verdict`

#### Objective
Given per-level community-hit aggregates (l0 mean±std, all mean±std), emit CHANGE_TO_ALL_LEVELS iff
`allMean − l0Mean ≥ margin` (default 0.10), else STAY_LEVEL_0; render a per-level table.

#### Why this step (action + reasoning)

1. **What this step does** — a pure verdict over the two per-level hit-rates.
2. **Why it is necessary now** — DoD 2 requires a mechanical verdict (not hand-tallied); mirrors `computeM1Verdict`.

#### Evidence
- Verdict precedent: `packages/core/src/domain/eval/m1-verdict.ts` (`computeM1Verdict`).

#### Files to edit
```
packages/core/src/domain/eval/m5-verdict.ts (NEW) — computeM5Verdict + renderM5Table
packages/core/src/domain/eval/m5-verdict.test.ts (NEW) — RED cases
packages/core/src/domain/eval/index.ts — barrel re-export
```

#### Deep file dependency analysis
- Pure function consumed by the Phase 3 driver + re-exported from the barrel. No I/O.

#### Deep Dives
- **Edge case:** equal means → delta 0 < margin → STAY. all < l0 → STAY (never CHANGE on a regression).
- **Honesty:** the render MUST carry the coverage-not-quality caveat line (D2).

#### Pseudo-code / Signatures
```pseudocode
computeM5Verdict(l0: {mean,std}, all: {mean,std}, opts?: {margin=0.10}): { verdict, delta, table }
  delta = all.mean - l0.mean
  verdict = delta >= margin ? 'CHANGE_TO_ALL_LEVELS' : 'STAY_LEVEL_0'
```

#### Concurrency tests

(none — single-threaded)

#### Tasks
1. RED: verdict cases (change / stay-below-margin / stay-on-regression).
2. GREEN: implement.
3. Barrel export.

#### TDD
```
RED:  test_m5_change_when_all_beats_l0_by_margin — all 0.6 vs l0 0.4, margin 0.10 → CHANGE_TO_ALL_LEVELS, delta 0.2
RED:  test_m5_stay_when_below_margin — all 0.45 vs l0 0.40 → STAY_LEVEL_0 (delta 0.05 < 0.10)
RED:  test_m5_stay_on_regression — all 0.3 vs l0 0.6 → STAY_LEVEL_0 (negative delta)
GREEN: implement computeM5Verdict + renderM5Table (with the coverage-caveat line)
REFACTOR: None expected
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.contract.config.ts m5-verdict
```

#### Acceptance Criteria
- [ ] `test_m5_change_when_all_beats_l0_by_margin` green.
- [ ] `test_m5_stay_when_below_margin` green.
- [ ] `test_m5_stay_on_regression` green.
- [ ] `pnpm lint` exits 0 on changed files.

#### DoD
- [ ] `pnpm test` green; 0 type errors; 0 lint warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Phase 3: The per-level measurement driver (DoD 3-5)

**Objective:** Measure global_l0 vs global_all community-hit on the v8 corpus over ≥3 runs; emit the audit + verdict.

### T3.1 — `run-v8-m5-hierarchical.ts` driver + injected-fake test

#### Objective
A driver (injected `measureLevel` seam) that runs the v8 measurement with the level-0 retriever AND the
all-levels retriever over ≥3 runs, aggregates per-level (mean±std), computes `computeM5Verdict`, and writes a
dated per-level audit + committed artifact. Production `c.level` policy unchanged (STAY unless CHANGE).

#### Why this step (action + reasoning)

1. **What this step does** — reuses the M1 multi-run + aggregate infrastructure, parameterized by the `allLevels`
   retriever knob, to produce the per-level table + verdict.
2. **Why it is necessary now** — DoD 3-5: the per-level measurement + audit + evidence-gated production decision.

#### Evidence
- M1 driver reuse: `run-v8-m1-hypothesis.ts` (`runV8M1`, aggregate). Corpus: `datasets/v8-scale/`.

#### Files to edit
```
packages/core/eval/run-v8-m5-hierarchical.ts (NEW) — runV8M5 (injected measureLevel) + main()
packages/core/tests/integration/eval/v8-m5-hierarchical.integration.test.ts (NEW) — RED: aggregation + verdict via injected fakes
packages/core/package.json — eval:v8-m5 script
```

#### Deep file dependency analysis
- New driver in `packages/core/eval/`; reuses `ingestV8Corpus` + `aggregatePerStratum` + `computeM5Verdict`. The
  injected `measureLevel(allLevels)` seam mirrors the M2 driver's `measureAt` — pure aggregation testable with
  zero OpenAI/Postgres.

#### Deep Dives
- **Real main():** ingest the v8 corpus once; per run, measure community-hit with the level-0 retriever and the
  all-levels retriever (same corpus, only the `allLevels` flag differs — size/corpus constant); aggregate; verdict.
- **Edge case:** a run that throws is excluded (honest); < 3 usable runs → `insufficient_runs` flag.

#### Concurrency tests

(none — single-threaded)

#### Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI/Postgres (via measureLevel) | a run throws (ingest/extraction failure) | injected `measureLevel` rejects for one run | that run excluded; < 3 usable → `insufficient_runs`, no fabricated verdict |

#### Tasks
1. RED: driver aggregation + verdict via injected `measureLevel`.
2. GREEN: `runV8M5` + `renderM5Audit` + `main()`.
3. `eval:v8-m5` script.

#### TDD
```
RED:  test_v8_m5_aggregates_per_level_and_verdicts — injected measureLevel returns l0/all per run; assert mean±std + verdict
RED:  test_v8_m5_excludes_errored_run — one run throws → excluded; < 3 usable → insufficient_runs flag
GREEN: implement runV8M5 + renderM5Audit
REFACTOR: None expected
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m5
```

#### Acceptance Criteria
- [ ] `test_v8_m5_aggregates_per_level_and_verdicts` green.
- [ ] `test_v8_m5_excludes_errored_run` green.
- [ ] `cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m5` exits 0.
- [ ] `pnpm lint` exits 0 on changed files.

#### DoD
- [ ] `pnpm test` green; 0 type errors; 0 lint warnings.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v8 M5 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Per-level (global_l0 vs global_all) measured, mean±std over ≥3 runs | T1.1, T3.1 | allLevels knob + multi-run driver |
| 2 | Verdict: multi-level beats level-0 or not; production changed only on evidence | T2.1, T3.1 | `computeM5Verdict` (margin-gated); production `c.level` unchanged unless CHANGE |
| 3 | On NO-GO (level-0 wins): recorded honestly; production unchanged | T2.1, T3.1 | STAY_LEVEL_0 verdict + no production diff |
| 4 | Dated audit with per-level table + corpus-size context | T3.1 | `renderM5Audit` + committed artifact |
| 5 | Wiring triad: level policy behind retriever seam; no clusterer swap; reproducible | T1.1, T3.1 | factory option (no schema/clusterer change); committed audit; `eval:v8-m5` |

**Coverage: 5/5 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `cd packages/core && pnpm test` + the v8-m5 integration test green.
- [ ] Zero type errors — `pnpm typecheck`.
- [ ] Zero lint warnings — `pnpm lint`.
- [ ] File-size budget respected (new files ≤ 500; global-retriever ≤ 500).
- [ ] CHANGELOG.md updated under `[Unreleased]`.
- [ ] Backward compatibility — `allLevels` default false keeps production `c.level = 0` byte-identical.
- [ ] Plan-specific: a real ≥3-run measurement produces a committed per-level audit with the honest verdict
  (STAY_LEVEL_0 expected) + the coverage-not-quality caveat; production `c.level` UNCHANGED unless CHANGE.
- [ ] Runtime-metric proof — the driver observes per-level community-hit (mean±std) in a real run.
- [ ] Plan archived after merge.

## Failure scenarios (when I/O external)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI (extraction/reports, via ingest) | a measurement run throws | injected `measureLevel` rejects | run excluded; < 3 usable → `insufficient_runs`, honest no-verdict |
| Postgres (community reports) | no community reports at a level | all-levels retriever returns fewer/zero hits | community-hit reflects it honestly (not a crash) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the knob + verdict + driver in the real suite + a real ≥3-run per-level measurement.

### Execution
```
cd packages/core && pnpm test                                                              # retriever + verdict + contract
cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m5       # driver (injected fakes)
cd packages/core && pnpm typecheck && pnpm lint                                            # 0 errors, 0 warnings
cd packages/core && V8_RUNS=3 V8_MAX_CASES=8 LOOPKNOWLEDGE_PG_URI=... node --env-file=../../.env --import tsx eval/run-v8-m5-hierarchical.ts  # real per-level run
```

### Acceptance Criteria
- [ ] All suites green (retriever default+allLevels, verdict, driver).
- [ ] Zero type errors, zero lint warnings.
- [ ] Runtime-metric proof — the real run emits a committed per-level audit (global_l0 vs global_all mean±std) + the verdict.
- [ ] Failure scenarios green — the errored-run exclusion exercised.

### If Validation Fails
1. Identify plan-caused vs pre-existing failures.
2. Fix plan-caused failures before declaring complete.
3. Re-run the chain.
