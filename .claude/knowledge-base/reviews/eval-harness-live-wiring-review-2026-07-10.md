# Review: eval-harness-live-wiring

**Date:** 2026-07-10
**Reviewers (spawned agents):** 5 — architecture, tests, wiring, cross-validation, domain (RAG eval / IR metrics)
**Findings:** 2 HIGH (both RESOLVED in-loop), 0 BLOCKER, 0 outstanding HIGH, 4 INFO
**Verdict:** READY_TO_MERGE

## Summary

Four of five agents returned clean (architecture, tests, wiring, cross-validation → READY_TO_MERGE,
12/12 Coverage Matrix delivered, all 10 new symbols with a complete wiring triad, zero dead exports,
domain purity preserved). The domain reviewer found **2 real HIGH correctness bugs** in the new metric
formulas — **both fixed via TDD during the review loop** (commit `fix(eval): dedup precisionAtK +
ndcgAtK`).

## HIGH findings (RESOLVED)

### F-dom-1: `precisionAtK` did not deduplicate retrieved ids — RESOLVED
- **Severity:** HIGH → resolved
- **Found by:** domain (IR metrics)
- **File:** `packages/core/src/domain/eval/metrics.ts` (precisionAtK)
- **Plan ref:** T1.1 / blueprint § Coverage Corner 4 (set-notation `|retrieved ∩ gold| / |retrieved|`)
- **Issue:** used positional denominator (`top.length`) and counted duplicate hits — inconsistent with
  `recallAtK` (same file, Set semantics) and the cited llama-index `retrieval/metrics.py` Precision.
- **Fix:** switched to unique-set semantics (`new Set(top)`), added `test_precision_at_k_dedupes_retrieved`
  (RED→GREEN).

### F-dom-2: `ndcgAtK` did not deduplicate — could return > 1.0 — RESOLVED
- **Severity:** HIGH → resolved
- **Found by:** domain (IR metrics)
- **File:** `packages/core/src/domain/eval/metrics.ts` (ndcgAtK)
- **Plan ref:** T1.1 (EC-3 boundary)
- **Issue:** DCG loop iterated the raw top-k, so a duplicate gold id at two positions added gain twice,
  letting NDCG exceed 1.0 (a hard invariant violation for a normalized metric).
- **Fix:** dedup the top-k preserving rank before the DCG loop; added
  `test_ndcg_at_k_dedupes_retrieved_never_exceeds_one` asserting `=== 1` and `≤ 1` (RED→GREEN).

## INFO findings

- Cross-validation: **1 intentional divergence** — the plan listed `eval/baselines/eval-baseline.json`
  as committed; the implementation deliberately does NOT commit fabricated metric numbers (Unbreakable
  Rule 3) and documents this in `baselines/README.md`. Reviewer verdict: compliant, honestly disclosed,
  not a silent gap.
- Domain: aggregation excludes errored cases (never imputed 0) — verified correct (Rule 8).
- Domain: regression-diff direction (higher-is-better, drop-beyond-threshold) — verified, no sign error.
- Architecture/wiring: domain purity (no pg/OpenAI import in `src/domain/eval/`), composition-root
  wiring in `eval/run-live.ts`, guarded `main()` — verified clean.

## Cross-validation summary

- Plan tasks: 3 — fully implemented: 3, partial: 0, missing: 0, diverged: 1 (intentional/documented).
- Coverage Matrix: 12/12 delivered. Global DoD: satisfied. Risks R1–R4 + both Failure scenarios covered.

## Quality gates summary

- `pnpm --filter looprag test`: PASS — 665 passed, 0 type errors (post-fix).
- Integration (`test:integration`, real pgvector): eval-live 2/2 PASS; SKIPs cleanly without `LOOPKNOWLEDGE_PG_URI`.
- Lint: clean on changed files. Typecheck: clean.
- `/code-quality` audit: PASS (0 findings).
- Wiring triad: 10/10 new symbols pillar (a) caller ✓, (b) test ✓, (c) observable ✓; 0 dead exports.
- Zero new dependencies. No domain→infra import.

## Spawned agents (audit trail)

Reviews conducted by 5 parallel Explore agents (architecture, tests, wiring, cross-validation, domain).
The 2 HIGH findings from the domain agent were the highest-value output; the fix is committed and
re-tested green.

## Handoff decision

**READY_TO_MERGE.** No outstanding BLOCKER or HIGH. The 2 HIGH metric-correctness bugs were fixed via
TDD in the review loop (`metrics.ts` dedup + 2 new regression tests). Proceed to `/release`.
