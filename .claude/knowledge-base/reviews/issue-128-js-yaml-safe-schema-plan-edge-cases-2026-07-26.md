# Edge Case Review — issue-128-js-yaml-safe-schema (implementation plan)

Date: 2026-07-26
Plan reviewed: `.claude/knowledge-base/plans/issue-128-js-yaml-safe-schema-plan.md` (v1.0, 6 tasks, 5 phases + Final Phase)
Tasks analyzed: 6 (T0.1, T1.1, T2.1, T3.1, T4.1, T4.2)
Cases found: 10 (EDGE: 3, NEGATIVE: 7 | MUST FIX: 4, SHOULD TEST: 3, DOCUMENT: 3)

> **Scope note.** This is the `/edge-case-plan` review of the **implementation** plan. It is a
> different artifact from `issue-128-js-yaml-safe-schema-edge-cases-2026-07-25.md`, which reviewed
> the *discovery* plan during `cycle-discover`.

> **Method.** Every finding below was checked against the working tree read-only (no file under
> `packages/` or `.github/` was modified). Three candidate findings were **discarded** after
> measurement and are listed under § Discarded, because a review that only reports hits is not
> honest about its own false-positive rate.

## MUST FIX

### EC-1: The oracle's JSON import form does not compile in this package
- **Affected task:** T0.1
- **Kind:** NEGATIVE (invalid module form → build failure)
- **Family:** Format
- **Scenario:** T0.1's `#### Pseudo-code` specifies `import baseline from './fixtures/okf-parse-baseline.json'`. Measured: `packages/core/package.json` declares `"type": "module"`, and `packages/core/tsconfig.contract.json` sets `"module": "nodenext"` + `"verbatimModuleSyntax": true`. Under `nodenext` in an ESM file, TypeScript requires a JSON import attribute (`with { type: 'json' }`); Node ESM requires the same at runtime. `resolveJsonModule: true` is present but does **not** waive the attribute. There are **zero** existing JSON imports under `packages/core/src` to copy the house form from.
- **Impact:** T0.1's DoD line `pnpm --filter @usetheo/rag typecheck` fails, blocking Phase 0 — the one task the plan says cannot be reordered. The implementer discovers this only after writing the fixture.
- **Suggested fix:** In T0.1 `#### Pseudo-code`, load the snapshot the way the house contract template already does — `JSON.parse(readFileSync(new URL('./fixtures/okf-parse-baseline.json', import.meta.url), 'utf8'))` — or, if a static import is preferred, write it as `import baseline from './fixtures/okf-parse-baseline.json' with { type: 'json' };`.

### EC-2: T4.2's "RED = not collected" is vacuous — `passWithNoTests: true` makes it exit 0
- **Affected task:** T4.2
- **Kind:** NEGATIVE (a guard that cannot fail)
- **Family:** State
- **Scenario:** T4.2 step 1 and its `#### TDD` block define the first RED as "not collected: the include glob is missing, so the run reports zero matching tests". Measured: `packages/core/vitest.contract.config.ts` sets `passWithNoTests: true`. A vitest run that collects nothing therefore exits **0**. The claimed RED is GREEN.
- **Impact:** The plan would record a mutation check that never fired — the exact vacuous-guard failure mode this whole slice exists to eliminate, reproduced inside the slice's own verification. It also silently weakens the Global DoD line "Every mutation check was executed and recorded".
- **Suggested fix:** Restate T4.2's first RED as a **collection** assertion, not an exit-code one: before the config edit, `pnpm --filter @usetheo/rag test -- --list` (or `vitest list`) must **not** contain `yaml-import-boundary.contract.test.ts`; after the edit it must. The plan already runs a collected-test-list diff at step 5 — promote it to be the RED.

### EC-3: `packages/api/dogfood/**` evades both the lint ban and the contract test
- **Affected task:** T4.1, T4.2
- **Kind:** NEGATIVE (unreachable enforcement)
- **Family:** Boundary
- **Scenario:** Measured directory listing of `packages/api/` returns `src/ tests/ scripts/ eval/ dogfood/`. `packages/api`'s lint script is `eslint 'src/**/*.ts' … && eslint -c ../../eslint.tests.config.ts 'tests/**/*.ts' …` — `dogfood/`, `scripts/` and `eval/` are never passed to eslint, and `packages/api/eslint.config.ts:21` globs only `src/**/*.ts`. T4.2's scan glob is `packages/*/{src,tests,scripts,eval}/**/*.ts`, which recovers `scripts/` and `eval/` (defense-in-depth working as designed) but **not** `dogfood/`. `packages/api/dogfood/` is an active, growing surface per `.claude/rules/cycle-dogfood-run.md`.
- **Impact:** A `js-yaml` import added under `packages/api/dogfood/` is caught by **neither** mechanism, while the Global DoD asserts "Exactly one `js-yaml` importer exists repo-wide … verified by the T4.2 contract test". The single uncovered directory is the same shape as the graphrag `tests/*` hole ADR D4 was written to avoid.
- **Suggested fix:** Add `dogfood` to T4.2's scan set — `packages/*/{src,tests,scripts,eval,dogfood}/**/*.ts` — and record in T4.1's Deep Dives that `packages/api/{scripts,eval,dogfood}` are lint-unreachable by that package's script, so the contract test is their only guard.

### EC-4: T4.2 depends on a `glob()` that does not exist in this package
- **Affected task:** T4.2
- **Kind:** NEGATIVE (missing dependency)
- **Family:** Resource
- **Scenario:** T4.2's `#### Pseudo-code` calls `glob('packages/*/{src,tests,scripts,eval}/**/*.ts', …)`. Measured: `packages/core` declares **no** glob library in `devDependencies` (no `globby`, no `fast-glob`), and the plan's `## Dependencies` section states "No new dependency is added by this plan." The named house template, `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:13`, enumerates with `readdirSync`/`statSync` recursion and `readFileSync` — no glob dependency at all.
- **Impact:** At implement time the parsimony ladder gets walked ad hoc under pressure, and the likely outcome is a new devDependency that contradicts the plan's own `## Dependencies` table and re-opens `/deps-audit`.
- **Suggested fix:** Replace `glob(...)` in T4.2's pseudo-code with the house `readdirSync` recursion (copy the walker at `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:89`), and state in `#### Deep Dives` that rung 2/4 of the parsimony ladder is already answered by `node:fs`.

## SHOULD TEST

### EC-5: The repo root is outside both enforcement mechanisms
- **Affected task:** T4.1, T4.2
- **Kind:** NEGATIVE
- **Suggested test:** `yaml_boundary_scan_covers_repo_root_ts_files()` — assert the scanned file set includes the root-level `*.ts` files (`eslint.config.ts`, `eslint.tests.config.ts`).
  - Measured basis: the root config's rules block globs only `packages/*/{src,eval,scripts}/**/*.ts`, so root-level `.ts` files match **no** `files:` block; and `pnpm -r lint` fans out to package scripts, so the root is never linted at all. T4.2 scans only `packages/*/…`.
  - Assert the *correct result at the boundary*: importer set equals exactly the facade across `packages/**` **and** the root. Alternatively — and equally acceptable — narrow the Global DoD wording from "repo-wide" to "under `packages/`", so the claim matches what is measured. Do one or the other; leaving the wording as-is is the only unacceptable option.

### EC-6: The T2.1 mutation check has a two-suite blast radius the plan does not predict
- **Affected task:** T2.1
- **Kind:** EDGE
- **Suggested test:** `okf_schema_mutation_reds_both_the_assertions_and_the_oracle()` — when `{ schema: JSON_SCHEMA }` is temporarily removed at `okf-frontmatter.ts:59`, assert that **four** things go RED: T2.1's merge-key case, T2.1's date case, and the T0.1 oracle entries `merge-key` and `date-like-timestamp`.
  - Rationale: T2.1 runs after T1.1, so the oracle is already committed and green. The plan's steps 2–3 predict only the two new cases failing. An implementer who sees the oracle fail during a T2.1 mutation may misattribute it to the 4.3.0 bump and halt the plan under `## Failure scenarios` row 3 — a false halt on the plan's most severe stop condition.
  - Record the expected 4-RED set in the T2.1 commit body alongside the mutation result.

### EC-7: The type-only-import claim in T4.1 is asserted, not measured
- **Affected task:** T4.1
- **Kind:** NEGATIVE
- **Suggested test:** Extend T4.1's step-5 mutation matrix with a fifth case — add `import type { Schema } from 'js-yaml';` to a scratch file under `packages/core/src/` and record whether `pnpm --filter @usetheo/rag lint` errors.
  - Rationale: T4.1's `#### Deep Dives` states "`@types/js-yaml` is a type-only import specifier and is not banned". The base ESLint `no-restricted-imports` rule **does** flag type-only imports; the `allowTypeImports` escape exists only on `@typescript-eslint/no-restricted-imports`. Today no file outside the facade imports those types, so nothing breaks — but the plan states the behavior as fact without measuring it, and the assertion is load-bearing for anyone who later needs `Schema` in a signature.
  - NEGATIVE assertion: record the *specific* rule id and message emitted (or the clean exit), rather than "it's fine".

## DOCUMENT

### EC-8: `packages/core/tests/**` is not typechecked, so T4.2's typecheck DoD proves nothing about the new file
- **Kind:** NEGATIVE
- **Accepted risk:** `packages/core/tsconfig.contract.json` includes only `src/**/*.ts`, `scripts/**/*.ts`, `eval/**/*.ts`; `packages/core/tsconfig.json` has `"files": []` and only references it. So `pnpm --filter @usetheo/rag typecheck` never sees `tests/contract/yaml-import-boundary.contract.test.ts`. (Note in passing: the docstring at `eslint.tests.config.ts:1-12` claims "Type safety of tests is covered by `typecheck` (tsc -p tsconfig.json includes tests/)" — measured stale, but a **pre-existing** repo defect and explicitly out of this slice's scope.) The new test is still linted by the `eslint.tests.config.ts` pass and executed by vitest, which is adequate for a file that imports no production symbol. Worth one line in T4.2's `#### Deep Dives` so the DoD is not read as stronger than it is.

### EC-9: `CHANGELOG.md` is contended with the concurrent v9-M0 run and is not in the pre-flight gate
- **Kind:** NEGATIVE
- **Accepted risk:** All six tasks append to `CHANGELOG.md` `[Unreleased]`, and the concurrent v9-M0 `/implement` run carries its own CHANGELOG obligation (Unbreakable Rule 6). T1.1's pre-flight gate guards only `packages/core/package.json` and `pnpm-lock.yaml`. A conflict here loses a changelog entry, not code, and is recoverable — but the mitigation is one word: add `CHANGELOG.md` to the `git status --porcelain` path list in T1.1's pre-flight gate.

### EC-10: Two `packages/core/tests/*.test.ts` files are already uncollected
- **Kind:** EDGE
- **Accepted risk:** `packages/core/tests/` contains `stage1-evidence.test.ts` and `stage2-evidence.test.ts` at its top level, while `vitest.contract.config.ts` `include` covers only `tests/unit/**/*.test.ts`. Those two files are collected by no config today. This is **pre-existing** and outside issue #128's scope, but T4.2 step 5 ("verify the collected-test list before and after") will surface it; the plan should expect it so the finding is logged as pre-existing per `## Final Phase § If Validation Fails` rather than absorbed into this slice.

## Discarded after measurement

Recorded so the review's own false-positive rate is visible (Unbreakable Rule 3).

| Candidate | Why discarded |
|---|---|
| `pnpm why js-yaml` will report >1 version and falsely halt T1.1 | Measured `pnpm-lock.yaml`: exactly one `js-yaml@4.2.0` entry; the other hit is `@types/js-yaml@4.0.9`, a different package. The gate is realistic. |
| The oracle JSON fixture under `src/` will leak into the published tarball and trip the new pack gate | Measured `packages/core` `files`: `['src/**/*.ts', …]` — a `.json` does not match `src/**/*.ts`, so it is never packed. No conflict with `test:pack`. |
| `packages/*/scripts/**` and `packages/*/eval/**` are unbanned by the root lint config | Measured `eslint.config.ts:15`: the rules block globs `packages/*/src/**/*.ts`, `packages/*/eval/**/*.ts` **and** `packages/*/scripts/**/*.ts`. Covered. (The plan's own evidence line cites only the first of the three globs — harmless, but the plan understates its coverage here.) |

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T0.1 | 0 | 1 | 1 | 0 | 0 |
| T1.1 | 0 | 1 | 0 | 0 | 1 |
| T2.1 | 1 | 0 | 0 | 1 | 0 |
| T3.1 | 0 | 0 | 0 | 0 | 0 |
| T4.1 | 0 | 2 | 1 | 2 | 0 |
| T4.2 | 2 | 3 | 3 | 1 | 2 |

**Coverage check:** every task touching an input boundary carries at least one EDGE and one NEGATIVE consideration. T3.1 is the one task with no new finding — its `#### Deep Dives` already enumerates five facade edge cases (empty string, `null` result, scalar result, malformed input, merge key) and its error posture is explicitly non-catching per `.claude/rules/error-handling.md § 2`; the EDGE and NEGATIVE lenses are both already satisfied in-plan.

**Verdict:** PLAN NEEDS ADJUSTMENT

Four MUST FIX items, all of them mechanical and none of them architectural — the plan's design (ADRs D1–D6), phase ordering, and the pre-bump oracle are sound and are not challenged by this review. Three of the four (EC-1, EC-2, EC-4) are cases where the plan's pseudo-code does not match measured repository configuration; the fourth (EC-3) is a real uncovered directory in the boundary the plan exists to close. All four are ≤3-line changes to the plan text.
