# Edge Case Review — dogfood-run-skill (implementation plan v1.0)

Date: 2026-06-05
Plan analyzed: `.claude/knowledge-base/plans/dogfood-run-skill-plan.md` (v1.0)
Tasks analyzed: 14 (T0.1-T0.4, T1.1-T1.2, T2.1-T2.2, T3.1-T3.3, T4.1-T4.3, T5.1-T5.2)
Edge cases found: 8 (MUST FIX: 5, SHOULD TEST: 0, DOCUMENT: 2, IGNORE: 1)

## MUST FIX

### EC-1: `run_validation.py` aggregator does NOT count `WARN` status — subverts D6 WARN-only invariant silently

- **Affected task:** T4.1
- **Family:** State / Boundary
- **Scenario:** Plan D6 mandates `check_dogfood_run()` returns status `"WARN"` for `DOGFOOD_REGRESSION`/`DOGFOOD_BLOCKED`/`DOGFOOD_PASS_WITH_CAVEATS`. Validated at `.claude/skills/implement/scripts/run_validation.py:322-324`: `fails = [c for c in checks if c.get("status") == "FAIL"]`. WARN is NEITHER `FAIL` NOR `PASS`. Summary at lines 332-337 only counts PASS/FAIL/SKIP/N/A. Consequence: status `WARN` is silently dropped from the summary count — the operator reading the JSON report sees `total: N` but `pass+fail+skip+n_a < N`. A `DOGFOOD_REGRESSION` is invisible in summary numbers.
- **Impact:** D6 WARN-only invariant becomes "WARN means hidden". Regressions don't fail the build (correct per design) BUT also don't appear in the count humans scan first. Defeats the entire purpose of dogfood-run being a visible signal.
- **Suggested fix:** In T4.1 Deep Dives, add a sub-step: "Update `run_validation.py:332-337` summary block to include `"warn": sum(1 for c in checks if c.get("status") == "WARN")`. Update markdown report at lines 348-352 to render WARN count too. This affects ALL existing WARN-returning checks (check_code_quality with PASS_WITH_CAVEATS/FAIL_SOFT), so the fix is a pre-existing-bug correction, not just dogfood-run scoped."

### EC-2: globby path in T3.1 example is workspace-root relative, breaks when `pnpm --filter` sets cwd to `packages/api/`

- **Affected task:** T3.1
- **Family:** Boundary / Format
- **Scenario:** Plan T3.1 Deep Dives example code: `await globby('packages/api/dogfood/scenarios/s*/scenario.ts')`. When the runner is invoked via `pnpm --filter @usetheo/rag-api dogfood-run` (T3.3 script), pnpm sets cwd to the filtered package directory (`packages/api/`). Result: globby resolves `packages/api/packages/api/dogfood/scenarios/...` (relative to wrong root) → zero matches → `DOGFOOD_BLOCKED` with no scenarios, even when scenarios exist.
- **Impact:** Runner appears to run successfully but finds zero scenarios on every invocation. Tests in runner.test.ts may pass because they stub the import, masking the bug.
- **Suggested fix:** In T3.1 Deep Dives, change the example to: `await globby('dogfood/scenarios/s*/scenario.ts', { cwd: dirname(fileURLToPath(import.meta.url)) })` so the path is resolved relative to runner.ts itself (always `packages/api/dogfood/runner.ts`), regardless of invoker cwd. Add a runner.test.ts assertion that the discovery finds the seeded s001 scenario.

### EC-3: regression.ts "compares against last evidence" — no criterion defined for "last"

- **Affected task:** T3.1 (specifically `_helpers/regression.ts`)
- **Family:** State
- **Scenario:** Plan T3.1 Deep Dives say `regression.ts` "compares current vs last evidence file by mtime" in the dependency analysis, but the Deep Dives code example does NOT specify the selection criterion. Three plausible interpretations: (a) mtime (filesystem timestamp — clock skew sensitive); (b) lexicographic on the directory name (`{date}-{slice}` prefix — date prefix gives natural sort but ties across same date); (c) by `slice` tag from frontmatter (compare same slice's prior run only). Plan picks none.
- **Impact:** Implementer guesses. If guess differs across operators, regression detection diverges. Worse: comparing s002-document-ingest against s001-collection-crud baseline produces nonsense "regression" because they're different scenarios.
- **Suggested fix:** In T3.1 Deep Dives, append: "regression.ts criterion: select the most recent evidence directory under `knowledge-base/dogfood/evidence/` whose `run.json` has frontmatter `slice_invoked_from` matching the current `SLICE_SLUG` env var. Sort by directory name descending (lexicographic; directory name format `{YYYY-MM-DD-HHMMSS}-{slice}` makes lexicographic = chronological). If no prior run for this slice exists, return `{baseline: null, regressions: []}` (first run is non-regressive by definition). Cross-scenario comparison is FORBIDDEN — same slice or no baseline."

### EC-4: Vitest config `tests/contract/**/*.contract.test.ts` does NOT pick up `packages/api/dogfood/*.test.ts`

- **Affected task:** T3.1
- **Family:** Format / Boundary
- **Scenario:** Validated: `packages/api/vitest.contract.config.ts` (full content read) has `include: ['tests/contract/**/*.contract.test.ts']`. T3.1 creates `packages/api/dogfood/runner.test.ts`, `packages/api/dogfood/_helpers/evidence.test.ts`, `packages/api/dogfood/_helpers/regression.test.ts`. None of these match the include pattern. `pnpm --filter @usetheo/rag-api test` will NOT run them. The DoD checklist for T3.1 ("All test files green via `pnpm --filter @usetheo/rag-api test`") gives false-positive PASS because vitest's `passWithNoTests: true` makes the zero-runs case exit 0.
- **Impact:** TDD discipline silently broken. Tests written under T3.1 exist but never execute. CI green-lights code that has untested orchestration.
- **Suggested fix:** In T3.1 Files to edit, add a 5th file: `packages/api/vitest.dogfood.config.ts` (NEW) with `include: ['dogfood/**/*.test.ts']`. Update T3.3 to also add script `"test:dogfood": "vitest run --config vitest.dogfood.config.ts"`. Update T3.1 DoD VERIFY to run both configs: `pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-api test:dogfood`. Rationale: keeping the dogfood test suite in its own config aligns with the lib's pattern of 3 configs (contract/integration/e2e per `packages/rag/vitest.*.config.ts`).

### EC-5: runner.ts in T3.1 does NOT accept argv; SKILL.md frontmatter promises `[--no-write-evidence]` flag; pnpm script does NOT forward args

- **Affected task:** T3.1, T2.1, T3.3
- **Family:** Input / Boundary
- **Scenario:** T2.1 frontmatter argument-hint: `"[plan-slug] [--no-write-evidence]"`. T3.1 runner.ts Deep Dives example ignores `process.argv` entirely. T3.3 pnpm script: `node --env-file=../../.env --import tsx ./dogfood/runner.ts` (no `$@` or `--` forwarding). Result: the documented `--no-write-evidence` flag does NOTHING. df_invoke.py (T2.2) signature accepts `write_evidence: bool` but has no path to actually propagate it to the runner.
- **Impact:** Contract violation — SKILL.md publishes a flag that silently no-ops. Operator who passes `--no-write-evidence` to suppress disk writes in CI gets disk writes anyway. Three artifacts (SKILL.md, runner.ts, pnpm script) are mutually inconsistent.
- **Suggested fix:** Pick ONE mechanism in T3.1 Deep Dives + propagate to T2.1 frontmatter + T3.3 script. Recommend: runner.ts reads `process.env.DOGFOOD_WRITE_EVIDENCE` (default `"1"`; runner skips write if `"0"`). Then T3.3 script becomes invariant; df_invoke.py sets the env var via `subprocess.run(env={...})`; SKILL.md frontmatter docs the env var, not a CLI flag. Single decision, propagates cleanly. (Alternative: pass `--no-write-evidence` via `pnpm run dogfood-run -- --no-write-evidence` and runner reads `process.argv` — also fine, but adds CLI parsing complexity.)

## DOCUMENT

### EC-6: `@hono/node-server` `serve()` callback timing assumption — socket may not yet accept connections when callback fires

- **Affected task:** T3.1
- **Accepted risk:** The runner relies on the `serve()` callback at `packages/api/src/server.ts:13` firing AFTER the socket is bound and ready to accept connections. `@hono/node-server` wraps Node's `http.Server.listen()`, whose callback per Node docs DOES fire after `bind+listen` completes. Theoretically zero polling needed. BUT: `smoke.sh:28-33` polls `/v1/healthz` for 50×200ms = 10s, suggesting historical flakiness or defensive coding. Plan T3.1 does NOT include healthz polling. RISK accepted: if integration validation (Final Phase) sees flaky connection refused, add healthz polling in a follow-up micro-task. Mitigation cost = ~10 lines of code; pre-applying it would be defensive premature.

### EC-7: Skill discovery requires session reload after T2.1 commit

- **Affected task:** T2.1
- **Accepted risk:** Already documented in plan's `## Accepted Risks` § 5 (verbatim). No technical fix — architectural limit of Claude Code skill registration at session start. Mitigation: T2.1 acceptance criteria mentions the reload requirement. Operators run `/reload-plugins` once after the commit lands.

## IGNORE

### EC-8: ADR 0002 materialization (T0.4) parallelism within Phase 0

- **Reason:** No real dependency exists between T0.4 and T0.1/T0.2/T0.3. The ADR file is independent of the cycle rule + golden rule + schema row. Phase 0 can complete in any internal order; the only constraint is that all four must land before Phase 1 starts. No edge case here — just an ordering observation that doesn't impact correctness.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T0.2 | 0 | 0 | 0 | 0 |
| T0.3 | 0 | 0 | 0 | 0 |
| T0.4 | 1 (EC-8 IGNORE) | 0 | 0 | 0 |
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 0 | 0 | 0 | 0 |
| T2.1 | 2 | 1 (EC-5 shared) | 0 | 1 (EC-7) |
| T2.2 | 0 | 0 | 0 | 0 |
| T3.1 | 5 | 4 (EC-2, EC-3, EC-4, EC-5 shared) | 0 | 1 (EC-6) |
| T3.2 | 0 | 0 | 0 | 0 |
| T3.3 | 1 (EC-5 shared) | 1 (EC-5 shared) | 0 | 0 |
| T4.1 | 1 | 1 (EC-1) | 0 | 0 |
| T4.2 | 0 | 0 | 0 | 0 |
| T4.3 | 0 | 0 | 0 | 0 |
| T5.1 | 0 | 0 | 0 | 0 |
| T5.2 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT

5 MUST FIX (EC-1 to EC-5) cluster in T3.1 (4 of them) + T4.1 (1). Recommended human action: bump plan v1.0 → v1.1 absorbing all 5 fixes:

- EC-1 (T4.1) — Add WARN to summary count; this also retroactively benefits existing code-quality WARN paths.
- EC-2 (T3.1) — Change globby path to cwd-relative (`dirname(fileURLToPath(import.meta.url))`).
- EC-3 (T3.1) — Define regression criterion explicitly: same `slice_invoked_from`, lexicographic descending by dir name.
- EC-4 (T3.1) — Add `vitest.dogfood.config.ts` + `test:dogfood` pnpm script.
- EC-5 (T3.1+T2.1+T3.3) — Pick ONE mechanism for `--no-write-evidence` (recommend env var `DOGFOOD_WRITE_EVIDENCE`) and propagate consistently across SKILL.md, runner.ts, pnpm script, df_invoke.

EC-6 and EC-7 (DOCUMENT) are accepted risks; no plan change required. EC-8 (IGNORE) is noise.
