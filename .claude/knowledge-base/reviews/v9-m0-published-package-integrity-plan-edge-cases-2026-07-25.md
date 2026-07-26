# Edge Case Review — v9-m0-published-package-integrity (implementation plan v1.0)

Date: 2026-07-25
Plan: `.claude/knowledge-base/plans/v9-m0-published-package-integrity-plan.md`
Tasks analyzed: 10 (T0.1, T0.2, T1.1, T1.2, T1.3, T2.1, T2.2, T3.1, T3.2, T4.1)
Cases found: 12 (EDGE: 5, NEGATIVE: 7 | MUST FIX: 4, SHOULD TEST: 5, DOCUMENT: 3)

> Scope note: this report reviews the **implementation** plan. The earlier report at
> `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-edge-cases-2026-07-25.md`
> reviews the *discovery* plan and is a different artifact.

Every finding below was verified against the tree at `ed5faac` — no speculative scenarios.

---

## MUST FIX

### EC-1: `@usetheo/rag` publishes only `.ts` source, so the SDK's proposed **value** re-export cannot resolve at runtime

- **Affected task:** T1.1 (and ADR D2, which T1.1 executes)
- **Kind:** NEGATIVE (the remedy itself fails at the boundary it is meant to fix)
- **Family:** Format / Boundary
- **Scenario:** `packages/core/package.json:128-133` publishes `files: ["src/**/*.ts", …]` — **no `dist`** — and every `exports` entry's `default` condition points at a `.ts` file (`"./contract/connector": { "default": "./src/contract/connector/index.ts" }`). Node's type-stripping is disabled inside `node_modules`, and the repo's floor is `node >= 22.19.0` (root `package.json` `engines`). Today this is invisible because **every** `@usetheo/rag` reference in the SDK is `import type` — erased at emit, so `dist/index.js` never names the package. T1.1 adds the first **value** re-export: the SDK's emitted `dist/index.js` will contain `export { CONNECTOR_PROVIDERS } from '@usetheo/rag/contract/connector'`, which a plain Node consumer cannot load. BND-1 is not fixed — it is relocated from `mcp` to `sdk`.
- **Impact:** the milestone's headline fix does not work. T3.1's SDK tier-2 assertion (`import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk'`) fails, which is the gate working correctly — but the plan would have to be re-planned mid-implementation, which `.claude/rules/cycle-plan.md § Anti-patterns` forbids.
- **Suggested fix:** keep the **type** re-export from core (erased, correct) and declare the runtime array **locally** in the SDK as `export const CONNECTOR_PROVIDERS = [...] as const satisfies readonly ConnectorProvider[];` — nango's free-floating tuple assertion for two surfaces that cannot import each other at runtime (Blueprint §"Coverage Corner 4 — Techniques" D; `.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:55`, `:60`). Drift becomes a compile error, not a duplication. ADR D2 must record this correction; `@usetheo/rag` still moves to the SDK's `dependencies` (E5 is a *type* break, and the type resolution genuinely needs the declaration).

### EC-2: five shipped core sources bare-import types backed only by `@types/*` **devDependencies** — the T0.1 linter will fire on them, and they are real consumer breaks

- **Affected task:** T0.1 (classifier), T1.3 (manifest hygiene)
- **Kind:** NEGATIVE (undeclared type dependency in a source-shipping package)
- **Family:** Input / Format
- **Scenario:** `packages/core/src/domain/loaders/rehype-html-loader.ts:1` and `packages/core/src/domain/elements/html-extractor.ts:11` import from `'hast'`; `remark-md-loader.ts:1` and `markdown-extractor.ts:13` from `'mdast'`; `csv-loader.ts:7` from `'papaparse'`. None of `hast`/`mdast` is any dependency block — their types come from `@types/hast` / `@types/mdast`, which sit in **devDependencies**. As specified, T0.1's classifier resolves the specifier `hast` against the manifest, finds nothing, and reports `MissingTypes`. The plan's T0.1 acceptance criterion predicts **exactly four** findings; the real run will produce more, and T1.3's exit-0 criterion becomes unreachable.
- **Impact:** two compounding failures — (a) the plan's stated RED baseline is wrong, so "the gate went green" cannot be measured against it; (b) because core ships source, a consumer typechecking our `.ts` files genuinely fails to resolve `hast`/`mdast` — this is E5's defect class inside core itself, currently unrecorded.
- **Suggested fix:** in T0.1's `classify()`, treat `@types/X` in any dependency block as satisfying a **type-only** import of `X`; and in T1.3, move `@types/hast` + `@types/mdast` from `devDependencies` to `dependencies` of `packages/core` (they are required for a consumer to typecheck the shipped source). Update T0.1's acceptance criterion to state the measured baseline count rather than "four".

### EC-3: the pack smoke's MCP tier-1 assertion boots a stdio server and hangs

- **Affected task:** T3.1
- **Kind:** NEGATIVE (the test harness deadlocks instead of asserting)
- **Family:** Resource / Timing
- **Scenario:** `packages/mcp/src/index.ts` is a shebang entrypoint whose top level calls `main()` unconditionally (`:20`, `:46`) — no `import.meta`-vs-`argv` guard. `packages/mcp/package.json` sets both `main` and `bin` to `./dist/index.js`. T3.1's tier-1 scenario is `import '@usetheo/rag-mcp'`, which therefore constructs a `StdioServerTransport` and awaits `server.connect(...)`, holding stdin open. The `node -e` child never exits.
- **Impact:** the secondary gate hangs in CI until the job timeout, and a timeout is not a legible failure — it is indistinguishable from an infrastructure problem, which is precisely the "gate that cannot report honestly" anti-pattern the blueprint's counter-example documents.
- **Suggested fix:** make MCP tier-1 `import '@usetheo/rag-mcp/server'` (the non-booting subpath already declared in the manifest `exports`) and make tier-2 spawn the `bin` with `--transport stdio`, assert the `[theo-rag-mcp] connected over stdio` line appears on **stderr** within a bounded timeout, then kill the child. Add an explicit per-scenario timeout to the runner so no scenario can hang unbounded.

### EC-4: T3.1's core scenarios cannot pass by design — a bare `node -e "import '@usetheo/rag'"` loads a `.ts` file

- **Affected task:** T3.1
- **Kind:** NEGATIVE (the assertion is unsatisfiable for this package's shape)
- **Family:** Format
- **Scenario:** same root cause as EC-1. The plan's core tier-1 (`import '@usetheo/rag'`) and tier-2 (`import '@usetheo/rag/contract/connector'`) scenarios run under plain `node`, which resolves to `./src/index.ts` inside `node_modules` and refuses it.
- **Impact:** the packaging gate is permanently red for one third of its scope, which forces either a bogus allowlist or the deletion of the core scenarios — both of which hollow out the gate.
- **Suggested fix:** for `@usetheo/rag` only, replace the two `node -e` scenarios with a **TypeScript consumer** assertion — a fixture `.ts` file importing both the root and the deep subpath, compiled with `tsc --strict --moduleResolution nodenext` (zero diagnostics) and executed under `tsx`. Record in T3.1's Deep Dives that a source-shipping package's consumer contract is a *typecheck*, not a bare Node import; the SDK and MCP scenarios stay as plain Node because both ship compiled `dist`.

---

## SHOULD TEST

### EC-5: `export … from '<bare-specifier>'` is a runtime dependency the linter's import-only walk misses

- **Affected task:** T0.1
- **Kind:** NEGATIVE
- **Suggested test:** `test_classifies_a_re_export_from_a_devDependency_as_DevOnly()` — fixture source `export { x } from 'lodash'` with `lodash` only in devDependencies; assert one issue with `kind === 'DevOnly'` and `typeOnly === false`. A re-export declaration carrying a module specifier emits a real runtime import; walking only `ImportDeclaration` nodes (as the reference does at `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:150`) misses it. Companion: `test_classifies_export_type_from_as_type_only()`.

### EC-6: the loader's default `importer` uses a **variable** specifier, blinding the linter's dynamic-import scan

- **Affected task:** T0.1, T1.3
- **Kind:** NEGATIVE
- **Suggested test:** `test_treats_the_first_string_literal_argument_of_loadOptionalModule_as_a_specifier()` — fixture source `await loadOptionalModule('nowhere', 'cap')`; assert `kind === 'Missing'`. T1.3's `loadOptionalModule` centralises every dynamic import behind `import(s)` where `s` is a parameter, so T0.1's literal-only `await import('…')` scan sees nothing at any call site. `openai` happens to be declared as a peer, so no defect is missed today — but the blind spot is exactly where every future optional provider will live.

### EC-7: an `ERR_MODULE_NOT_FOUND` raised by a **transitive** dependency of `openai` is misattributed to `openai`

- **Affected task:** T1.3
- **Kind:** NEGATIVE
- **Suggested test:** `test_loader_rethrows_when_module_not_found_names_a_different_specifier()` — importer rejects with an `ERR_MODULE_NOT_FOUND` whose message names `'some-transitive-dep'`; assert the original error propagates unwrapped and that `OptionalDependencyMissingError` is **not** raised. The plan's `isModuleNotFound(e, specifier)` already implies this discrimination; without the test it is an unasserted intention, and misattribution sends the operator to install a package that is already installed.

### EC-8: adding two enum members may break an existing hard-coded count assertion or an exhaustive `switch`

- **Affected task:** T2.1
- **Kind:** EDGE (the enum at its new upper bound)
- **Suggested test:** before editing, grep the tree for assertions on `CONNECTOR_PROVIDERS.length` and for `switch` statements over `ConnectorProvider`; then add `test_connector_provider_switches_are_exhaustive_after_the_two_new_members()` asserting `pnpm -r typecheck` is green. A widened union turns any exhaustive `switch` without a `default` into a compile error and any `toHaveLength(12)` into a red test — both are the gate working, but they must be discovered by the task rather than by CI.

### EC-9: the SDK's `connect()` discriminated union gains two arms whose body shape is asserted only by the plan's prose

- **Affected task:** T2.1
- **Kind:** EDGE (a valid but previously unreachable request shape)
- **Suggested test:** `test_sdk_connect_accepts_the_confluence_arm_and_targets_the_right_path()` — build the params for `provider: 'confluence'` and assert the resource issues `POST /v1/connectors/confluence/connect` with the refresh-axis body. The plan derives the arm's shape from a **comment** at `packages/api/src/server/handlers/connectors.ts:566-569`; a test binds it to the route instead of to the comment.

---

## DOCUMENT

### EC-10: `npm install` inside the scratch directory is deliberate and does not contradict ADR D6

- **Kind:** EDGE
- **Accepted risk:** T3.1's pseudo-code installs the tarballs with `npm install --no-save` while D6 mandates pnpm. The measured defect (E2) was `npm **pack**` failing to rewrite the workspace protocol — not `npm install`. Installing with npm is the higher-fidelity consumer simulation (most consumers use npm) and is the stricter test. Record the distinction in T3.1's Deep Dives so a future reader does not "fix" it into a D6 violation, and so the D6 contract test (which scans *manifest scripts*, not the smoke script) is not widened by mistake.

### EC-11: `peerDependenciesMeta.optional` changes install-time ergonomics for existing users of `optionalDependencies`

- **Kind:** EDGE
- **Accepted risk:** an existing consumer who relied on `pnpm install` silently pulling `openai` via `optionalDependencies` will stop receiving it and must add it explicitly. E1 measured 404 on the registry for all three packages, so the set of affected consumers is almost certainly empty. Already captured as **Q4** in the plan's Unresolved Questions and as a `Drawbacks & Risks` row; no plan change needed beyond the CHANGELOG entry under `§ Changed`, which T1.3's DoD already requires.

### EC-12: the linter cannot see a dependency reached only through a bundler alias or a `tsconfig` path mapping

- **Kind:** NEGATIVE
- **Accepted risk:** if a future `tsconfig` `paths` entry maps a bare specifier to a local file, the linter reports a false `Missing`. No such mapping exists today in any of the three publishable packages. The fix (teaching the linter to read `paths`) is more complex than the damage, and the false positive is loud rather than silent — a red gate naming a specifier is trivially diagnosed. Revisit only if a `paths` mapping is introduced.

---

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T0.1 | 0 | 3 | 1 (EC-2) | 2 (EC-5, EC-6) | 1 (EC-12) |
| T0.2 | 0 | 0 | 0 | 0 | 0 |
| T1.1 | 0 | 1 | 1 (EC-1) | 0 | 0 |
| T1.2 | 0 | 0 | 0 | 0 | 0 |
| T1.3 | 1 | 2 | 0 (shares EC-2) | 2 (EC-6, EC-7) | 1 (EC-11) |
| T2.1 | 2 | 0 | 0 | 2 (EC-8, EC-9) | 0 |
| T2.2 | 0 | 0 | 0 | 0 | 0 |
| T3.1 | 1 | 2 | 2 (EC-3, EC-4) | 0 | 1 (EC-10) |
| T3.2 | 0 | 0 | 0 | 0 | 0 |
| T4.1 | 0 | 0 | 0 | 0 | 0 |

**Coverage check:** every task touching an input boundary has at least one EDGE and one NEGATIVE case considered. T0.2, T1.2, T2.2, T3.2 and T4.1 touch no runtime input boundary — they edit static configuration, a barrel re-export, pure set comparisons, manifest scripts and documentation respectively; their existing negative-case tests (no `continue-on-error`, no duplicate export names, the parity-helper failure test, the derived-package-list test, and the superseded-draft assertion) already cover the only failure modes available to them.

**Root-cause note:** EC-1, EC-2 and EC-4 are three faces of **one** unrecorded property — `@usetheo/rag` is a **source-shipping** package, so its consumer contract is a *typecheck*, not a Node import, and every bare specifier in its shipped `src/` (including type-only ones) is part of its public dependency surface. The plan's Baseline Context notes the source-shipping fact but does not propagate it into D2 or into T3.1's scenario design. Absorbing the four MUST FIX items amounts to propagating it consistently.

**Verdict:** PLAN NEEDS ADJUSTMENT — 4 MUST FIX items, all mechanical, none requiring a change of strategy. The gates the plan builds are the very things that surfaced EC-1/EC-3/EC-4 at review time rather than at first publish, which is evidence the milestone's thesis is correct.
