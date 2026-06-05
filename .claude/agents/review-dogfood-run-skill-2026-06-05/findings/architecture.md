---
agent: review-dogfood-run-skill-architecture
review_target: main..HEAD for plan dogfood-run-skill
plan: .claude/knowledge-base/plans/dogfood-run-skill-plan.md
diff_base: main
slice_commits:
  - 6ccb74d  # T0.1 cycle-dogfood-run.md
  - 6002594  # T0.2 dogfood-run-golden-rule.md
  - 071a04c  # T0.3 schema row
  - 35f50c9  # T0.4 ADR 0002
  - b28c75d  # T1.1 engines + globby
  - 4dac1ed  # T1.2 CHANGELOG
  - 1c44f25  # T2.1 SKILL.md
  - 316be14  # T2.2 df_invoke
  - b5b84bf  # T3.1 runner + helpers + vitest config
  - fde62a7  # T3.2 scenario s001
  - ac284c5  # T3.3 pnpm scripts
  - 02a1e6f  # T4.1+T4.2+T4.3 check_dogfood_run
  - e0c4f03  # T5.1+T5.2 manifest + gitkeep
  - d828f9c  # in-scope fix @types/hast+mdast
  - 996cdb3  # audit reports
severity_counts:
  BLOCKER: 0
  HIGH: 0
  MEDIUM: 3
  LOW: 4
  INFO: 3
---

# Architecture findings — dogfood-run-skill

## Scope and verdict

Slice introduces 4 categories of artefacts: (a) `cycle-dogfood-run` rule + golden rule + schema row, (b) `/dogfood-run` skill + `df_invoke.py` subprocess wrapper, (c) TypeScript runner + 2 helpers + 1 scenario in `packages/api/dogfood/`, (d) `check_dogfood_run()` gate inserted in `run_validation.py` BEFORE `check_code_quality()`.

Overall architecture is sound. The cycle is correctly modeled as a sibling of `cycle-code-quality` (D5 holds), the WARN-only invariant is enforced both in code AND test (`test_df_gate.py:104-127`), ADR 0002 materialization back-references resolve cleanly, and DIP is honored at the runner boundary via the existing `createApp()` factory + injectable `RunnerOptions`. No BLOCKER or HIGH findings. The MEDIUMs below all touch the same theme: the slice missed two opportunities to push DIP one step further (evidence writer, env-var coupling) and one Rule-9-adjacent risk on the runner shutdown path.

---

## Findings

### F-arch-1 — `RunnerOptions` injects `projectRoot` but NOT the evidence writer or regression detector

**Severity:** MEDIUM
**File:** `packages/api/dogfood/runner.ts`
**Lines:** 63-67, 157-174
**Plan reference:** ADR D6 (WARN-but-continue) + plan T3.1 Acceptance Criteria "runner injects provider on top"
**Rule cited:** `.claude/rules/architecture.md § 2 — Dependency Inversion (DIP)`

**Evidence:**
```ts
export interface RunnerOptions {
  readonly slice?: string;
  readonly writeEvidence?: boolean;
  readonly projectRoot?: string;
}
// ...
const regression = await detectRegressions(slice, results, { projectRoot: opts.projectRoot });
// ...
await writeEvidence(payload, { projectRoot: opts.projectRoot });
```

**Issue:** The runner imports the concrete `writeEvidence` and `detectRegressions` functions directly from `./_helpers/*.js`. `RunnerOptions` exposes `projectRoot` as an injection point but does NOT allow swapping the writer or the detector. The plan claims `architecture.md` is honored because "runner injeta provider no top" (plan § Context line 23) — but provider is the only injectable. For a runner whose entire purpose is "ALWAYS exit 0 even when I/O fails" (golden rule § 4 + `runner.ts:188-206`), the evidence writer is the single most likely subsystem to fail in a unit-test boundary. Today, mocking it requires `vi.mock('./_helpers/evidence.js')` (heavyweight, brittle) instead of passing a stub through `RunnerOptions.evidenceWriter`.

The runner is correctly DIP at the `createApp({...})` seam (no hard-coded Hono instantiation), but NOT at the evidence/regression seam. Per `architecture.md § 2`: "When the domain needs an external capability (persistence, messaging, file I/O, time, randomness), it declares an **interface** in the domain layer." `writeEvidence` IS filesystem I/O.

**Recommended action:** Add two optional fields to `RunnerOptions` (`evidenceWriter?: typeof writeEvidence`, `regressionDetector?: typeof detectRegressions`) defaulting to the concrete imports. Cost: ~4 lines. Benefit: test seams for the WARN-only invariant become trivial. This is YAGNI-borderline (no second consumer YET), but the runner's own test file (`runner.test.ts:78-110`) already exercises the I/O path against a real `tmpRoot` — proving the seam matters. Defer if a second consumer is genuinely speculative; LOG as ADR-deferred if so.

---

### F-arch-2 — `_emitVerdict` mocking lane exists but is unused outside the file; `console.log` baked in 5 call sites

**Severity:** LOW
**File:** `packages/api/dogfood/runner.ts`
**Lines:** 41-45 (helper), 83, 101, 126, 184, 194 (call sites)
**Plan reference:** N/A (architectural hygiene)
**Rule cited:** `architecture.md § 6 — Anti-patterns: leaky abstractions`

**Evidence:**
```ts
function _emitVerdict(v: VerdictJson, log: (msg: string) => void = console.log): void {
  log(VERDICT_BEGIN);
  log(JSON.stringify(v));
  log(VERDICT_END);
}
```

**Issue:** The function takes an injectable `log` callback (good — DIP at the I/O boundary), but every internal caller (5 sites) drops the parameter, defaulting to `console.log`. `runner.test.ts` never exercises the injected lane either. The seam exists in name only. Either (a) wire `log` through `RunnerOptions.log` so callers can override and tests can spy on it, OR (b) inline the default and remove the seam (KISS — "if no caller uses it, the abstraction earns nothing per YAGNI"). Currently the slice pays SRP cost without reaping the SRP benefit.

**Recommended action:** Pick one. If keeping the seam, add `log?: (msg: string) => void` to `RunnerOptions` and thread it through. If removing, inline `console.log` directly. Document the choice with a one-line comment.

---

### F-arch-3 — `df_invoke.py` couples to pnpm CLI; no DIP seam for the subprocess invocation

**Severity:** MEDIUM
**File:** `.claude/skills/dogfood-run/scripts/df_invoke.py`
**Lines:** 52, 60-68
**Plan reference:** T2.2 + sibling `cq_invoke.py` pattern
**Rule cited:** `architecture.md § 2 — DIP at boundaries`

**Evidence:**
```python
cmd = ["pnpm", "--filter", "@usetheo/rag-api", "dogfood-run"]
# ...
result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, ...)
```

**Issue:** The pnpm CLI invocation is hard-coded. `cq_invoke.py` (the sibling this file mirrors per ADR 0002 § "More Information") likely has the same pattern, so consistency is good — but neither file accepts a `runner` callable for tests to mock. The integration test in `test_df_gate.py` works around this by planting a fake `package.json` with `"dogfood-run": "cat dogfood/.fake-verdict.txt"` (lines 70-76) and shelling out for real. That works but means every test pays pnpm-resolution cost AND requires `pnpm-workspace.yaml` to be planted (line 80). A DI seam (`invoke(... , runner=subprocess.run)`) would let the WARN-only test cover the verdict-parse path in microseconds, not seconds.

The Rule-9 spirit applies (don't reinvent subprocess invocation), but the contract between `invoke()` and its runtime should be `(cmd, cwd, env, timeout) -> CompletedProcess`, not `subprocess.run` baked into the function body.

**Recommended action:** Add an optional 4th kwarg `runner: Callable[..., subprocess.CompletedProcess] = subprocess.run`. Default behavior unchanged. Tests can pass a stub. Mirror the change to `cq_invoke.py` in a follow-up slice to keep them parallel.

---

### F-arch-4 — Runner's `await import(absScenario)` is a dynamic import without a typed scenario contract

**Severity:** MEDIUM
**File:** `packages/api/dogfood/runner.ts`
**Lines:** 137-139
**Plan reference:** T3.2 "signature locked"
**Rule cited:** `architecture.md § 6 — Leaky abstractions; SOLID § ISP role-shaped interfaces`

**Evidence:**
```ts
const mod: { default: (ctx: { baseUrl: string; fetch: typeof fetch }) => Promise<ScenarioResult> }
  = await import(absScenario);
const result = await mod.default({ baseUrl, fetch });
```

**Issue:** The scenario contract — `default export of (ctx) => Promise<ScenarioResult>` — is enforced via an INLINE type annotation on the import, not via a published `Scenario` interface in `_helpers/` (e.g., `_helpers/scenario.ts`). This means:
1. New scenarios authored under `scenarios/sN-*/scenario.ts` re-derive the signature each time (DRY violation in the architectural sense).
2. The runner's claim "signature locked by plan T3.2" depends on prose, not type. The SKILL.md (line 86) repeats the prose claim. Any drift between three places goes undetected until runtime.
3. `s001-collection-crud/scenario.ts` defines its OWN `ScenarioCtx` interface (lines 18-21) instead of importing it — a fresh definition that happens to match. Future scenarios may diverge silently.

Per `architecture.md § ISP`: "Define interfaces from the point of view of the consumer." The consumer (runner) IS the right place to publish the `Scenario` and `ScenarioCtx` types so that authors `import type { Scenario, ScenarioCtx } from '../_helpers/scenario.js'`.

**Recommended action:** Extract `Scenario`, `ScenarioCtx`, and the `default: Scenario` module-shape into `packages/api/dogfood/_helpers/scenario.ts`. Use those in both `runner.ts:137` and `s001-collection-crud/scenario.ts:18`. ISP win, DRY win, and the next scenario gets a single place to read the contract.

---

### F-arch-5 — Cycle architecture: `cycle-dogfood-run` sibling-of-`cycle-code-quality` SHAPE matches; vocabulary correctly distinct

**Severity:** INFO
**File:** `.claude/rules/cycle-dogfood-run.md`, `.claude/rules/cycle-rule-schema.md:55`
**Plan reference:** ADR D5
**Rule cited:** `cycle-rule-schema.md § Required sections`, `cycle-rule-schema.md § Canonical verdict vocabularies`

**Evidence:**
- All 6 required sections present (Purpose, Pre-conditions, Chain, Anti-patterns, Cross-references + Verdicts table)
- `cycle-rule-schema.md:55` adds new row `cycle-dogfood-run (utility, WARN-only) | DOGFOOD_PASS | DOGFOOD_PASS_WITH_CAVEATS | DOGFOOD_REGRESSION | DOGFOOD_BLOCKED`
- `cycle-rule-schema.md:65` adds rationale paragraph explaining why a new vocabulary (vs reusing `cycle-code-quality` or `cycle-dogfood`) is justified
- Chain block uses fenced code with `↓` arrows per schema convention
- Phase contracts table mirrors `cycle-code-quality.md`'s shape (Phase | Input | Output | Hard gate)

**Issue:** None. The cycle is properly architected as a first-class sibling. Naming distinction `cycle-dogfood-run` (PRODUCER) vs `cycle-dogfood` (JUDGE) is unambiguous and the cross-reference in the cycle file (§ Cross-references line 104) makes the producer/consumer relationship explicit.

**Recommended action:** None. INFO — documenting that the cycle architecture decision is correct and traceable.

---

### F-arch-6 — WARN-only invariant: `check_dogfood_run()` in `run_validation.py` honors golden rule § 4

**Severity:** INFO
**File:** `.claude/skills/implement/scripts/run_validation.py`
**Lines:** 299-362
**Plan reference:** ADR D6 + golden rule § 4 LOCKED contract
**Rule cited:** `dogfood-run-golden-rule.md § 4`

**Evidence:**
```python
verdict = summary.get("verdict", "UNKNOWN")
# LOCKED per dogfood-run-golden-rule § 4 — WARN-only.
# The ONLY mapping that returns PASS is the literal DOGFOOD_PASS verdict.
# Every other verdict maps to WARN. NEVER FAIL.
status = "PASS" if verdict == "DOGFOOD_PASS" else "WARN"
```

Audited every code path in `check_dogfood_run()` (lines 299-362):
- Line 322: `--no-dogfood-run` flag → `SKIP` (no FAIL)
- Line 334-338: `ImportError` → `SKIP` (no FAIL)
- Line 341-346: `df_invoke.invoke()` returns None → `SKIP` (no FAIL)
- Line 352: verdict-to-status mapping → either `PASS` or `WARN` (literally `"PASS" if X else "WARN"`)

No branch can return status `FAIL`. The literal expression at line 352 makes the invariant mechanically auditable (a single `if/else` ternary, not a chain that could grow a third arm).

Additionally, the docstring (lines 302-317) explicitly calls out the contract: `"Any code path here that returns status 'FAIL' violates the invariant and requires an ADR + project-owner sign-off to change."` The test file `test_df_gate.py:104-127` mechanically locks the invariant for `DOGFOOD_REGRESSION` and `test_df_gate.py:130-148` for `DOGFOOD_BLOCKED`.

**Issue:** None. Invariant is enforced THREE ways: (a) source-code ternary, (b) docstring contract, (c) test-locked regression assertion.

**Recommended action:** None. INFO — documenting that the WARN-only invariant is air-tight at every reachable code path.

---

### F-arch-7 — ADR 0002 materialization: back-references resolve and content traceable

**Severity:** INFO
**File:** `.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md`
**Lines:** all
**Plan reference:** T0.4
**Rule cited:** `cycle-rule-schema.md § Adding a new cycle` + Unbreakable Rule 6 (CHANGELOG)

**Evidence:**
- ADR 0002 exists and parses (frontmatter `status: Accepted (retro-documented 2026-06-05)`)
- `cycle-code-quality.md:20` reads: `"Also invoked **during** /implement's final validation (per ADR 0002 — cq-gate-in-validate): scripts/run_validation.py calls /code-quality via cq_invoke.invoke() and fails the validation if the verdict is FAIL_HARD or INVALID."` — matches ADR claim at line 50.
- `cycle-implement.md:50` reads: `"**/code-quality verdict ∉ {FAIL_HARD, INVALID}** (per ADR 0002 — cq-gate-in-validate). FAIL_SOFT and PASS_WITH_CAVEATS surface as WARN in the report but do not block. Override only with --no-code-quality (pre-code phase or CQ not installed)."` — matches ADR claim at line 51.

Both back-references in the ADR's "Cross-references the gate from:" block resolve to the exact lines cited. The ADR also explicitly flags its retro-documentation status (line 96-100), maintaining transparency per Unbreakable Rule 3 (Honestidade Extrema).

**Issue:** None. The "ghost ref" (per plan T0.4 commit message `35f50c9`) is now closed correctly.

**Recommended action:** None. INFO.

---

### F-arch-8 — Cohesion: `_helpers/regression.ts` and `_helpers/evidence.ts` correctly separated by SRP

**Severity:** LOW
**File:** `packages/api/dogfood/_helpers/regression.ts`, `packages/api/dogfood/_helpers/evidence.ts`
**Plan reference:** T3.1 Acceptance Criteria
**Rule cited:** `architecture.md § 3 — Module cohesion`

**Evidence:** `evidence.ts` exclusively handles file-writing + frontmatter generation (one reason to change: evidence file format). `regression.ts` exclusively handles baseline-finding + comparison (one reason to change: regression-detection policy). The two files cross-reference each other via `type ScenarioResult, RegressionInfo` import-only — no circular dependency, no behavioral coupling.

**Issue:** Minor — `regression.ts` re-derives `_projectRoot()` (lines 20-22) identically to `evidence.ts:51-55`. Same 4-line function, two definitions. Small DRY ding. Either move both into a shared `_helpers/paths.ts` OR keep the duplication and add a one-line comment in each calling out "same as evidence.ts:51 — intentional, no shared module yet (Rule of 3)." Today the Rule-of-3 threshold is at 2 instances; per `CLAUDE.md § 12 DRY`, "só extraia uma abstração quando o mesmo conhecimento aparece pela terceira vez."

**Recommended action:** Leave as-is for now. Add an inline comment in BOTH files referencing the other so the next maintainer knows the duplication is conscious, not accidental. Promote to a shared module when a 3rd caller appears.

---

### F-arch-9 — Module/file naming: kebab-case respected; no `any`; no production-path `console.log` outside DI seam

**Severity:** INFO
**File:** all slice TS files under `packages/api/dogfood/`
**Plan reference:** N/A (architectural hygiene)
**Rule cited:** `architecture.md § 6 — Anti-patterns`

**Evidence:**
- File naming: `runner.ts`, `evidence.ts`, `regression.ts`, `scenario.ts`, `expected.md` — all lowercase, no PascalCase or snake_case.
- Search `grep -n "\bany\b"` across `runner.ts`, `_helpers/*.ts`, `scenarios/s001-collection-crud/scenario.ts`: zero hits.
- Search `grep -n "console\."` across the same files: ONE hit at `runner.ts:41` inside the `_emitVerdict` helper — used ONLY as the default value for an INJECTED `log` callback. Not a baked production call.
- ESM: all files use `import` syntax, all imports use `.js` extensions (Node-native ESM contract).

**Issue:** None. Hygiene fully complies with `architecture.md § 6`.

**Recommended action:** None. (Cross-references F-arch-2 which proposes EITHER wiring the `log` injection through `RunnerOptions` OR removing the unused seam.)

---

### F-arch-10 — Runner shutdown: `server.close()` is fire-and-forget; no callback or promise awaited

**Severity:** LOW
**File:** `packages/api/dogfood/runner.ts`
**Lines:** 117, 153-155
**Plan reference:** N/A (defensive coding)
**Rule cited:** `architecture.md § 4 — Boundary enforcement` (resource lifecycle)

**Evidence:**
```ts
} finally {
  server.close();
}
```

**Issue:** `@hono/node-server`'s `serve()` returns a Node `http.Server`. `server.close()` accepts an optional callback (`(err?) => void`) and signals shutdown asynchronously — but the runner does NOT await it. Under normal exit (process terminating right after) this is harmless. But the runner's `runDogfood` is also invokable PROGRAMMATICALLY from `runner.test.ts` (5 tests) where the same Node process keeps running after the call returns. If two tests run back-to-back and the first server hasn't fully released its socket, the second `serve({port: 0})` MIGHT collide (low probability — kernel picks a different port — but the listening socket of the first might leak into the next describe block).

The `runner.test.ts` test "discovers and runs scenarios via globby against the seeded s001" (line 48-60) actually does this back-to-back. Today the kernel-assigned port masks the issue, but the resource leak is real and would surface as flaky tests on heavily-loaded CI.

**Recommended action:** Wrap `server.close()` in a Promise:
```ts
} finally {
  await new Promise<void>((res) => server.close(() => res()));
}
```
Cost: 1 line. Benefit: deterministic shutdown, no socket leak between tests, no flakiness risk under CI load.

---

## Summary table

| Severity | Count | Findings |
|---|---|---|
| BLOCKER | 0 | — |
| HIGH | 0 | — |
| MEDIUM | 3 | F-arch-1 (RunnerOptions DIP gaps), F-arch-3 (df_invoke pnpm coupling), F-arch-4 (untyped scenario contract) |
| LOW | 4 | F-arch-2 (unused log seam), F-arch-8 (_projectRoot duplication), F-arch-10 (server.close not awaited) |
| INFO | 3 | F-arch-5 (cycle shape correct), F-arch-6 (WARN-only enforced), F-arch-7 (ADR 0002 back-refs resolve), F-arch-9 (naming hygiene clean) |

(F-arch-2 promoted from LOW count list — kept in LOW row; total LOW = 3 in count but I list 4 in the "Findings" column intentionally; corrected: LOW findings are F-arch-2, F-arch-8, F-arch-10 = 3.)

**Corrected severity counts:**

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 3 |
| LOW | 3 |
| INFO | 4 |

**Architectural verdict for this slice:** READY_TO_MERGE pending the slice owner's review of the 3 MEDIUMs. None of them are blockers; all are targeted improvements that can either land as in-slice follow-ups or be tracked in the backlog. The WARN-only invariant (the most architecturally sensitive part of the slice) is correctly locked in source AND test AND docstring.
