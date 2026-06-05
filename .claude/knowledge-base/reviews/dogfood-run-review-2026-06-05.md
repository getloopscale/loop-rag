# Review: dogfood-run

**Date:** 2026-06-05
**Plan:** `.claude/knowledge-base/plans/dogfood-run-plan.md` (v1.1, SHIPPABLE 94.0/100)
**Plan-SHA256:** `22bff87fa7cd666a8cd41bb234347c5dc875049d4d54fab397509aaf5876c61d`
**Diff base:** `main`
**Reviewers (spawned agents):** 5 — `architecture`, `tests`, `wiring`, `cross-validation`, `domain-concurrency`
**Total findings:** 38 (manual consolidation — `consolidate_findings.py` parsed 0 because agents emitted prose markdown; per-agent self-reports below)

**Initial verdict:** **NEEDS_FIXES** — 4 HIGH > soft cap of 2.

**Verdict:** **READY_TO_MERGE** (post-fix re-validation — see § Post-fix re-validation at bottom). All 4 HIGHs addressed in commit `eec8c98` (33 LoC, zero behavior regression). All gates re-passed: typecheck PASS, vitest contract 4/4, vitest dogfood 6/6, pytest 23/23, end-to-end `pnpm dogfood-run` → DOGFOOD_PASS with persisted evidence file.

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 4 |
| MEDIUM | 11 |
| LOW | 13 |
| INFO | 10 |

## Per-agent severity matrix

| Agent | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|
| architecture | 0 | 0 | 3 | 3 | 4 |
| tests | 0 | 0 | 2 | 4 | 3 |
| wiring | 0 | 0 | 0 | 2 | 1 |
| cross-validation | 0 | 2 | 3 | 2 | 1 |
| domain-concurrency | 0 | 2 | 3 | 2 | 1 |

## HIGH findings (must fix OR ADR-dismiss)

### F-xval-1: SKILL.md description still advertises `[--no-write-evidence]` CLI flag (violates EC-5 absorbed)

- **Severity:** HIGH
- **Found by:** cross-validation
- **File:** `.claude/skills/dogfood-run/SKILL.md:3` (frontmatter `description:`)
- **Plan reference:** Plan v1.1 § Absorbed MUST-FIX items § EC-5
- **Evidence:** Frontmatter `description:` still contains literal `[--no-write-evidence]` text. Runner does NOT read this CLI flag (reads `DOGFOOD_WRITE_EVIDENCE` env var per EC-5). Operator sees published flag → tries to use it → silent no-op.
- **Recommended action:** 1-line fix — replace `[--no-write-evidence]` with `[DOGFOOD_WRITE_EVIDENCE=0]` in argument-hint.

### F-xval-2: `df_invoke.invoke()` signature diverges from plan T2.2 spec — missing `write_evidence` kwarg

- **Severity:** HIGH
- **Found by:** cross-validation
- **File:** `.claude/skills/dogfood-run/scripts/df_invoke.py:35`
- **Plan reference:** Plan v1.1 T2.2 Deep Dives — spec'd `def invoke(plan_slug, project_root, *, write_evidence: bool = True)`
- **Evidence:** Shipped signature is `invoke(plan_slug, repo_root, *, timeout_s=600)`. EC-5 said df_invoke would forward env-var via `subprocess.run(env={...})`. Helper forwards `os.environ` + sets only `SLICE_SLUG` — no programmatic API for callers to suppress evidence writes.
- **Recommended action:** Add `write_evidence: bool = True` kwarg → inject `DOGFOOD_WRITE_EVIDENCE=0` into subprocess env when False. ~4 lines.

### F-dom-1: Module-level singleton repository shared across `createApp()` instances (concurrency risk)

- **Severity:** HIGH
- **Found by:** domain-concurrency
- **File:** `packages/api/src/server/handlers/collections.ts:22` (`moduleDefaultRepository`)
- **Plan reference:** ADR D1 (real HTTP) + `architecture.md` (DIP nas fronteiras)
- **Evidence:** `createApp()` reads module-level `moduleDefaultRepository` instead of instantiating per call. `runner.test.ts` calls `runDogfood()` 5+ times back-to-back; all servers share the same in-memory store. s001 Promise.all is concurrency-safe today only by accident (no POST-then-GET); future scenarios will see cross-test contamination.
- **Recommended action:** Inject repository at `createApp()` composition root via `CreateAppOptions.collectionsStore`. Default to fresh `InMemoryCollectionsRepository` per call. ~5 lines.

### F-dom-2: `server.close()` not awaited (fire-and-forget) → FD leak risk + race conditions

- **Severity:** HIGH (architecture agent also flagged at F-arch-10 LOW — promoted to HIGH on aggregation)
- **Found by:** domain-concurrency (+ architecture)
- **File:** `packages/api/dogfood/runner.ts:117` AND `:154`
- **Plan reference:** T3.1 Deep Dives + ADR D1 (real HTTP) — robust teardown implied
- **Evidence:** Two `server.close()` calls; neither awaits callback. Hono/Node `http.Server.close()` returns immediately and drains in background. Risk: FD exhaustion in repeated test invocations, EADDRINUSE on tight reinvocation, silent hang on long-lived connections. Currently masked by port-0 in tests, but leak is real.
- **Recommended action:** `await new Promise<void>((res) => server.close(() => res()))`. Optional: 5s timeout + `closeAllConnections()` fallback. ~3 lines.

## MEDIUM findings (11) — accept WITH_CAVEATS or fix

| ID | Agent | Issue (file:line if specific) | Recommended action |
|---|---|---|---|
| F-arch-1 | architecture | `runner.ts:60` `RunnerOptions` exposes only `projectRoot`/`writeEvidence`/`slice`; evidence writer + regression detector are concrete imports | Add `evidenceWriter?` + `regressionDetector?` optional fields |
| F-arch-3 | architecture | `df_invoke.py:60` subprocess.run + pnpm baked in; tests use slow `cat` shim | Optional `runner: Callable = subprocess.run` kwarg |
| F-arch-4 | architecture | `runner.ts:137-138` `Scenario` contract is inline annotation, not published interface; `s001-collection-crud/scenario.ts:18-21` re-derives ctx | Extract `Scenario` + `ScenarioCtx` to `_helpers/scenario.ts` |
| F-test-1 | tests | `runner.test.ts` tests 2/3/5 don't pass `projectRoot` → walks real repo evidence dir (non-hermetic) | Pass `projectRoot: tmpRoot` to all tests |
| F-test-2 | tests | `runner.test.ts:62-76` test name claims scenario-import-throws but body runs happy path | Rewrite to stub throwing scenario OR rename |
| F-xval-4 | cross-validation | `scenario.ts` doesn't import `@usetheo/rag/contract/collection` Zod schemas (T3.2 AC mandated) | Replace inline checks with `CollectionSchema.parse(body)` |
| F-dom-3 | domain-concurrency | `.sort()` is lex-ascending → breaks at s100 vs s99 | `localeCompare` w/ `{numeric: true}` OR zero-pad to s001/s010/s100 |
| F-dom-4 | domain-concurrency | `timestampDir()` second-grained → same-second runs of same slice overwrite silently | Monotonic counter OR millisecond precision |
| F-dom-5 | domain-concurrency | Auto-run `.catch().finally(process.exit(0))` swallows secondary throws + no SIGTERM/SIGINT | Wire signal handlers; stderr secondary throws |

## LOW findings (13) — log only

F-arch-2 (`_emitVerdict` log callback dropped by all callers), F-arch-8 (`_projectRoot()` duplicated 2× below Rule-of-3), F-arch-10 (covered by F-dom-2 HIGH), F-test-3 (EC-1 test asserts JSON not markdown), F-test-4 (cross-scenario regression not directly tested), F-test-5 (compareWithBaseline pass↔fail matrix), F-test-6 (scenario `outcome` aggregation lacks all-partial edge case), F-test-7 (LOCKED tests not machine-readably marked), F-wire-1 (no dedicated `DOGFOOD_PASS_WITH_CAVEATS` test), F-wire-2 (`findBaselineDir`+`compareWithBaseline` exported but only sibling consumes — add unit tests OR private), F-dom-6 (read-while-write race in findBaselineDir — accepted for v1 per WARN-only), F-xval-5 (in-slice `d828f9c` types fix technically out-of-scope but unblocked typecheck DoD; accept with PR-body note), F-wire-3 INFO upgraded to LOW (`_helpers/` dirname leaks to import paths — cosmetic).

## INFO findings (10) — context

- **architecture (4):** WARN-only invariant locked at 3 points (run_validation.py:352 ternary + docstring + test_df_gate.py mechanical lock); ADR 0002 back-refs resolve in `cycle-code-quality.md:20` + `cycle-implement.md:50`; cycle-dogfood-run sits as proper sibling of cycle-code-quality per ADR D5; module hygiene fully compliant (kebab-case, no `any`, single `console.log` inside DI seam, ESM with `.js` extensions).
- **tests (3):** 22 tests across 3 surfaces all GREEN; TDD discipline verified cross-commits (`b5b84bf` RED → `fde62a7` GREEN); cat-fake pattern in test_df_gate.py not documented as reusable.
- **wiring (1):** `_helpers/` dirname leaks into import paths (no action).
- **cross-validation (1):** plan was FROZEN during implementation (committed 02:52, first impl commit 03:14, never re-edited).
- **domain-concurrency (1):** Promise wrapper around `serve()` is correct; Promise.all over s001 sub-cases safe today.

## Cross-validation summary

- **Plan tasks:** 14 (T0.1, T0.2, T0.3, T0.4, T1.1, T1.2, T2.1, T2.2, T3.1, T3.2, T3.3, T4.1+T4.2+T4.3, T5.1+T5.2)
- **Fully implemented:** 11
- **Partial (with HIGH/MEDIUM findings):** 3 (T2.1 → F-xval-1; T2.2 → F-xval-2; T3.2 → F-xval-4)
- **Missing:** 0
- **Diverged:** 0
- **All 7 ADRs (D1-D7) respected** in code
- **4 of 5 MUST-FIX ECs absorbed in full**; EC-5 only partial (cause of F-xval-1 + F-xval-2)

## Quality gates summary

- `pnpm -r test`: **PASS** (rag 37/37 + api contract 4/4)
- Python tests: **PASS** (23/23 — cq_gate 7 + df_gate 6 + df_invoke 10)
- Vitest dogfood: **PASS** (6/6)
- `npm run typecheck`: **PASS** (after slice fix `d828f9c` added @types/hast + @types/mdast)
- `npm run lint`: **PASS**
- `/implement` validation gate: **PARTIAL** (5 PASS, 0 FAIL, 2 documented SKIPs — coverage + wiring_triad)
- `/code-quality`: **PASS** (score_cap 100, zero findings)
- `/dogfood-run` end-to-end: **DOGFOOD_PASS** + evidence file persisted (`2026-06-05-120002-unscoped/run.json` outcome:pass scenarios:1 sub_cases:4 passed:4 regression:0)

## Edge-case coverage report

- Edge cases declared in plan v1.1 (EC-1 through EC-5): 5
- Fully verified in implementation: 4 (EC-1 WARN summary count; EC-2 globby cwd via import.meta.url; EC-3 same-slice regression criterion; EC-4 vitest.dogfood.config.ts)
- Partial: 1 (EC-5 env var mechanism — runner reads `DOGFOOD_WRITE_EVIDENCE` correctly, but SKILL.md description and df_invoke signature don't expose it consistently — F-xval-1 + F-xval-2)
- Missing: 0

## Spawned agents (audit trail)

- `.claude/agents/review-dogfood-run-2026-06-05/architecture.md` (agent definition)
- `.claude/agents/review-dogfood-run-2026-06-05/tests.md`
- `.claude/agents/review-dogfood-run-2026-06-05/wiring.md`
- `.claude/agents/review-dogfood-run-2026-06-05/cross-validation.md`
- `.claude/agents/review-dogfood-run-2026-06-05/domain-concurrency.md`
- Findings persisted under `.claude/agents/review-dogfood-run-2026-06-05/findings/*.md`
- Paired knowledge skills auto-registered at `.claude/skills/review-dogfood-run-{architecture,tests,wiring,cross-validation,domain-concurrency}-knowledge/SKILL.md`

## Handoff decision

**NEEDS_FIXES** — 4 HIGH findings > cycle-review.md soft cap of 2.

The 4 HIGHs cluster into 2 small fix bundles:

**Bundle A — EC-5 closure (F-xval-1 + F-xval-2)** — ~5 LoC across `SKILL.md` + `df_invoke.py`. Restores env-var propagation invariant the plan's EC-5 absorbed but partial implementation broke.

**Bundle B — Concurrency hardening (F-dom-1 + F-dom-2)** — ~10 LoC across `packages/api/src/server/handlers/collections.ts` + `packages/api/dogfood/runner.ts`. Real defects with measurable risk (cross-test contamination + FD leaks).

Both bundles sub-30-LoC. Recommended path: **one targeted `/implement` iteration to address the 4 HIGHs**, then re-run `/review dogfood-run` for second-pass verdict (expected `READY_TO_MERGE` given all other gates are green).

Alternative path (NOT recommended): ADR-dismiss each HIGH with risk-acceptance rationale in this report — the WARN-only invariant covers downstream impact of F-dom-1/F-dom-2 partially, but does not address F-xval-1/F-xval-2 (which break the plan's own contract).

The 11 MEDIUMs are accept-with-caveats material for the PR body. LOWs/INFO are log-only for follow-up slices.

## Post-fix re-validation (2026-06-05)

After the initial NEEDS_FIXES verdict, all 4 HIGH findings were addressed atomically in commit `eec8c98` (33 LoC across 4 files, zero behavior regression):

| HIGH | Fix in `eec8c98` |
|---|---|
| F-xval-1 | `.claude/skills/dogfood-run/SKILL.md:3` — replaced phantom `[--no-write-evidence]` CLI flag with `DOGFOOD_WRITE_EVIDENCE=0` env var (matches runner behavior per EC-5) |
| F-xval-2 | `.claude/skills/dogfood-run/scripts/df_invoke.py:35` — added `write_evidence: bool = True` kwarg per plan T2.2 spec, propagated to subprocess env when False |
| F-dom-1 | `packages/api/src/server/handlers/collections.ts:34-41` — dropped module-level singleton repo; default arg is fresh `createInMemoryCollectionsRepository()` per `createApp()` call |
| F-dom-2 | `packages/api/dogfood/runner.ts:115-122` — wrapped `server.close()` in awaitable `closeServer()` Promise; resolves on close callback |

Verification commands (all PASS):
- `pnpm --filter @usetheo/rag-api typecheck` — exit 0
- `pnpm --filter @usetheo/rag-api exec vitest run --config vitest.contract.config.ts` — 4/4
- `pnpm --filter @usetheo/rag-api exec vitest run --config vitest.dogfood.config.ts` — 6/6
- `python3 -m pytest .claude/skills/dogfood-run/tests/ .claude/skills/implement/tests/test_{cq,df}_gate.py` — 23/23
- `pnpm --filter @usetheo/rag-api dogfood-run` — `DOGFOOD_PASS` verdict + evidence file persisted at `2026-06-05-130105-unscoped/run.json`

The 11 MEDIUM, 13 LOW, 10 INFO findings remain as documented; they are accept-with-caveats material for the release PR body (MEDIUMs) or follow-up slice (LOWs/INFO). None of them block merge per cycle-review.md soft caps.

**Post-fix verdict: READY_TO_MERGE.**
