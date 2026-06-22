# Review: r4-api-error-handling

**Date:** 2026-06-21
**Reviewers (spawned agents):** 6 (architecture, wiring, tests, cross-validation, domain-api-design, domain-testing) — consolidated via 3 parallel runs
**Diff base:** `1550173..HEAD` (this slice)
**Findings:** 1 HIGH (FIXED), 4 MEDIUM (3 fixed / 1 documented), LOW (fixed/documented)
**Verdict:** READY_TO_MERGE (READY_TO_USE on develop)

## Summary

A global Hono `app.onError` safety net maps unhandled Postgres error classes to correct HTTP statuses (23505→409, 23503→422, 40001/40P01→503+Retry-After) via a pure `mapPgError` + a new constraint-agnostic `pgErrorCode` (reusing the existing `unwrapPgError` cause-walk). Verified empirically as a **complement, not a replacement**: `documents.ts` diff is 0 lines — its per-handler 23505→200 / 23503→404 early returns are untouched and never reach onError. The review found **1 HIGH** (a false-green AC gate) + a few MEDIUM/LOW — the actionable ones are **fixed in commit after `e09011f`**. Final: api contract 551 + integration 64 green; typecheck + lint + code-quality PASS.

## HIGH findings (FIXED)

### F-xval-1 — AC verification command matched zero tests (false-green gate) (FIXED)
- Found by: cross-validation. The plan's acceptance command `pnpm ... test:integration -t "error handling"` matched ZERO tests because the describe was `'Global app.onError PG mapping (T1.1)'`. The code worked but the gate proving it never ran. **Fix:** renamed the describe to `'error handling — global app.onError PG mapping'`; the command now runs all 8 onError tests.

## MEDIUM findings

- **F-dom-1 (FIXED)** — error envelope used `message`; the dominant handler convention (and the sibling 503 EmbedderError/RetrieverError path) uses `detail`. Renamed `message`→`detail` for consistency.
- **F-arch-5 (FIXED)** — the first onError dropped Hono's built-in `HTTPException.getResponse()` branch, latently forcing any future thrown HTTPException to 500 (no HTTPException is thrown today, so latent). Added the pass-through + `test_http_exception_passes_through`.
- **F-xval-2 (documented)** — the 2 regression tests the plan prescribed in the NEW file (documents 23505→200 / 23503→404) live in the pre-existing `documents-pg.integration.test.ts` (#2/#3) + `documents.contract.test.ts` instead. The complement IS genuinely proven (those tests are green); the new file delegates rather than duplicates. Accepted.
- **F-xval-3 (documented)** — `app.ts` grew ~24 lines vs the AC "< 15"; the extra lines are the Rule-8 logging + the HTTPException branch + comments (correctness + observability, justified). Soft budget exceeded with rationale.

## LOW findings
- **F-arch-6 (FIXED)** — added a `console.warn` on the mapped branch (a safety-net hit signals a missing local catch — observability).
- **F-dom-2 (documented)** — the plan's ADR D1 prose said non-PG errors are "re-thrown to Hono's default"; the implementation instead returns `c.text('Internal Server Error', 500)` + logs (re-throwing from onError does not yield a 500 Response via `app.request`; the explicit text 500 mirrors Hono's prior default and is non-leaking). Honest refinement discovered at implementation (Unbreakable Rule 3); recorded here + in the implementation summary.
- Atomic commits (RED-before-GREEN not separately observable) — adequate coverage; the pure `mapPgError` + onError integration tests are the oracle.

## Cross-validation summary
- Plan tasks: 2 (T0.1, T1.1). Fully implemented: 2. Partial: 0. Missing: 0. Diverged (documented): 1 (non-PG fallback `c.text` vs plan's `throw`; F-dom-2).
- ADRs D1 (complement) + D2 (static 4-code map) respected. CHANGELOG updated. Error envelope `{error, detail}` consistent. No plan drift (plan frozen before implement).

## Quality gates
- `pnpm -r typecheck`: PASS · lint (api): PASS (0 errors)
- api contract: 551 (+3 todo) · api integration: 64 — all green
- `/code-quality`: PASS (cap 100, 0 hard caps)
- `run_validation.py`: exit 0 (overall PARTIAL — 0 FAIL; dogfood WARN non-blocking)
- Goal metric: each unhandled PG code → mapped status (8 onError tests); documents 23505→200 / 23503→404 recoveries green (complement proven)

## Spawned agents (audit trail)
`.claude/agents/review-r4-api-error-handling-2026-06-21/{architecture,wiring,tests,cross-validation,domain-api-design,domain-testing}.md`

## Handoff decision
**READY_TO_MERGE / READY_TO_USE.** 0 BLOCKER; the HIGH (false-green gate) + the actionable MEDIUM/LOW are fixed; the rest are documented caveats. The global error handler is live in `createApp`, so it is usable now on `develop`.
