---
slug: v8-m2-scale-law
milestone_id: M2
created_at: 2026-07-14
goal: Measure the router-global-minus-vector global advantage vs corpus size, curve-fit, and find the crossover threshold T (or an honest "no crossover in range")
---

# Plan: Scale-law diagnostic — global-advantage vs corpus size (ROADMAP-v8 M2)

> **Version 1.0** — Turn the v7 reopen trigger ("a larger corpus") from a hunch into a measured threshold. Run
> the M1 hypothesis measurement at 3 corpus sizes (N/2N/4N sub-sampled deterministically from the M0 corpus),
> fit the advantage-vs-size curve with the existing `fitLogLinear`, and emit the crossover threshold T — or the
> honest "no crossover observed up to the max size tested". Builds directly on the M1 driver
> (`run-v8-m1-hypothesis.ts`, the injected `runOnce` seam, the `V8_MAX_DOCS`/`V8_MAX_CASES`/`V8_RUNS` env knobs) +
> the shipped curve-fit machinery (`fitLogLinear`, `project`).

## Goal

> "Enable ROADMAP-v8 to decide whether the global advantage grows with corpus size so that a >=3-size sweep
> (each mean+/-std over >=3 runs) emits a fitted curve + a crossover threshold T (or honest none), measured by
> the new test `v8_m2_emits_crossover_threshold_or_none` passing."

## Context

M1 shipped the hypothesis test at ONE bounded corpus size + the honest verdict (router-global vs always-vector,
mean+/-std over >=3 runs, GO/NO-GO). On the M1 20-doc run the global community-hit was 0.38 (router) vs 0.00
(vector) at 50% classifier accuracy — a suggestive but corpus-size-specific data point. M2 answers the question
M1 deliberately deferred (M1 plan D3): **does MORE docs raise the advantage, and if so, where does global
overtake vector?** M2 runs the M1 measurement at N/2N/4N (small bounded sizes so 3 sizes x 3 runs = 9 runs stay
feasible ~90min), aggregates each size's advantage (mean+/-std), fits the (size, advantage) points with the
existing `fitLogLinear`, and `project`s the crossover T. The honest crossover-or-not is the deliverable — a
"no crossover in range" strengthens M3's NO-GO fork; a found T becomes the corpus-size gate for M6's
per-collection posture relax (per ROADMAP-v8 M2 DoD).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/eval/run-v8-m1-hypothesis.ts` | 326 | `cb2ddf8` (2026-07-14) | M1 multi-run driver: `runV8M1` (injected `runOnce`), `collectClassifications`, `renderAudit`, `MIN_RUNS`, `toPerStratumMetrics` | signatures unchanged; M2 REUSES `runV8M1` per size (no change) |
| `packages/core/src/domain/eval/curve-fit.ts` | 61 | `f9c06ce` (2026-07-10) | `fitLogLinear(points)`, `project(fit,n)`, `percentile` — pure log-linear least-squares fit | unchanged (reused for the advantage-vs-size fit) |
| `packages/core/src/domain/eval/aggregate-runs.ts` | 62 | `2c3d890` (2026-07-14) | `aggregatePerStratum` — pure mean+/-std over per-run per-stratum metrics | unchanged (reused per size) |
| `packages/core/src/domain/eval/m1-verdict.ts` | 101 | `6f32fab` (2026-07-14) | `computeM1Verdict` — pure per-stratum GO/NO-GO; the `M1Verdict` fields `globalHitRouter`/`globalHitVector` are the per-size advantage inputs | unchanged (M2 reads its outputs) |
| `packages/core/src/domain/eval/index.ts` | 20 | `cb2ddf8` (2026-07-14) | Barrel | additive re-exports only |
| `packages/core/eval/scale-bench.ts` | 226 | v3 | `runScaleBench` — the size-sweep + `fitLogLinear` + `project` + r2-floor pattern M2 mirrors | unchanged (referenced as prior art, not edited) |
| `packages/core/src/domain/eval/scale-curve.ts` (NEW) | 0 | — | (NEW) pure: aggregate per-size advantages -> fit (`fitLogLinear`) -> crossover threshold T | — |
| `packages/core/src/domain/eval/scale-curve.test.ts` (NEW) | 0 | — | (NEW) RED tests | — |
| `packages/core/eval/run-v8-m2-scale-law.ts` (NEW) | 0 | — | (NEW) the sweep driver: run the M1 measurement at each size via an INJECTED `measureAt(size)` seam -> curve -> audit | — |
| `packages/core/tests/integration/eval/v8-m2-scale-law.integration.test.ts` (NEW) | 0 | — | (NEW) integration: sweep driver over injected fakes emits the curve + threshold | — |
| `packages/core/package.json` | ~exists | — | scripts | additive `eval:v8-m2` script only |
| `CHANGELOG.md` | ~exists | — | Rule 6 | append [Unreleased] |

### Current callers / dependents

- **Symbol:** `runV8M1` in `packages/core/eval/run-v8-m1-hypothesis.ts:82` — callers: `eval:v8-m1` main() + `v8-m1-hypothesis.integration.test.ts`. M2 REUSES it per size (the injected `runOnce` seam per size); no signature change.
- **Symbol:** `fitLogLinear` in `packages/core/src/domain/eval/curve-fit.ts:22` — callers: `scale-bench.ts:167-168`. M2 adds `scale-curve.ts` as a new caller (advantage-vs-size). No change to the fn.
- **Symbol:** `project` in `packages/core/src/domain/eval/curve-fit.ts:50` — callers: `scale-bench.ts:177-178`. M2 uses it to solve for the crossover; no change.
- **Symbol:** `aggregatePerStratum` in `packages/core/src/domain/eval/aggregate-runs.ts:41` — reused per size (via `runV8M1`); no change.
- **Symbol:** `computeM1Verdict` in `packages/core/src/domain/eval/m1-verdict.ts:76` — its `M1Verdict.globalHitRouter`/`globalHitVector` (lines 27-28) are the per-size advantage inputs; no change.
- New symbols (`computeScaleCurve`, the sweep driver) have no existing callers — wired by `eval:v8-m2` + tests.

### Domain glossary

- **advantage** — router-global community-hit minus vector community-hit on the `global_sensemaking` stratum: `globalHitRouter - globalHitVector` from the M1 verdict (per this plan's D3). The M2 objective's "router-global recall - vector recall on the global stratum" IS this community-hit delta — recall is unmeasurable for open-ended global (the M0 blueprint's D1 decision).
- **corpus size N/2N/4N** — a bounded base size N sub-sampled deterministically (seeded) from the committed M0 corpus, doubled twice, driven by `V8_MAX_DOCS` at each size (per this plan's D1).
- **crossover threshold T** — the corpus size at which the fitted advantage curve crosses zero (global overtakes vector), solved from the `fitLogLinear` fit; honestly reported as "none in range" when the fit does not cross zero within the tested sizes.
- **R2 (r2)** — the fit's coefficient of determination [0,1]; a low r2 means the log-linear model poorly explains the 3 points, so the projected T is directional, not definitive (mirrors `scale-bench.ts:169-173`).

### Architecture boundaries affected

Per `rules/architecture.md`: `scale-curve.ts` is PURE domain (no I/O — aggregate advantages + fit + solve T over already-collected numbers), mirroring `aggregate-runs.ts`/`m1-verdict.ts`. The driver `run-v8-m2-scale-law.ts` is an application script (like `run-v8-m1-hypothesis.ts`) composing the impure per-size measurements at the composition root + feeding pure results into the domain curve module. Inner-pure / outer-impure preserved.

## Dependencies

**No new runtime or dev dependencies.** M2 reuses the M1 driver + the shipped curve-fit module + the existing eval module. Rung 4 of the parsimony ladder (`rules/parsimony-ladder.md`): every capability M2 needs is already declared in-repo — nothing added.

| Dependency | Version | Type | Rule-9 justification |
|---|---|---|---|
| `@usetheo/rag` eval module + M1 driver | in-repo | existing | `runV8M1`, `aggregatePerStratum`, `computeM1Verdict`, `renderAudit` all ship — reused |
| `fitLogLinear` + `project` (curve-fit) | in-repo | existing | the log-linear fit + projection M2 reuses to fit advantage-vs-size (Rule 9 — do not reinvent) |
| M0 committed corpus (`eval/datasets/v8-scale/`) | in-repo | existing | the corpus M2 sub-samples N/2N/4N from |

No `package.json` dependency additions (only an additive `eval:v8-m2` script). `/deps-audit` has no new declared dep to scan; the section is present + complete.

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md` — the per-stratum measurement design M2's per-size advantage builds on. Cite specifically its `## ADRs` D1 (per-stratum measurement design: community-hit for global, recall for factoid) and D3 (mirror GraphRAG's cost/time bounding: token ceiling + metered cost — the sha-cache/bounding M2 uses to keep 9 runs feasible).
- **In-repo prior art:** `packages/core/eval/scale-bench.ts` (the ROADMAP-v3 M2 size-sweep pattern: seed at parametrized scales -> `fitLogLinear` -> `project` to target N -> r2-floor gate -> honest `INCONCLUSIVE`; M2's advantage-vs-size sweep mirrors this shape); `packages/core/src/domain/eval/curve-fit.ts` (the pure fit + projection); `packages/core/eval/run-v8-m1-hypothesis.ts` (the M1 measurement M2 runs per size).
- **Patterns skills:** (none identified — no `*-patterns` skill applies).

## Objective

- [ ] A pure `computeScaleCurve` that takes >=3 (size, advantage-mean, advantage-std) points, fits with `fitLogLinear`, reports R2, and solves the crossover threshold T (or none)
- [ ] The per-size advantage = `globalHitRouter - globalHitVector` from `computeM1Verdict` over each size's >=3-run aggregate (M1's metric, per D3)
- [ ] A repeatable `eval:v8-m2` driver: run the M1 measurement at N/2N/4N (>=3 runs each), collect the 3 advantage points, fit the curve, emit the threshold + a dated audit
- [ ] Wiring triad: the driver runs end-to-end (caller — seeded sub-sampling), a committed curve artifact + integration test exercise the fit + threshold (boundary), the sizes + fit + T surface in the audit (runtime evidence)

## ADRs

### D1 — Sizes N/2N/4N via `V8_MAX_DOCS` at small bounded values, seeded sub-sampling

**Decision:** M2 runs the M1 measurement at 3 corpus sizes N -> 2N -> 4N (e.g. N=4 -> 8 -> 16 docs) driven by
`V8_MAX_DOCS` at each size, each x >=3 runs (9 real runs total, bounded ~90min). The sub-corpus at each size is a
DETERMINISTIC seeded prefix/sub-sample of the committed M0 corpus (stable across runs so the size is the only
variable). A doubling geometric ladder gives `fitLogLinear` (log-linear in N) 3 well-spread x points.

**Rationale:** rigor (>=3 runs) x 3 sizes x LLM-extraction cost is expensive; small bounded sizes keep the sweep
feasible while still testing whether MORE docs shifts the advantage (the exact v7 reopen question). Seeded
sub-sampling makes the sweep reproducible (wiring-triad requirement) and isolates size from corpus-composition
noise. The M1 driver already exposes `V8_MAX_DOCS`/`V8_MAX_CASES`/`V8_RUNS`, so M2 varies `V8_MAX_DOCS` per size
with zero new knobs.

**Alternatives considered:** (a) large sizes (e.g. 40/80/160 docs) — REJECTED: 3 sizes x 3 ingests at that scale
is hours (the M0 6-doc run was ~191s), infeasible for M2's budget. (b) random (unseeded) sub-sampling — REJECTED:
non-reproducible + confounds size with which-docs; violates the seeded wiring-triad DoD. (c) more than 3 sizes for
a tighter fit — REJECTED (YAGNI + budget): 3 points is the DoD floor; the honest r2 flags an under-determined fit.

**Consequences:** M2's curve is honestly qualified as "over sizes N..4N"; a crossover T beyond 4N is reported as
"no crossover in tested range", not fabricated. The base N + the ladder are declared in the driver + the audit.

### D2 — Reuse `fitLogLinear` + `project` for the advantage-vs-size fit; solve T from the fit

**Decision:** M2 fits the 3 (size, advantage) points with the shipped `fitLogLinear` (log-linear least-squares,
`curve-fit.ts:22`), reports its `r2`, and solves the crossover T — the N where the fitted advantage crosses 0 —
analytically from the fit (`advantage = slope*ln(N) + intercept = 0 => N = exp(-intercept/slope)`), guarding the
degenerate `slope == 0` / already-positive / never-positive cases. `project` is reused to render the fitted
advantage at each target size for the audit.

**Rationale:** Rule 9 (don't reinvent) — `fitLogLinear`/`project` already model "a metric vs corpus size N" with
r2 reported; `scale-bench.ts:167-178` is the exact precedent (recall/latency vs N). The crossover is a closed-form
inverse of the same log-linear model, not a new numeric solver.

**Alternatives considered:** (a) hand-roll a linear regression + root-find — REJECTED: reinvents `fitLogLinear`
(Rule 9) and adds an untested numeric solver. (b) polynomial/spline fit for 3 points — REJECTED: over-fits 3
points (a 3-point spline is meaningless); the log-linear model matches `scale-bench` + the DoD's "curve + fit +
R2". (c) fit advantage vs raw N (linear) instead of ln(N) — REJECTED: `fitLogLinear` already models ln(N), and
corpus-size effects are conventionally log-scaled (consistent with `scale-bench`).

**Consequences:** the crossover T is only as trustworthy as the fit's r2; the audit reports r2 alongside T and,
below an r2 floor (mirroring `scale-bench.ts:171` R2_FLOOR = 0.5), labels T "directional, not definitive".

### D3 — The advantage metric = router-global community-hit − vector community-hit (M1's metric)

**Decision:** the per-size "advantage" is `globalHitRouter - globalHitVector` — the two fields
`computeM1Verdict` already returns (`m1-verdict.ts:27-28`) — computed on each size's >=3-run aggregate. The M2
objective's phrase "router-global recall − vector recall on the global stratum" is realized as this community-hit
delta: recall is unmeasurable for open-ended global, per the M0 blueprint's D1 decision, so community-hit is THE
global metric M1 established.

**Rationale:** M2 must extend M1's curve, not invent a new metric — the two must be comparable. Reusing the exact
`M1Verdict` fields guarantees the M1 20-doc data point (0.38 router vs 0.00 vector) is the same quantity M2's
curve interpolates. HONEST NOTE: on the M1 20-doc run the advantage was 0.38 (0.38 − 0.00) at 50% classifier
accuracy — M2 tests whether MORE docs raises it; a flat/declining curve is a valid, publishable result (feeds
M3's NO-GO fork), NOT a failure.

**Alternatives considered:** (a) an LLM-as-judge pairwise win-rate as the advantage (the blueprint's secondary,
WARN-only global metric) — REJECTED for the curve: non-deterministic + costly per point, undermines the
reproducibility DoD; community-hit is the deterministic primary. (b) redefine advantage as raw recall (require
gold chunks for global) — REJECTED: the M0 blueprint's D1 decision removed that artificiality; using it would
contradict M1.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| 4N is still too small to reach the crossover -> no observed T | Medium | a "no crossover in tested range" is a VALID honest deliverable (ROADMAP-v8 M2 DoD explicitly allows it); it strengthens M3's NO-GO fork | eval owner |
| 3 sizes x 3 real ingests with LLM extraction is slow/costly | High | bound the sizes (D1 small N); reuse the M1 driver's LLM timeout + the blueprint's D3 token ceiling / metered cost; report actual cost/time in the audit | eval owner |
| A 3-point log-linear fit is under-determined -> low r2, unreliable T | Medium | report r2 in the audit; below the r2 floor (mirror `scale-bench.ts:171`) label T "directional, not definitive"; never fabricate a confident T from a poor fit | eval owner |
| High LLM run-to-run variance widens each size's std, blurring the trend | Medium | each point is mean+/-std over >=3 runs (D1); if the size stds overlap so the trend is ambiguous, the audit says so honestly (mirrors M1's AT_RISK stance) | eval owner |
| Sub-sampled small corpora form too few communities -> low global-hit at BOTH router and vector at small N | Low | a valid observation feeding the curve (the advantage may only emerge at larger N — exactly the trend M2 measures); surfaced in the audit | eval owner |

## Unresolved Questions

- Q1 — the exact base size N + the run count per size. Resolved at plan time: declare N=4 -> 8 -> 16 docs
  (V8_MAX_DOCS) x V8_RUNS>=3 in the driver (9 runs, ~90min budget); the audit records the actual sizes used so a
  reproducer matches. Documented in `run-v8-m2-scale-law.ts`.
- Q2 — the r2 floor below which T is "directional". Resolved: reuse `scale-bench.ts`'s R2_FLOOR = 0.5 for
  consistency; documented in `scale-curve.ts`. Surfaced for `/edge-case-plan` in case the eval owner wants a
  stricter floor for a production posture gate.
- Q3 — whether a single global stratum's advantage is the right curve target vs a blended per-stratum score.
  Resolved: the M2 objective + M1 both target the `global_sensemaking` advantage specifically (factoid strata are
  guardrails, not the curve); the curve is over the global advantage only. Surfaced for `/edge-case-plan`.

## Dependency Graph

```
Phase 1 (pure scale-curve: aggregate advantages + fit + threshold) --> Phase 2 (sweep driver + audit) --> Phase 3 (integration validation)
```

Phase 1 (pure domain: `scale-curve.ts`) blocks Phase 2 (the driver consumes it).

---

## Phase 1: Pure scale-curve — aggregate advantages + fit + threshold

**Objective:** the pure domain piece — aggregate the per-size advantages into (size, advantage) points, fit with `fitLogLinear`, report R2, and solve the crossover threshold T.

### T1.1 — `computeScaleCurve` (pure fit + crossover threshold)

#### Objective
A pure function that, given >=3 (size, advantage-mean, advantage-std) points, fits the advantage-vs-size trend with `fitLogLinear`, reports R2, and returns the crossover threshold T (the size where the fitted advantage crosses 0) or an honest "none in range".

#### Why this step (action + reasoning)
1. **What this step does** — adds `computeScaleCurve(points, opts)` returning `{ fit, r2, threshold: number | null, thresholdNote, body }`, reusing `fitLogLinear` + `project` and solving `slope*ln(N)+intercept=0` for the crossover.
2. **Why now** — the fitted curve + threshold is the ROADMAP-v8 M2 DoD; it must be pure + deterministic so the sweep driver (impure) feeds it collected advantages and the fit/solve logic stays unit-testable without OpenAI (Rule 9: reuse `fitLogLinear`, don't reinvent the regression).

#### Evidence
`packages/core/src/domain/eval/curve-fit.ts:22` (`fitLogLinear`) + `:50` (`project`); `packages/core/eval/scale-bench.ts:167-178` (the fit + r2-floor + project pattern M2 mirrors); `packages/core/src/domain/eval/m1-verdict.ts:27-28` (the `globalHitRouter`/`globalHitVector` fields that produce each point's advantage).

#### Files to edit
```
packages/core/src/domain/eval/scale-curve.ts (NEW) — the pure curve + threshold
packages/core/src/domain/eval/scale-curve.test.ts (NEW) — RED tests
packages/core/src/domain/eval/index.ts — additive re-export
```

#### Deep file dependency analysis
- Pure leaf; imports only `fitLogLinear`, `project`, `Fit`, `Point` from `curve-fit.js`. Consumed by Phase 2's driver.

#### Deep Dives
- **Signature:** `computeScaleCurve(points: readonly ScalePointAdvantage[], opts?: { r2Floor?: number }): ScaleCurve` where a point is `{ size: number; advantageMean: number; advantageStd: number }` and the result carries `{ fit: Fit | null; r2: number; threshold: number | null; thresholdNote: string; body: string }`.
- **Fit:** feed `points.map(p => ({ n: p.size, value: p.advantageMean }))` to `fitLogLinear`; r2 comes from the `Fit`.
- **Crossover solve:** with `advantage = slope*ln(N) + intercept`, crossover at `N = exp(-intercept/slope)`. Guard: `fit === null` (< 2 points / degenerate) -> threshold null, note "insufficient/degenerate points"; `slope <= 0` and advantage never rises -> "no crossover (advantage flat/declining)"; advantage already positive across the whole tested range -> threshold = "already positive at min tested size"; a solved N below the min or above the max tested size -> report T but note "outside tested range — directional".
- **R2 floor:** default 0.5 (mirror `scale-bench.ts:171`); below it, `thresholdNote` marks T "directional, not definitive".
- **Invariant:** pure fn of the input points (no I/O); never NaN (empty/degenerate -> null threshold + note).
- **Edge cases:** exactly 3 points; all-equal sizes (degenerate x-spread -> `fitLogLinear` returns null); advantage already > 0 at min size; advantage never crosses 0 (all negative slope).

#### Pseudo-code / Signatures
```pseudocode
function computeScaleCurve(points, {r2Floor=0.5}): ScaleCurve
  fit = fitLogLinear(points.map(p => ({n:p.size, value:p.advantageMean})))
  if fit == null: return {fit:null, r2:0, threshold:null, thresholdNote:'insufficient/degenerate points', body:render(...)}
  r2 = fit.r2
  if fit.slope == 0: threshold=null; note = (fit.intercept>0 ? 'already positive' : 'no crossover (flat)')
  else:
     N = exp(-fit.intercept / fit.slope)
     inRange = N >= minSize && N <= maxSize
     note = (fit.slope<=0 ? 'no crossover (declining)' : inRange ? 'crossover in range' : 'crossover outside tested range — directional')
     threshold = (fit.slope>0 ? N : null)
  if r2 < r2Floor: note += ' (low R2 — directional, not definitive)'
  return {fit, r2, threshold, thresholdNote:note, body:render(points, fit, r2, threshold, note)}
# Example: points (4,-0.1)(8,0.0)(16,0.2) -> positive slope -> solved crossover N ~ 7-8, r2 reported
```

#### Tasks
1. Write the curve + threshold solve (pure) + a render of the (size, advantage) table + fit + r2 + T.
2. Re-export from the barrel.

#### TDD
```
RED:  test_fits_three_points_and_reports_r2() — 3 (size, advantage) points -> non-null fit + r2 in [0,1]
RED:  test_solves_crossover_when_advantage_rises_through_zero() — rising advantage crossing 0 -> threshold in tested range
RED:  test_no_crossover_when_advantage_flat_or_declining() — non-positive slope -> threshold null + 'no crossover' note
RED:  test_crossover_outside_range_is_flagged_directional() — solved N > max tested -> T reported, note 'outside tested range'
RED:  test_low_r2_marks_threshold_directional() — poor fit (r2 < floor) -> note includes 'directional, not definitive'
GREEN:  Implement scale-curve.ts minimal (reuse fitLogLinear/project)
REFACTOR: extract the render helper if >20 lines; else None
VERIFY: pnpm --filter @usetheo/rag test -- scale-curve
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] fit + r2 correct over 3 points (reuses `fitLogLinear`, test green)
- [ ] crossover solved when advantage rises through 0; null + honest note when flat/declining or degenerate
- [ ] out-of-range T + low-r2 both flagged "directional" in the note
- [ ] Pass: lint / size (<=500 LoC) / coverage 100% on `scale-curve.ts` (critical path)

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- scale-curve` green
- [ ] Zero type errors / lint warnings

---

## Phase 2: Sweep driver + curve audit

**Objective:** run the M1 measurement at N/2N/4N (>=3 runs each), collect the 3 advantage points, fit the curve (T1.1), emit the threshold + a dated audit.

### T2.1 — `run-v8-m2-scale-law.ts` driver + `eval:v8-m2` script

#### Objective
An application driver that, over sizes N/2N/4N, runs the M1 measurement at each size (>=3 runs), reads each size's advantage (`globalHitRouter - globalHitVector` from `computeM1Verdict`), fits the (size, advantage) curve (T1.1), emits the crossover T, and writes a dated audit + a committed curve artifact. Repeatable from `eval:v8-m2`.

#### Why this step (action + reasoning)
1. **What this step does** — composes the impure per-size measurements (reusing `runV8M1` per size with `V8_MAX_DOCS` set to N/2N/4N and seeded sub-sampling), extracts each size's advantage from the M1 verdict, feeds the collected points into the pure `computeScaleCurve` (T1.1), and emits the curve audit + a committed JSON artifact.
2. **Why now** — this is the M2 deliverable (the fitted curve + T over >=3 sizes); it wires the pure Phase-1 curve to the real M1 measurement (wiring-triad caller). Without it, `computeScaleCurve` is an unwired leaf.

#### Evidence
`packages/core/eval/run-v8-m1-hypothesis.ts:82` (`runV8M1` reused per size), `:135` (`renderAudit` pattern to mirror), `:188-317` (the impure `main()` composition root + audit-write pattern); `packages/core/eval/scale-bench.ts:204-218` (the committed-artifact `main()` pattern — `writeFileSync` of the fitted curve).

#### Files to edit
```
packages/core/eval/run-v8-m2-scale-law.ts (NEW) — the sweep driver
packages/core/tests/integration/eval/v8-m2-scale-law.integration.test.ts (NEW) — sweep driver over injected fakes
packages/core/package.json — add script "eval:v8-m2"
CHANGELOG.md — [Unreleased] entry
```

#### Deep file dependency analysis
- Reuses `runV8M1` per size (no change), `computeScaleCurve` (T1.1), `computeM1Verdict` (for each size's advantage), `fitLogLinear`/`project` (via `computeScaleCurve`). Application-layer (impure) — allowed to compose real infra.
- The integration test injects a fake `measureAt(size)` so the sweep + fit + threshold are deterministic (no OpenAI).

#### Deep Dives
- **Signature:** `runV8M2(deps: { measureAt: (size: number) => Promise<{ advantageMean: number; advantageStd: number }>; sizes: readonly number[] }): Promise<{ points: ScalePointAdvantage[]; curve: ScaleCurve }>` — `measureAt` INJECTED (M1's EC-1 pattern) so the aggregation + fit are unit-testable without real runs.
- **Advantage per size:** in the real `main()`, `measureAt(size)` sets `V8_MAX_DOCS=size`, calls `runV8M1` (>=3 runs), and returns `advantageMean = verdict.globalHitRouter - verdict.globalHitVector`; `advantageStd` from the global-stratum aggregated stds (router + vector combined honestly, e.g. sqrt(stdRouter^2 + stdVector^2)).
- **Invariant:** each size uses the SAME seeded sub-sample of the committed corpus (size the only variable); the curve is computed by `computeScaleCurve` (not hand-fit); the artifact + audit record the actual sizes.
- **Edge cases:** a size whose M1 run flags `insufficient_runs` -> that point is excluded from the fit (honest; mirrors M1's errored-run exclusion) and the audit flags it; < 3 usable size points -> `computeScaleCurve` returns a null fit + "insufficient sizes" note (no fabricated T).

#### Pseudo-code / Signatures
```pseudocode
async function runV8M2(deps): { points, curve }
  points = []
  for size in deps.sizes:
     try {advantageMean, advantageStd} = await deps.measureAt(size); points.push({size, advantageMean, advantageStd})
     catch: log+skip (honest; size excluded)
  curve = computeScaleCurve(points)
  return { points, curve }
# real main(): measureAt(size) sets V8_MAX_DOCS=size, runs runV8M1 (>=3 runs), advantage = verdict.globalHitRouter - verdict.globalHitVector
```

#### Tasks
1. Write the driver (injected `measureAt` seam); the real `main()` wires the per-size M1 measurement — sets `V8_MAX_DOCS` to N/2N/4N (default 4/8/16, overridable via `V8_M2_SIZES`), runs `runV8M1` at each with seeded sub-sampling, extracts the advantage from `computeM1Verdict`. **The per-size runs reuse the M1 driver's LLM timeout + the M0 blueprint's D3 token-ceiling/metered-cost bounding so 9 real runs stay feasible.**
2. Fit the curve via `computeScaleCurve`; write a dated audit under `.claude/knowledge-base/audits/` + a committed curve artifact (JSON) under the eval baselines dir.
3. Add the `eval:v8-m2` script; update CHANGELOG.

#### TDD
```
RED:  v8_m2_emits_crossover_threshold_or_none() — [integration] with an injected fake measureAt returning 3 rising advantage points, asserts the result has 3 points + a non-null fit + r2 + a crossover threshold (or an honest none)
RED:  v8_m2_excludes_failed_size_from_curve() — a measureAt that throws for one size is skipped; curve fit over the rest; <3 -> null fit + 'insufficient sizes' note (not fabricated)
GREEN:  Implement run-v8-m2-scale-law.ts minimal (measureAt injected)
REFACTOR: extract audit/artifact-render helper if >500 LoC risk; else None
VERIFY: pnpm --filter @usetheo/rag test:integration -- v8-m2-scale-law
```

#### Concurrency tests

(none — single-threaded) — sizes are swept as sequential awaits; the driver introduces no new shared-state concurrency primitive (each size reuses the M1 driver, already exercised).

#### Acceptance Criteria
- [ ] `v8_m2_emits_crossover_threshold_or_none` (integration) green with injected fakes (deterministic, no OpenAI)
- [ ] failed size excluded; <3 usable sizes -> null fit + 'insufficient sizes' note (not fabricated)
- [ ] `eval:v8-m2` runs end-to-end (the once-run real >=3-size sweep recorded in an audit + a committed curve artifact)
- [ ] The sizes + fit + R2 + threshold T surface in the audit + artifact (runtime evidence)
- [ ] Pass: lint / size (<=500 LoC) / coverage >=90% on changed files

#### DoD
- [ ] `pnpm --filter @usetheo/rag test:integration -- v8-m2-scale-law` green
- [ ] Zero type errors / lint warnings
- [ ] CHANGELOG updated

---

## Coverage Matrix

| # | Gap / Requirement (M2 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Global-advantage measured at >=3 sizes (N/2N/4N), each mean+/-std over >=3 runs | T2.1 | `runV8M1` per size (seeded `V8_MAX_DOCS`), advantage from `computeM1Verdict` |
| 2 | A curve (advantage vs size) with fit + R2 | T1.1 + T2.1 | `computeScaleCurve` reuses `fitLogLinear`; r2 reported |
| 3 | Crossover threshold T (or honest "no crossover in range") | T1.1 + T2.1 | `computeScaleCurve` solves `slope*ln(N)+intercept=0`; null + note when none |
| 4 | Dated audit with data points + curve + reproduction command | T2.1 | audit under `.claude/knowledge-base/audits/` with the points/fit/T + `eval:v8-m2` command |
| 5 | Wiring triad (seeded sub-sampling, committed curve artifact, reproducible) | T2.1 | seeded `V8_MAX_DOCS` sub-sample (caller) + committed curve JSON + integration test (boundary) + sizes/fit/T in the audit (runtime) |

**Coverage: 5/5 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm --filter @usetheo/rag test` + `test:integration` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] File-size budget respected (<=500 LoC per file)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Rule 6)
- [ ] Backward compatibility preserved (no change to `runV8M1` / `fitLogLinear` / `project` / `computeM1Verdict` / `aggregatePerStratum` signatures)
- [ ] Plan-specific: a real >=3-size `eval:v8-m2` sweep produced a fitted advantage-vs-size curve with R2 + the crossover threshold T (or an honest "no crossover in tested range"), recorded in a dated audit + a committed curve artifact
- [ ] Runtime-metric proof — the sizes, fit, R2, and threshold T are observed in the audit + artifact from a real run
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged

## Failure scenarios (when I/O external)

The T2.1 driver's real `main()` touches external I/O (Postgres ingest, OpenAI extraction, retrieval) via the
reused M1 driver at each size. Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| OpenAI (extraction) | a size's run hangs/times out | the M1 driver's LLM per-request timeout caps it; the M1 verdict for that size flags `insufficient_runs` | the size's advantage is excluded from the curve; fit over the rest; <3 -> null fit + note (integration test with a throwing `measureAt`) |
| Postgres (ingest) | a size's ingest fails | injected `measureAt` throws for that size in the integration test | size excluded honestly; no fabricated advantage point |
| Curve fit over <3 sizes | fewer than 3 usable sizes | integration test with 2 successful + 1 throwing size | `computeScaleCurve` returns a null fit + 'insufficient sizes' note — does NOT emit a confident crossover T |
| OpenAI (cost) | many ingests exceed the cost/time budget | the M0 blueprint's D3 token ceiling + metered cost bound each run; the audit reports actual cost/time | the sweep stays within the bounded budget; cost surfaced in the audit, not silently unbounded |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate the sweep + fit + threshold end-to-end.

### Execution
```
pnpm --filter @usetheo/rag test               # unit (scale-curve)
pnpm --filter @usetheo/rag test:integration   # v8-m2-scale-law (injected fakes)
pnpm --filter @usetheo/rag typecheck
pnpm --filter @usetheo/rag lint
```

### Acceptance Criteria
- [ ] All suites green (unit + integration)
- [ ] Coverage >=90% on changed files (100% on the pure `scale-curve.ts`)
- [ ] Zero type errors / lint warnings
- [ ] Runtime-metric proof — a real `eval:v8-m2` sweep recorded the sizes, fit, R2, and threshold T in a dated audit + a committed curve artifact
- [ ] Failure scenarios green — failed-size exclusion + insufficient-sizes null-fit flagging exercised

### If Validation Fails
1. Separate plan-caused from pre-existing.
2. Fix plan-caused.
3. Re-run the chain.
4. Log pre-existing in the PR description.
