# Review: v8-m0-corpus-scale-eval

**Date:** 2026-07-13
**Reviewer:** independent adversarial fresh-eyes agent
**Commits:** b267ba0, b963572, 650d3bc, 0a99cb8, 1b306c6, bbcd1d0
**Plan:** `.claude/knowledge-base/plans/v8-m0-corpus-scale-eval-plan.md` v1.1
**Verdict:** READY_TO_MERGE

## Findings (all INFO/LOW — 0 BLOCKER, 0 HIGH)

| Dimension | Finding |
|---|---|
| Metric correctness (`community-hit.ts`) | INFO — correct + pure; global-only, empty→0, hit=community_id present; handles missing metadata. |
| Stratum routing (`run-v8-scale-eval.ts`) | INFO — correct AND type-enforced (FactoidStratumReport vs GlobalStratumReport make the invariant unrepresentable); EC-1 DIP seam makes routing unit-testable I/O-free. |
| Builder (`build-2wiki-slice.ts`) | INFO — one stable id per unique title, excludes dangling gold (0 verified on the committed artifact), deterministic per seed, reads refs read-only. |
| Timeout decorator (`with-llm-timeout.ts`) | INFO — AbortController + AbortSignal.any correct, timer cleared in finally; "throw on timeout" verified safe against community-reports-stage.ts:83-96 per-community try/catch. |
| Wiring / dead code | INFO — no orphan exports; builders' output JSON is the wired runtime input. |
| Plan ↔ impl | INFO — T1.1/T1.2/T2.1/T3.1 + EC-1/2/3 all satisfied; real-run divergences honestly documented as eval-only hardening; ZERO production src/ behavior change. |
| Test quality | INFO — meaningful, non-vacuous; 876 unit + 203 integration green. |
| LOW | `retrieveGlobalCases` runs global+vector sequentially (factoid uses Promise.all) — acceptable for skeleton. |

## Hard gates

- Secrets: none (API key only from env). ✅
- Co-Authored-By: none in any commit. ✅
- CHANGELOG: updated under [Unreleased] Added + Changed. ✅
- On develop (not main). ✅

## Quality gates

- `pnpm --filter @usetheo/rag test`: 876 passed / 122 files, 0 type errors.
- `test:integration`: 203 passed (v8 file: 1 passed).
- typecheck: clean. lint: clean.
- `/code-quality`: PASS (100, 0 caps).

## Real-infra evidence

`eval:v8-scale` bounded run completed (~191s) after hardening; per-stratum report captured
(`knowledge-base/dogfood/evidence/2026-07-13-v8-m0-scale-eval/report.md`): global_hit_rate=1 vs vector=0,
19 communities. DoD #3/#4 evidenced.

## Handoff

READY_TO_MERGE — proceed to `/release` (M0 → its own rc, single-flip invariant).
