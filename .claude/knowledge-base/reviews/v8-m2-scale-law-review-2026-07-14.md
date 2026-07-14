# Review: v8-m2-scale-law

**Date:** 2026-07-14
**Reviewers (spawned agents):** 6 — architecture, tests, wiring, cross-validation, domain-data-pipeline, domain-testing
**Findings:** 0 BLOCKER, 0 HIGH, 5 MEDIUM (all fixed), several LOW/INFO
**Verdict:** READY_TO_MERGE

## Verdict rationale

Every agent returned **no BLOCKER and no HIGH**. The load-bearing honesty check — does the audit's claimed
scale-law match the committed evidence? — passed CLEAN: both the cross-validation and the domain-data-pipeline
reviewer independently re-ran the log-linear least-squares fit over the 3 committed raw points (in Python) and
matched the JSON artifact **to full float precision** (slope `0.120224586740747`, intercept
`0.05246913580246909`, R² `0.8321917808219181`); the audit table, fit, and crossover (null / "already ahead")
match the artifact byte-for-byte. No fabrication. The traceability caveat (M2 code reached main via rc.77's
merge) is documented honestly and git-verified (`git merge-base --is-ancestor` confirms both M2 commits are
ancestors of tag `v0.0.0-rc.77`).

The 5 MEDIUM findings were **fixed proactively** (FAANG-level, no ship-with-caveats) rather than deferred —
see § MEDIUM findings + resolutions. No BLOCKER/HIGH means READY_TO_MERGE regardless; the fixes raise it from
"ready with documented caveats" to "ready, caveats closed".

## MEDIUM findings + resolutions (all fixed)

| ID | Agent | Finding | Resolution |
|---|---|---|---|
| F-dom-1 | domain-data-pipeline | Audit headline "grows monotonically with corpus size" reads as an inferential law at n=3 (body already retracts it) | Softened headline in audit + CHANGELOG + summary to "increases across all 3 measured sizes (within-range, not extrapolated)"; matches the honest-limits body |
| F-dom-testing-1 | domain-testing | `advantageStd = sqrt(stdRouter²+stdVector²)` lived only in the real-sweep-only `main()`, untested, with `?? 0` fail-silent on a renamed key | Extracted pure exported `combineAdvantageStd(aggregated)` with named key constants + 3 unit tests (sqrt-of-squares / single-run 0 / missing-stratum → 0 not NaN); a rename now breaks a test |
| F-dom-testing-2 | domain-testing | `renderAudit` (incl. the `INSUFFICIENT SIZES` banner promised in the plan's Failure-scenarios table) imported by no test | Added 2 unit tests: banner omitted for ≥2 sizes; honest "NOT a rigorous claim" banner fires for <2 usable |
| F-tests-1 | tests | Only the `declining` (slope<0) degenerate case tested; the plan's distinct `flat` (slope==0) branch un-asserted | Added `test_exactly_flat_trend_slope_zero_reports_no_crossover` (identical advantages → exact slope 0) |
| F-tests-3 | tests | Crossover assertion tautological (recomputes `exp(-i/s)` from the same returned fit) | Added `test_crossover_literal_value_for_collinear_points` — 3 points collinear in ln(size), hand-computed T=8.0, R²=1 — catches a `fitLogLinear`/solve regression |

## LOW / INFO (non-blocking, logged)

- F-arch-6 (architecture, MEDIUM→documented): plan D2/T1.1 says `project` renders the fitted advantage per
  size, but the closed-form crossover made `project` unnecessary — a legitimate SIMPLIFICATION. Recorded in the
  implementation summary rather than editing the frozen plan (post-implementation plan edits are a cycle
  anti-pattern). Cross-validation independently rated "plan drift: none".
- F-arch-2 (architecture, LOW): crossover-note direction wording for a below-range zero-root — a Rule-3
  reporting nuance, numeric T + null-gating are sound. Not fixed (does not fire for the current rising fit).
- F-dom-2/F-dom-3 (domain, LOW): `advantageStd` uses an independent (paired-conservative) approximation that
  OVER-states uncertainty — display-only, feeds neither fit nor crossover; and a latent positive-but-declining
  "already ahead" edge, moot for the current +0.12 slope. Guard candidates for M3/M4 extrapolation.
- F-tests-2/F-tests-4 (tests, LOW): low-r² test uses an override floor; a happy-fit test asserts only r²∈[0,1].
  Superseded by the new literal-T test which pins the fit deterministically.
- F-wire-5/F-wire-6, F-dom-5, F-dom-testing-4 (INFO): renderAudit-of-M1-convention parity, R2_FLOOR public
  surface (code-quality PASS, no orphan), exemplary honest-limits section, real-run-audit-as-CI-substitute is
  the correct pattern for a measurement milestone.

## Cross-validation summary

- Plan tasks: 2 (T1.1, T2.1). Fully implemented: 2. Partial: 0. Missing: 0. Diverged: 0 (one documented
  simplification — F-arch-6). ADRs D1/D2/D3 respected. Coverage Matrix 5/5.

## Quality gates summary

- Contract suite: **892 passed** (125 files), 0 type errors.
- M2 integration (injected fakes): **8 passed** (3 sweep + 2 renderAudit + 3 combineAdvantageStd).
- Lint: clean (0 warnings).
- code-quality: **PASS (100)** (`audits/v8-m2-scale-law-code-quality-2026-07-14.md`; re-run post-fix).
- Wiring triad: 2/2 symbols — `computeScaleCurve` (caller: driver + barrel; test: 9 cases), `runV8M2`
  (caller: `eval:v8-m2` + real main; test: 8 cases; runtime observable: committed audit + JSON artifact).
- Real evidence: dated audit + committed curve JSON, third-party reproducible (`eval:v8-m2`).

## Spawned agents (audit trail)

- `.claude/agents/review-v8-m2-scale-law-2026-07-14/architecture.md`
- `.claude/agents/review-v8-m2-scale-law-2026-07-14/tests.md`
- `.claude/agents/review-v8-m2-scale-law-2026-07-14/wiring.md`
- `.claude/agents/review-v8-m2-scale-law-2026-07-14/cross-validation.md`
- `.claude/agents/review-v8-m2-scale-law-2026-07-14/domain-data-pipeline.md`
- `.claude/agents/review-v8-m2-scale-law-2026-07-14/domain-testing.md`

## Handoff decision

**READY_TO_MERGE** → proceed to `/release` (rc.78, own PR develop→main; flips ROADMAP-v8 M2 `[x]`).
