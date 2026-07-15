# Review: v8-M5 hierarchical-at-scale

**Date:** 2026-07-15
**Reviewers (spawned agents):** 2 (verdict-correctness+honesty · architecture+wiring)
**Measurement:** real 3-run × 2-level run, N=4 (V8_MAX_DOCS=4), real OpenAI + pgvector.

## Result (real measurement)

| level policy | community-hit (mean±std) |
|---|---|
| global_l0 (production) | 0.3148 ± 0.0262 |
| global_all (all levels) | 0.0370 ± 0.0262 |

delta = −0.2778 · margin 0.10 · **verdict = STAY_LEVEL_0** (production `c.level = 0` unchanged).

## Re-review 2026-07-15 (post-fix) — HIGHS_CLOSED

All 3 DEBTs were FIXED (TDD, commit on develop) and adversarially re-reviewed → **HIGHS_CLOSED**:
- DEBT-1: caveat now branches on delta sign; a negative delta is stated as a RETRIEVAL ARTIFACT (not a coverage claim).
- DEBT-2: `INSUFFICIENT_RUNS` sentinel verdict + re-rendered table — no leak path (no external consumer reads `verdict.verdict`).
- DEBT-3: exact-margin test EXPOSED A REAL float bug (0.5-0.4=0.0999998 failed `>=`); fixed with tight `MARGIN_EPSILON=1e-9`. Tests added.
902 core tests green, 0 type errors, no regression, 11/11 M5 tests pass.

## Original verdicts

| Agent | Verdict |
|---|---|
| architecture + wiring + production-safety | **PRODUCTION_SAFE** |
| verdict-correctness + measurement honesty | **VERDICT_SUSPECT** |

## What is SOUND (accepted)

- **Production-safe (PRODUCTION_SAFE agent, git-verified).** The `allLevels` knob is opt-in, defaults to a
  byte-identical `AND c.level = 0` query (verified against parent `2d54035~1`), lives behind the retriever
  factory seam (no clusterer/schema swap), and is set in exactly ONE place — the M5 eval driver
  (`run-v8-m5-hierarchical.ts:149`). The sole production caller (`packages/api/.../retriever-selection.ts:140`)
  omits it. DIP/SRP clean (injected `measureLevel`, pure verdict). Wiring triad complete.
- **The DECISION (STAY_LEVEL_0) is correct + safe.** Verdict math is right (`delta >= margin` gate;
  −0.2778 < 0.10 → STAY). Production is not changed — honoring the DoD ("change production only if the
  evidence says so"). all-levels showed NO measured advantage, so keeping level-0 is the right call.

## Findings — carried as DEBT (owner decision 2026-07-15: focus on integration, revisit later)

### DEBT-1 (HIGH) — the audit narrative/caveat states the WRONG direction of the metric bias
The audit caveat asserts "all-levels has strictly ≥ the reports level-0 has, so a positive delta reflects
coverage" — framing the only risk as all-levels *over*-scoring. The data shows the OPPOSITE: all-levels
(0.0370) is ~8.5× WORSE than level-0 (0.3148). On a coverage-**superset** metric, all-levels cannot
legitimately score below level-0 unless the retrieval path is **dropping results**.

**Root cause (confirmed via DB, `graph_communities` retrievability by level):**
| level | total | retrievable (summary+embedding) |
|---|---|---|
| 0 | 659 | 632 (96%) |
| 1 | 767 | 511 (67%) |
| 2 | 332 | 119 (36%) |
Finer-level (L1/L2) communities out-rank level-0 by cosine but are far less retrievable (L2 only 36% vs L0
96%) and/or fail the `representativeDocument === null` skip (`global-retriever.ts:99-100`) → they occupy
top-K slots and get skipped → all-levels returns empty for ~96% of global questions. **This is a retrieval
artifact, NOT a report-quality signal.** The STAY verdict is still correct (all-levels shows no advantage AND
is lossy as implemented), but the audit must not be cited as "all-levels is worse by coverage."

**Debt action (later):** either (a) fix the all-levels retrieval to resolve/rank finer communities fairly
before any future flip, or (b) rewrite the audit caveat to state the artifact honestly. Do NOT productionize
all-levels on this measurement.

### DEBT-2 (HIGH, latent) — `runV8M5` emits a definitive verdict even under `insufficient_runs`
`run-v8-m5-hierarchical.ts:78` always returns a fully-formed `verdict`; `insufficient_runs` only prepends a
warning banner. NOT triggered by the N=4 run (l0=3/all=3, flag unset), so THIS verdict is not fabricated —
but a future under-powered run would leak a definitive per-level policy. **Debt action:** set `verdict` to an
`INSUFFICIENT` sentinel (or omit) when the flag fires.

### DEBT-3 (MEDIUM) — missing tests
- No exact-margin-boundary test (`delta === margin` → CHANGE; the `>=` line is the most error-prone, untested).
- The `insufficient_runs` integration test asserts the flag but not the verdict field (would catch DEBT-2).

### LOW — cosmetic type-duplication in the eval driver (`run-v8-m5-hierarchical.ts:130-133`); non-production.

## Handoff decision

**M5 verdict (STAY_LEVEL_0) is ACCEPTED as the production decision** — it is correct and production-safe.
The measurement-narrative defects (DEBT-1..3) are carried as documented technical debt per owner decision
(2026-07-15: pivot to system integration; revisit the all-levels retrieval fairness + audit narrative later).
The `at-scale` N=16 confirmation run + the narrative rewrite + the sentinel/tests are the debt backlog for a
future M5 hardening pass.
