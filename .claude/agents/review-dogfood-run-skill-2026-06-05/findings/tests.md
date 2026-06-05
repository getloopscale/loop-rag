---
agent: review-dogfood-run-skill-tests
review_target: main..HEAD for plan dogfood-run-skill
plan: .claude/knowledge-base/plans/dogfood-run-skill-plan.md (v1.1)
reviewer: Claude Opus 4.7 (1M context)
date: 2026-06-05
pre_reads_completed:
  - ".claude/agents/review-dogfood-run-skill-2026-06-05/tests.md (agent definition)"
  - ".claude/knowledge-base/plans/dogfood-run-skill-plan.md (full, 1152 lines)"
  - ".claude/rules/testing.md"
  - ".claude/skills/implement/scripts/check_wiring.py (referenced via run_validation.py only — no separate script in this repo)"
  - "packages/api/dogfood/runner.test.ts (full)"
  - "packages/api/dogfood/runner.ts (full)"
  - "packages/api/dogfood/_helpers/evidence.ts (full)"
  - "packages/api/dogfood/_helpers/regression.ts (full)"
  - "packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts (full)"
  - "packages/api/dogfood/scenarios/s001-collection-crud/expected.md (full)"
  - "packages/api/vitest.dogfood.config.ts (full)"
  - ".claude/skills/dogfood-run/tests/test_df_invoke.py (full)"
  - ".claude/skills/dogfood-run/scripts/df_invoke.py (full)"
  - ".claude/skills/implement/tests/test_df_gate.py (full)"
  - ".claude/skills/implement/tests/test_cq_gate.py (full, for sibling-shape comparison)"
  - ".claude/skills/implement/tests/conftest.py (full)"
  - ".claude/skills/implement/scripts/run_validation.py (lines 280-450, dogfood-run + aggregator regions)"
  - "packages/api/src/server/handlers/collections.ts (full — to assess scenario boundary depth)"
  - "packages/api/src/server/app.ts (full — to assess test isolation)"
  - "git log --follow per test file (TDD ordering verification)"
  - "pytest .claude/skills/dogfood-run/tests/ (10/10 PASS in 0.26s)"
  - "pytest .claude/skills/implement/tests/test_df_gate.py (6/6 PASS in 1.99s)"
  - "pnpm --filter @usetheo/rag-api test:dogfood (6/6 PASS in 587ms)"

pre_reads_skipped_because_absent:
  - "packages/api/dogfood/runner.test.ts integration suite under tests/integration/ (intentionally absent — vitest.dogfood.config.ts isolates it under dogfood/)"
  - ".claude/skills/test-patterns/SKILL.md (no testing patterns skill registered)"

---

# Test Reviewer Findings — dogfood-run-skill

## Summary

- **BLOCKER:** 0
- **HIGH:** 0
- **MEDIUM:** 2
- **LOW:** 4
- **INFO:** 3

The slice ships **22 tests across 3 surfaces** (10 unit Python + 6 integration Python + 6 integration TS); all GREEN locally (`pytest` + `vitest`). EC-1 + EC-3 + EC-4 + EC-5 regression tests present and asserting strong-enough invariants. The WARN-only invariant has two dedicated LOCKED tests (regression + blocked). TDD discipline holds for the slice's signature claim (T3.1 shipped 2 RED tests that T3.2 turned GREEN, verified by git log) with one acceptable plan-sanctioned deviation (T4.1+T4.2+T4.3 shipped in a single commit per plan instruction "tests written ARE the verification").

The findings below address: hermeticity gaps in `runner.test.ts` (real fs side-effects in 3 tests), shallow boundary coverage in the s001 scenario (asserts response shape but not the only persistence side-effect available), missing tests for one verdict token + a regression that EC-1 only guards in summary numbers — not in the markdown rendering.

---

## Test pyramid balance

| Layer | Count | Files | Verdict |
|---|---|---|---|
| Unit (mocked subprocess) | 10 | `.claude/skills/dogfood-run/tests/test_df_invoke.py` | OK — wide coverage of df_invoke graceful-degradation modes |
| Integration (real Python subprocess → run_validation.py) | 6 | `.claude/skills/implement/tests/test_df_gate.py` | OK — covers SKIP / PASS / WARN(regression) / WARN(blocked) / EC-1 + missing-runner case |
| Integration (TS, real Hono server boot + real fs) | 6 | `packages/api/dogfood/runner.test.ts` | OK with caveats — see F-test-1 (real-fs side-effect risk) and F-test-2 (stub scenario test is misleadingly named) |
| E2E (real Postgres + real OpenAI) | 0 in CI | Manual `pnpm --filter @usetheo/rag-api dogfood-run` | OK — by design (E2E gated outside CI). Evidence file in `.claude/knowledge-base/dogfood/evidence/2026-06-05-122833-dogfood-run-skill/run.json` proves the chain works end-to-end |

Pyramid shape is correct: most tests at the unit layer (mocked subprocess), one layer up exercises the real validation chain with a fake runner emitting controlled verdicts, and the integration TS tests exercise the real HTTP boundary. No E2E (correct — E2E is the manual `pnpm dogfood-run`, evidenced by `run.json` files).

## TDD compliance per task

| Task | Test file | Commit shipping test | Commit shipping impl | TDD verdict |
|---|---|---|---|---|
| T2.2 | `test_df_invoke.py` | `316be14` (T2.2) | `316be14` (T2.2) | **Combined** — test + impl shipped together; acceptable per plan T2.2 (single commit ships both) |
| T3.1 → T3.2 | `runner.test.ts` (tests 2 + 4 are the RED) | `b5b84bf` (T3.1) | `fde62a7` (T3.2) | **RED → GREEN verified** — the slice's signature TDD claim. Tests committed BEFORE scenario implementation. Plan-explicit. |
| T4.1+T4.2+T4.3 | `test_df_gate.py` | `02a1e6f` (T4 batch) | `02a1e6f` (same commit) | **Combined** — plan T4.3 explicitly states "tests written ARE the verification" |

No TDD violation. The T3.1 → T3.2 sequence is a textbook example of cross-task RED → GREEN.

## Edge case coverage from plan

| Edge case (plan source) | Test asserting it | Verdict |
|---|---|---|
| EC-1 — WARN count visible in summary | `test_warn_count_visible_in_summary_ec1` | COVERED (but see F-test-3 — markdown rendering not asserted) |
| EC-2 — globby cwd from `import.meta.url`, not `process.cwd()` | `runner.test.ts:48` test 2 + `runner.ts:89` `runnerDir` | COVERED indirectly — test 2 asserts `scenarios_run >= 1` which only passes if discovery resolves correctly |
| EC-3 — regression compares same slice only | `runner.test.ts:126-154` test 6 (EC-3 explicit) | COVERED — strong assertion seeds a baseline with matching scenario id under a DIFFERENT slice and asserts `regression_count == 0` |
| EC-4 — separate vitest config for dogfood tests | `vitest.dogfood.config.ts:15` `include: ['dogfood/**/*.test.ts']` | COVERED — config present; `pnpm test:dogfood` script (T3.3) verified executes the 6 tests |
| EC-5 — `DOGFOOD_WRITE_EVIDENCE` env var (not CLI flag) | `runner.test.ts:27` (test setup uses env) + `:78` test 4 reads via `writeEvidence: true` opts override | COVERED via opts override; the env-var path itself (`runner.ts:71` `process.env['DOGFOOD_WRITE_EVIDENCE'] !== '0'`) is exercised by `beforeEach` setting it to `'0'` and test 4 overriding via `opts.writeEvidence = true` |
| OPENAI_API_KEY preflight (golden rule § 3 hard cap #1) | `runner.test.ts:40-46` test 1 (DOGFOOD_BLOCKED) | COVERED — strong assertion checks verdict, hard_caps_triggered, AND scenarios_run |
| First-run-of-slice non-regressive (plan Accepted Risk #4) | `runner.test.ts:112-124` test 5 | COVERED |
| `--no-dogfood-run` flag skips check (T4.2) | `test_df_gate.py:83-89` | COVERED |
| Missing runner.ts → SKIP gracefully (df_invoke return None contract) | `test_df_gate.py:92-101` + `test_df_invoke.py:89-93` | COVERED at both layers |
| Subprocess crash (non-zero exit) → SKIP | `test_df_invoke.py:96-105` | COVERED |
| Subprocess timeout → SKIP | `test_df_invoke.py:126-134` | COVERED |
| FileNotFoundError (pnpm not installed) → SKIP | `test_df_invoke.py:137-142` | COVERED |
| Malformed JSON between markers → SKIP | `test_df_invoke.py:117-123` | COVERED |
| Missing markers → SKIP | `test_df_invoke.py:108-114` | COVERED |
| SLICE_SLUG forwarded as env var | `test_df_invoke.py:145-159` | COVERED — asserts env value AND cwd |
| Cross-scenario regression FORBIDDEN (regression.ts comment line 5) | NOT TESTED | **GAP — see F-test-4** |
| `compareWithBaseline` pass→fail / fail→pass transitions | NOT TESTED directly | **GAP — see F-test-5** |
| Scenario `sub_cases` outcome aggregation (`pass`/`partial`/`fail` from passed/failed counts in scenario.ts:116-118) | NOT TESTED at unit level | **GAP — see F-test-6** |

## Locked-test inventory (Unbreakable per plan)

Two tests are LOCKED — deletion or weakening requires an ADR per dogfood-run-golden-rule § 4:

| Test | File | What it locks | Lock strength |
|---|---|---|---|
| `test_warn_only_invariant_regression_does_not_fail` | `test_df_gate.py:104-127` | DOGFOOD_REGRESSION → status WARN, NEVER FAIL | STRONG — asserts `df["status"] == "WARN"` AND iterates over `data["checks"]` to confirm zero FAIL entries from dogfood_run |
| `test_warn_only_invariant_blocked_does_not_fail` | `test_df_gate.py:130-148` | DOGFOOD_BLOCKED → status WARN, NEVER FAIL | STRONG — asserts `df["status"] == "WARN"` |

Both tests have inline comments naming the LOCKED invariant ("CRITICAL: status MUST be WARN ... golden rule § 4 invariant") which is the right anchor pattern for surviving future refactors. Recommend a `# LOCKED: ADR required to weaken` banner comment as a future hardening (LOW severity, F-test-7 below).

## Findings

### F-test-1 (MEDIUM) — `runner.test.ts` tests 2, 3, and 5 invoke `runDogfood()` without `projectRoot`, which falls back to the REAL repo's `.claude/knowledge-base/dogfood/evidence/` directory

- **File:** `packages/api/dogfood/runner.test.ts:48-60`, `:62-76`, `:112-124`
- **Plan ref:** `testing.md § 3` — "Tests are independent. No shared mutable state."
- **Severity:** MEDIUM
- **Evidence:**
  - Test 2 (line 53): `await runDogfood({ writeEvidence: false, slice: 'runner-test' })` — no `projectRoot` → `regression.ts:21` `_projectRoot()` resolves to the REAL repo root.
  - Test 3 (line 70): same — no `projectRoot`.
  - Test 5 (line 116-120): `runDogfood({ writeEvidence: false, slice: 'never-seen-before-slice', projectRoot: tmpRoot })` — DOES pass `projectRoot`, OK.
  - `regression.detectRegressions` walks `readdir(.claude/knowledge-base/dogfood/evidence)` of the REAL repo on every test invocation. Currently no evidence file has frontmatter `slice_invoked_from: runner-test` so `regression_count == 0` survives, but the test is non-hermetic: any future evidence file with that slice name will start producing false-positive regressions in CI.
- **Why MEDIUM not HIGH:** The contamination vector is only NEW failures (the seeded baseline would have to mark a scenario as `pass` and the current run as `fail` to trigger a regression). Today's s001 always passes, so the failure mode is dormant. But `testing.md § 3` is unambiguous about determinism.
- **Recommended action:** Pass `projectRoot: tmpRoot` to all three calls. Mirror the EC-3 test (which already does this correctly at line 150). Minimal diff:
  ```ts
  // Line 53:
  const verdict = await runDogfood({ writeEvidence: false, slice: 'runner-test', projectRoot: tmpRoot });
  // Line 70:
  const verdict = await runDogfood({ writeEvidence: false, slice: 'runner-test', projectRoot: tmpRoot });
  ```

### F-test-2 (MEDIUM) — `runner.test.ts` test 3 ("always exits cleanly even if a scenario throws on import") does NOT actually exercise the claim

- **File:** `packages/api/dogfood/runner.test.ts:62-76`
- **Plan ref:** `testing.md § 3` — test names must describe behavior; the inline comment acknowledges the test does not exercise the named claim
- **Severity:** MEDIUM
- **Evidence:** Inline comment lines 63-69 explicitly admits: *"this case is structurally covered by the try/catch wrap around each scenario import. The orchestration-level proof is that we never throw — verified above. This test asserts the verdict structure has all required fields under happy path."* The test asserts `toHaveProperty('verdict' | 'score_cap' | ...)` on a HAPPY PATH run — NOT on a scenario-import-throws path. The verdict structure assertion duplicates what test 2 already implicitly verifies (returns a value of type `VerdictJson`).
- **Why MEDIUM not LOW:** The runner DOES have a `try/catch` at runner.ts:136-151 wrapping each `import(absScenario)` call, and that branch (`results.push({ outcome: 'fail', errors: ['scenario import/execution error: ...'] })`) is ENTIRELY UNTESTED. A regression that breaks that catch (e.g., refactoring to `await Promise.all(scenarios.map(...))` without proper rejection handling) would never be caught.
- **Recommended action:** Rename test to `'asserts verdict object shape under happy path'`, then add a SEPARATE genuine test that plants a fake scenario file at `tmpRoot/dogfood/scenarios/sZ-broken/scenario.ts` whose default export throws on import, run the runner against that tmp tree, and assert `results[].outcome === 'fail'` AND `errors[].includes('scenario import/execution error')`. Note this is non-trivial because the runner's globby uses `runnerDir` (its own dir) not the project root — so a true scenario-throws test would need either (a) factoring `runnerDir` into an injectable option, or (b) accepting `s001` itself can never throw and downgrading this finding to LOW.

### F-test-3 (LOW) — `test_warn_count_visible_in_summary_ec1` asserts JSON summary but NOT the markdown rendering

- **File:** `.claude/skills/implement/tests/test_df_gate.py:167-183`
- **Plan ref:** EC-1 — "Update markdown report at lines 348-352 to render WARN count too"
- **Severity:** LOW
- **Evidence:** `run_validation.py:432` renders `**Total checks:** {len(checks)} (PASS: ... WARN: {len(warns)}, FAIL: ..., SKIP: ...)`. EC-1 explicitly required BOTH the JSON summary AND the markdown rendering to surface WARN. The test only asserts `summary["warn"] >= 1` (JSON). The markdown line is untested.
- **Why LOW not MEDIUM:** The plan EC-1 fix language listed markdown as a downstream effect of the same change; both are wired in the implementation. The risk is purely regression: someone removing the markdown `WARN: {len(warns)}` literal would not trip a test.
- **Recommended action:** Either (a) extend `test_warn_count_visible_in_summary_ec1` to read the written markdown report (drop `--no-write-report`, then read `.claude/knowledge-base/reviews/{slug}-implement-validate-{date}.md` and assert it contains `WARN: 1`); OR (b) add a sibling `test_warn_count_visible_in_markdown_report_ec1` doing only that. (a) is more parsimonious.

### F-test-4 (LOW) — Cross-scenario regression FORBIDDEN invariant (regression.ts:5 comment) not protected by a test

- **File:** `packages/api/dogfood/_helpers/regression.ts:99-110` (`compareWithBaseline`)
- **Plan ref:** EC-3 — "Cross-scenario comparison is FORBIDDEN — same slice or no baseline"
- **Severity:** LOW
- **Evidence:** EC-3's test at runner.test.ts:126-154 covers cross-SLICE FORBIDDEN. Within the SAME slice, `compareWithBaseline` correctly skips scenarios where `baselineMap.get(cur.id)` returns undefined (line 105 — `if (prior === undefined) continue;`). No test directly asserts this: a slice with `s001` in current run and `s002` in baseline (or vice-versa) is the cross-scenario case. Currently fine because s001 is the only scenario, but the day s002 lands this becomes a hot path.
- **Recommended action:** Add a unit test for `compareWithBaseline` directly that seeds a baseline with `[{id: 's002', outcome: 'pass'}]` and currentResults `[{id: 's001', outcome: 'fail'}]` and asserts `new_failures.length === 0` (s001 not in baseline → not a regression; s002 absent from current → not a regression).

### F-test-5 (LOW) — `compareWithBaseline` pass→fail / fail→pass matrix not directly tested

- **File:** `packages/api/dogfood/_helpers/regression.ts:83-113`
- **Plan ref:** T3.1 Deep Dives — "regression.ts: pure function `detectRegressions(results)`"
- **Severity:** LOW
- **Evidence:** The 4-way transition matrix (pass→pass / pass→fail / fail→pass / fail→fail) is the only place the actual regression semantic lives. Today's runner.test.ts EC-3 case (test 6) verifies only the cross-slice case. No test covers: (a) same-slice baseline with scenario passing → current failing (should be `new_failures: [id]`); (b) baseline failing → current passing (should be `recovered: [id]`); (c) both passing (empty); (d) both failing (empty).
- **Why LOW not MEDIUM:** F-wire-2 already recommends adding direct unit tests for the comparator. This finding overlaps with that recommendation. Currently the only direct exercise is via `runner.test.ts` orchestration (no isolated comparator test). The contract is small enough that a single parametrized test covers the matrix.
- **Recommended action:** Add `packages/api/dogfood/_helpers/regression.test.ts` (vitest dogfood config already includes `dogfood/**/*.test.ts`) with the 4-way matrix.

### F-test-6 (LOW) — Scenario `outcome` aggregation (`pass`/`partial`/`fail`) not unit-tested

- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts:116-118`
- **Plan ref:** T3.2 Acceptance — "4 sub-cases mirror smoke.sh + collections.contract.test.ts assertions"
- **Severity:** LOW
- **Evidence:** The expression `failed === 0 ? 'pass' : passed === 0 ? 'fail' : 'partial'` is the canonical scenario verdict. The `expected.md` companion (line 26-29) documents what `partial` and `fail` mean operationally, but the scenario never has a test asserting that, given `failed > 0 AND passed > 0`, the outcome is exactly `'partial'`. Today, all 4 sub-cases pass against the in-memory collections store, so the `partial`/`fail` branches are dead-on-arrival in CI.
- **Why LOW not MEDIUM:** Sub-cases run in `Promise.all` (line 105-110) and each is independent. The aggregation is a 3-line ternary; the risk surface is small. The `expected.md` plays the role of executable documentation here.
- **Recommended action:** Factor the aggregation into a tiny pure helper `_outcomeFromCounts(passed, failed)` and unit-test the 3 branches. Or, accept this as low-risk given the aggregation's simplicity.

### F-test-7 (LOW) — LOCKED tests lack a machine-readable lock marker

- **File:** `.claude/skills/implement/tests/test_df_gate.py:104-127`, `:130-148`
- **Plan ref:** dogfood-run-golden-rule § 4 — "This is NOT a guideline. It is a constraint."
- **Severity:** LOW
- **Evidence:** Both LOCKED tests carry strong inline comments ("CRITICAL: status MUST be WARN ... golden rule § 4 invariant") but no machine-readable marker. A `/code-quality` audit cannot distinguish them from regular tests. A reviewer reading a future PR that deletes one of these tests would have to consult the golden rule manually.
- **Why LOW not MEDIUM:** The natural-language assertion is strong enough for a human reviewer to spot. The risk is a future automated tool (or LLM) "cleaning up" the tests without consulting the rule.
- **Recommended action:** Add a Python-recognizable banner comment at the top of each LOCKED test:
  ```python
  # LOCKED-INVARIANT: dogfood-run-golden-rule § 4 — ADR required to weaken or delete
  ```
  Then add a `scripts/check_locked_tests.py` that fails if grep finds `LOCKED-INVARIANT:` annotations whose count decreased between commits.

### F-test-8 (INFO) — `test_df_gate.py:_install_fake_df_runner` cat-based fake is elegant but not documented as a reusable pattern

- **File:** `.claude/skills/implement/tests/test_df_gate.py:46-80`
- **Plan ref:** T4.3 — "Mirror `test_cq_gate.py:_install_fake_cq` shape"
- **Severity:** INFO
- **Evidence:** The `cat dogfood/.fake-verdict.txt` pattern at line 74 is a clever shell-quoting-free way to feed a pre-baked verdict block through the real pnpm chain (different from `test_cq_gate.py`'s in-line Python wrapper). It correctly uses `pnpm-workspace.yaml` + `package.json` markers for `--filter` resolution. No issue with the implementation — just an INFO observation that future T-series gate-tests for sibling cycles should consider this pattern.
- **Recommended action:** None — informational. Worth mentioning in any future "writing gate tests" cookbook entry.

### F-test-9 (INFO) — `test_df_invoke_returns_blocked_verdict_when_runner_signals_block` has misleading docstring

- **File:** `.claude/skills/dogfood-run/tests/test_df_invoke.py:65-86`
- **Severity:** INFO
- **Evidence:** Docstring says "Helps the consumer (check_dogfood_run in run_validation.py) distinguish 'precondition absent' from 'runner crashed'". The test ONLY exercises df_invoke's parsing — it does not call `check_dogfood_run`. The intent is to lock the contract that BLOCKED verdicts surface as a dict (not None), which the downstream consumer relies on. Suggest clarifying.
- **Recommended action:** Reword the docstring to focus on the contract: "df_invoke returns a dict (not None) for DOGFOOD_BLOCKED — the consumer relies on this dict to map to status WARN per WARN-only invariant."

### F-test-10 (INFO) — `runner.test.ts:62-76` test inline-doc claims "stub the runner with a scenario file that throws on import" — code does no stubbing

- **File:** `packages/api/dogfood/runner.test.ts:62-76`
- **Severity:** INFO (paired with F-test-2 above)
- **Evidence:** Lines 63-69 describe stubbing, but the test body invokes the SAME `runDogfood({ writeEvidence: false, slice: 'runner-test' })` as test 2. The comment misleads a reader into thinking stubbing happens. Already captured under F-test-2 as a MEDIUM action; this is just the documentation-level INFO mirror.
- **Recommended action:** Addressed by F-test-2's rename + new test recommendation.

## What I deliberately did NOT flag

- **`runner.test.ts` boots a real Hono server.** That IS the integration boundary the test claims to verify (`testing.md § Pyramid` — "Integration: boundaries"). Booting the real server is the right choice over `app.request()`.
- **Real OpenAI not exercised in any test.** Correct: per s001's `expected.md:33` ("OpenAI calls — collections endpoint does not ingest documents"), s001 is OpenAI-free. The E2E gate that does exercise OpenAI is the manual `pnpm dogfood-run` invocation, evidenced by `.claude/knowledge-base/dogfood/evidence/2026-06-05-122833-*/run.json`. Pyramid-correct.
- **No `it.only` / `test.only` / `.skip` / `@pytest.mark.skip` anywhere in slice tests.** Verified by grep: zero matches.
- **No commented-out test bodies.** Verified by grep across all 4 test files.
- **`passWithNoTests: true` in vitest.dogfood.config.ts.** Already flagged INFO-level by the wiring reviewer (`F-wire` notes section). The flag is defensive and the suite DOES execute the 6 tests, so risk is dormant.
- **`Promise.all` in scenario.ts at line 105.** Concurrency reviewer flagged this; from a TESTING perspective, the 4 sub-cases are independent (different inputs, different assertions) so parallelism is correct and doesn't compromise the test's coverage of the boundary.
- **TDD discipline for T4.1/T4.2/T4.3 (single commit).** Plan explicitly stated "T4.3 — GREEN: N/A — tests written ARE the verification". Within plan boundaries.
- **`test_df_invoke.py` uses `mock.patch` on `df_invoke.subprocess.run`.** Mock is precise (single attribute on imported module), not "mocking the world." Aligns with `testing.md § 6` — "Mocks in unit tests must be precise — mock the dependency, not the world."
- **`afterEach` env restoration logic in runner.test.ts:30-38.** Correct — captures `ORIGINAL_ENV` at module-load time (line 17), restores it after each test by deleting new keys and re-applying old values. No leakage between tests in the same file. Restoration of `OPENAI_API_KEY` to its real value is necessary because real evidence files persist on disk between test runs.
- **`fake_project` pytest fixture (conftest.py:33-41).** Correct fixture — uses `tmp_path` (pytest's built-in cleanup), creates the minimum required directory structure for `run_validation.py`'s path checks. Clean.
- **`s001-collection-crud/scenario.ts` only POSTs.** The endpoint at `collections.ts:40` ONLY responds to POST (no GET, no PUT, no DELETE in R4.1 baseline). The scenario exercises the only available verb. The decision to NOT add GET assertions is correct YAGNI — the scenario evolves with the slice (`expected.md` § "What this scenario does NOT exercise" explicitly enumerates what's deferred).

## Confidence

- **Coverage of slice's TDD section claims:** HIGH (every plan-defined RED → GREEN pairing has a corresponding test).
- **Coverage of EC-1 to EC-5 absorbed must-fixes:** HIGH for EC-1/3/4/5; MEDIUM for EC-2 (covered indirectly only).
- **Test independence:** MEDIUM (F-test-1 hermeticity gap in 3 runner.test.ts cases).
- **Lock strength for WARN-only invariant:** HIGH (two explicit assertions, naming the invariant, with strong follow-up checks).
- **Pyramid balance:** HIGH (correct shape; E2E gated outside CI as designed).
