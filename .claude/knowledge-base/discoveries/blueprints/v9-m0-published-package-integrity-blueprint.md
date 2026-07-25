# Blueprint: Published-package integrity — proving the artifact that leaves the workspace still works

> **Version 1.0** — This blueprint synthesizes how nine mature TypeScript packages (nango, inngest-js, openai-node, anthropic-sdk, stripe-node, bullmq, mcp-typescript-sdk, composio, pg-boss) guarantee that the tarball they publish installs, imports and typechecks — and how they express optional dependencies and single-source-of-truth registries so those contracts cannot silently rot. It answers 8 research questions against cloned sources, and adds six first-hand experiments run against theo-rag itself. Its headline: the cheapest gate in the corpus (a ~300-line static AST check) catches **all three** of M0's target defects **plus one the audit never recorded**, without publishing anything.

**Slug:** `v9-m0-published-package-integrity`
**Source plan:** `.claude/knowledge-base/discoveries/plans/v9-m0-published-package-integrity-plan.md` (v1.1)
**Owner:** cycle-auto-plan (Phase D of `/auto-plan M0 --roadmap ROADMAP-v9.md`)
**Generated:** 2026-07-25 via `/discover-execute`
**Confidence verdict:** **SHIPPABLE — 94.3/100** (`/discover-confidence`, 2026-07-25; 0 hard caps; 79/79 citations verified; 4/4 corners; 10/10 sections; 6 ADRs). Report: `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-confidence-2026-07-25.md`

## Context

`ROADMAP-v9.md § M0` groups four audit findings — BND-1 (high), BND-10 (low, root cause), SIS-3 (medium), DEL-17 (medium) — under one milestone because they share a single root cause: **the repository has no mechanism that observes the artifact it publishes.** `.github/workflows/ci.yml:49-56` runs `pnpm -r typecheck`, `pnpm -r test` and `pnpm -r build`; all three resolve modules through the pnpm workspace, so none of them can see a dependency that is declared in the wrong block. `.github/workflows/publish.yml` publishes a **Docker image only** — there is no npm-publish job anywhere in the repo.

All four findings were re-verified first-hand before this investigation began, and six experiments were run to convert the audit's static reasoning into measured fact. Those experiments are reported in § Measured baseline below, because two of them **change what M0 may honestly claim** and one of them **found a defect the audit did not record**.

Project rules constraining what may be borrowed: `.claude/rules/architecture.md § 2` (the domain must not import a concrete SDK directly; the composition root wires concretes), `.claude/rules/testing.md § 4.1` (edge vs negative cases), `.claude/rules/error-handling.md § 2` (typed errors, not bare throws), and `.claude/rules/parsimony-ladder.md § Never on the chopping block` (no remedy may be bought by deleting a test or a validation).

## Objective

Let `/to-plan` decide, on peer evidence rather than preference, **which packaging gate, which optional-dependency expression, and which registry shape M0 should adopt** — and which attractive-looking techniques to reject as inapplicable to a package that ships TypeScript source.

---

## Measured baseline (experiments run against theo-rag, 2026-07-25)

Reproducible; no claim below is inferred.

| # | Experiment | Result |
|---|---|---|
| E1 | `npm view @usetheo/rag@ / @usetheo/rag-sdk / @usetheo/rag-mcp` | **404 for all three.** Nothing is published. `packages/api` is `private: true`. |
| E2 | `npm pack` in `packages/mcp`, then `npm install <tarball>` | `npm error code EUNSUPPORTEDPROTOCOL` / `Unsupported URL Type "workspace:": workspace:*` — the tarball manifest keeps `"@usetheo/rag-sdk": "workspace:*"`. **Install fails at resolution, before any import.** |
| E3 | Control: `pnpm pack` in `packages/mcp` | Manifest rewritten to `"@usetheo/rag-sdk": "0.0.0-rc.0"`. pnpm performs the workspace→semver rewrite; npm does not. |
| E4 | Install the pnpm-packed tarball in a clean dir + `await import('./package/dist/tools.js')` | `Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@usetheo/rag'` — **BND-1 reproduced end-to-end.** |
| E5 | Consumer with only `@usetheo/rag-sdk` installed, `tsc --strict --moduleResolution nodenext` | **10 × `error TS2307`** across 8 declaration files (`dist/types.d.ts`, `dist/resources/{answers,chunks,collections,connectors,documents,elements,webhooks}.d.ts`) — `Cannot find module '@usetheo/rag/contract/*'`. |
| E6 | Apply inngest's `DevOnly` rule (below) to all three publishable packages | `@usetheo/rag` → `openai` VALUE-imported from `optionalDependencies` ×3; `@usetheo/rag-sdk` → `@usetheo/rag` type-only from `devDependencies` ×7; `@usetheo/rag-mcp` → `@usetheo/rag` VALUE from `devDependencies` ×1. **One check, all three defects.** |

Three consequences that `/to-plan` must absorb:

1. **E1 corrects the roadmap's framing.** `ROADMAP-v9.md § M0` states that anyone installing `@usetheo/rag-mcp` from the registry dies with `ERR_MODULE_NOT_FOUND`. Nobody can install it at all. BND-1 is **latent-at-publish, certain-on-publish** — priority unchanged, wording overstated (Unbreakable Rule 3).
2. **E2 invalidates M0's DoD as literally written.** The DoD says "`npm pack` … seguido de instalação limpa". Executed literally it fails for the *wrong reason* and masks BND-1. The gate must use `pnpm pack` / `pnpm publish`.
3. **E5 is a defect the audit did not record.** `packages/sdk/package.json` declares `dependencies: {}` while 10 emitted `.d.ts` files type-import 8 `@usetheo/rag/contract/*` subpaths. `@usetheo/rag-sdk` is runtime-clean (`import type` is erased — `dist/index.js` contains zero `@usetheo/rag` imports) but **type-broken for every TypeScript consumer**. BND-1 has a twin one package over. M0's scope should absorb it: the same fix (`@usetheo/rag` → `dependencies` of the SDK) closes it, and the same gate catches it.

Also corrected: M0's DoD says "os 4 pacotes". Only **three** are publishable — `@usetheo/rag`, `@usetheo/rag-sdk`, `@usetheo/rag-mcp`. `@usetheo/rag-api` is `private: true`.

---

## Coverage Corner 1 — Integration Tests

Answers Q7 (contract tests that bind two surfaces) and Q8 (smoke tests against the *installed* artifact).

### nango — the only true installed-artifact smoke in the corpus

The `verify` job at `.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:136` is the strongest gate found. Its isolation is the point: the job runs `actions/setup-node@v4` (`.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:148`) and **never checks out the repository** — no source tree, no workspace `node_modules`, no hoisting. An upstream job publishes the real packages to the GitHub npm registry under a commit-derived version (`.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:107-112`, CLI at `:135`).

It then installs the pinned artifact and — decisively — **runs it**:

```
npm install -g nango@npm:@nangohq/cli@0.0.1-$GIT_HASH      # :161
[ "$VERSION_OUTPUT" = "$EXPECTED_VERSION" ] || { ...; exit 1; }   # :164
npx nango init nango-integrations --debug --copy           # :168
npm i -ED nango@npm:@nangohq/cli@0.0.1-$GIT_HASH && npm i  # :172-173
npx nango compile --debug                                  # :176
```

The two-tier assertion is the transferable design: `nango version` (`:162`) boots the entry module graph, and `nango compile` (`:176`) drives a deep, lazily-imported subtree that a `--version` check would never reach. **Verdict: this gate would catch BND-1.** A global install materialises only what `dependencies` declares, and with no checkout there is nothing upstream to accidentally satisfy the missing specifier.

### anthropic-sdk / openai-node — a real import smoke with a documented blind spot

Both run an import smoke at the end of every build (and `scripts/lint` invokes `scripts/build`, `.claude/knowledge-base/references/anthropic-sdk/scripts/lint:14`):

- `.claude/knowledge-base/references/anthropic-sdk/scripts/build:49` — `(cd dist && node -e 'require("@anthropic-ai/sdk")')`
- `.claude/knowledge-base/references/anthropic-sdk/scripts/build:50` — the ESM variant
- `.claude/knowledge-base/references/openai-node/scripts/build:37` and `:38` — byte-equivalent for `openai`

Stated intent at `.claude/knowledge-base/references/anthropic-sdk/scripts/build:47`: "make sure that nothing crashes when we require the output CJS or import the output ESM".

**Verdict: would NOT reliably catch BND-1.** The isolation is `cd dist`, which is inside the repo; Node's resolution walks up to `<repo>/node_modules`, which holds every devDependency. The generated manifest *is* faithful (`.claude/knowledge-base/references/anthropic-sdk/scripts/utils/make-dist-package-json.cjs:16` deletes `devDependencies`), but the smoke does not run against a tree installed from it. Flagged by the researcher as reasoned from Node's documented algorithm plus the verified cwd, not executed — the clones carry no `node_modules`.

### anthropic-sdk / openai-node — publishing discipline worth copying verbatim

```
"prepublishOnly": "echo 'to publish, run yarn build && (cd dist; yarn publish)' && exit 1"
```
— `.claude/knowledge-base/references/anthropic-sdk/package.json:22` (openai-node identical at `.claude/knowledge-base/references/openai-node/package.json:22`)

It **unconditionally exits 1**, making "publish from the repo root" mechanically impossible rather than merely discouraged. The companion `prepare` script (`.claude/knowledge-base/references/anthropic-sdk/package.json:24`) fires only when the package is being installed as a dependency (`.claude/knowledge-base/references/anthropic-sdk/scripts/utils/check-is-in-git-install.sh:3-9`) and swaps `dist/*` to the package root (`.claude/knowledge-base/references/anthropic-sdk/scripts/utils/git-swap.sh:7`, `:10`) so a git install and an npm install produce a byte-identical layout.

### inngest-js — tarball into a separate project, typecheck only

`"test:composite": "pnpm run local:pack && (cd test/composite_project && npm i ../../inngest.tgz && npm run test)"` — `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:24`; the consumer declares `"inngest": "file:../../inngest.tgz"` (`.claude/knowledge-base/references/inngest-js/packages/inngest/test/composite_project/package.json:16`) and its `test` is `tsc --build --force` (`:7`). Isolation is genuine, but the README is explicit: *"This code is only built and is never run, so don't worry about it actually working"* (`.claude/knowledge-base/references/inngest-js/packages/inngest/test/composite_project/README.md:34`). **Verdict: catches the E5 class (type resolution), not the E4 class (runtime).**

### composio — install tests that cannot cover this defect class, and one that proves nothing

`.claude/knowledge-base/references/composio/.github/workflows/cli.install-health-check.yml` is an hourly canary that resolves the newest *published* GitHub release (`:30-32`) and installs it pinned (`:47`), asserting `composio --version` (`:55`). The artifact is a **bun-compiled single binary**, so no `node_modules` resolution exists at runtime. **Verdict: N/A for this defect class** — but its comment at `:40-43` is the single most valuable prose in the corpus: the previous canary used the asset-aware installer, which "silently falls back to the previous good release, so it would stay green even when the newest release is broken". A documented case of a smoke test passing while the thing it guarded was broken.

Counter-example to avoid: the job named "Test npm installation" at `.claude/knowledge-base/references/composio/.github/workflows/cli.test-installation.yml:457` installs nothing. Its own comment admits it (`:461-462`) and the body runs only `npm --version` (`:465`), yet the summary reports "✅ npm Fallback Tests: PASSED" (`:609-611`). **Reason from what a gate executes, never from its name.**

### Contract tests (Q7) — the honest negative, and what replaced them

**There is no cross-package runtime key-parity test (`expect(Object.keys(A)).toEqual(Object.keys(B))` across two independently-authored surfaces) anywhere in these clones.** The peer that actually had this problem solved it in the type system.

nango duplicates `BREAKDOWN_DIMENSIONS` in two packages that cannot import each other — backend `.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.ts:34` and frontend `.claude/knowledge-base/references/nango/packages/webapp/src/pages/Team/Billing/usageBreakdown.ts:9`, the latter documenting the constraint at `:4`. Both copies are bound to **one interface in a third package**, `.claude/knowledge-base/references/nango/packages/types/lib/billing/types.ts:76`, whose comment at `:74` states the contract. Conformance is enforced by `satisfies` on each copy: `.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.ts:43` and `.claude/knowledge-base/references/nango/packages/webapp/src/pages/Team/Billing/usageBreakdown.ts:18`. **Neither runtime surface ever loads the other** — the shared type package is the only common import. This is directly transferable to a surface pair that cannot co-exist at runtime.

Relational runtime tests do exist, but always intra-module: `.claude/knowledge-base/references/nango/packages/webapp/src/pages/Team/Billing/usageBreakdown.unit.test.ts:52` asserts every whitelisted dimension has a human label; `.claude/knowledge-base/references/composio/ts/packages/cli/test/src/services/command-hints.test.ts:11` asserts every hint link targets a live command id; `.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.unit.test.ts:9` asserts the allowlist function accepts every declared dimension.

A checklist-vs-contract counter-example worth internalising: `.claude/knowledge-base/references/nango/packages/runner/lib/sdk/sdk.unit.test.ts:902` asserts a facade hides internals, but the blocked list at `:843` is **hand-maintained**, so a newly added internal property is silently uncovered.

mcp-typescript-sdk shows the alternative when types cannot bind: an **external conformance harness plus an expected-failures baseline**. `.claude/knowledge-base/references/mcp-typescript-sdk/package.json:99` runs the conformance suite against `.claude/knowledge-base/references/mcp-typescript-sdk/test/conformance/conformance-baseline.yml`, wired in CI at `.claude/knowledge-base/references/mcp-typescript-sdk/.github/workflows/conformance.yml:28` and `:40`. Known divergences are enumerated with prose rationale (`conformance-baseline.yml:1-6`) so *new* drift fails while *known* drift stays visible — structurally the same idea as this project's `code-quality-allowlist.txt`. Notably, MCP vendors the spec types (`.claude/knowledge-base/references/mcp-typescript-sdk/src/spec.types.ts:1-9`) but **nothing in `src/` imports them** — the vendored spec is documentation, not an enforced contract.

---

## Coverage Corner 2 — Dependencies

Answers Q3 (how optional runtime deps are declared) and Q4 (how a published package expresses a workspace-sibling edge).

### The census (Q3) — with its denominator

**238** `package.json` files exist under `.claude/knowledge-base/references/` excluding `node_modules/`. Of those, 31 declare at least one of `optionalDependencies` / `peerDependencies` / `peerDependenciesMeta`, parsed with a JSON parser rather than grep (an absent key is only visible to a parser).

| Mechanism | Manifests (of 238) |
|---|---|
| `optionalDependencies` | **0** |
| `peerDependencies` + `peerDependenciesMeta.optional` | **7** |
| `peerDependencies` alone | 24 |

**`optionalDependencies` is used by nobody in the corpus.** The only occurrence of the string outside `node_modules` is a lockfile field-name list in nango's publish tooling (`.claude/knowledge-base/references/nango/scripts/publish.mjs:20`).

| Project | Optional peers | `peerDependencies` | `peerDependenciesMeta` |
|---|---|---|---|
| openai-node | `ws`, `zod` | `.claude/knowledge-base/references/openai-node/package.json:82` | `:86` (`optional: true` at `:88`, `:91`) |
| anthropic-sdk | `zod` | `.claude/knowledge-base/references/anthropic-sdk/package.json:33` | `:36` (`:38`) |
| stripe-node | `@types/node` | `.claude/knowledge-base/references/stripe-node/package.json:57` | `:60` (`:62`) |
| bullmq | `redis` | `.claude/knowledge-base/references/bullmq/package.json:78` | `:81` (`:83`) |
| mcp-typescript-sdk | `@cfworker/json-schema` | `.claude/knowledge-base/references/mcp-typescript-sdk/package.json:121` | `:125` (`:127`); **`optional: false`** for `zod` at `:130` |
| inngest | 11 | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:385` | `:399` |
| composio cli-keyring | `effect` | `.claude/knowledge-base/references/composio/ts/packages/cli-keyring/package.json:61` | `:64` (private) |

**An optional peer is NEVER also in `dependencies` — 0 of 18 entries.** stripe-node ships a literally empty `"dependencies": {}` (`.claude/knowledge-base/references/stripe-node/package.json:56`); openai-node has no `dependencies` key at all. The only packages appearing in both blocks are the two **non-optional** peers: mcp-typescript-sdk's `zod` (`dependencies` `:118`, `peerDependencies` `:123`, explicitly `optional: false` `:130`) and inngest's `zod` (`dependencies` `:330`, `peerDependencies` `:397`, deliberately absent from the meta block). The discriminator is crisp: **optional peer ⇒ never in `dependencies`; version-negotiated-but-bundled ⇒ in both, with `optional` absent or explicitly `false`.**

mcp-typescript-sdk's `"zod": { "optional": false }` is worth noting as belt-and-braces against a resolver defaulting the flag.

### Workspace-sibling edges (Q4) — three live idioms, no consensus

`workspace:` appears in 63 manifests across exactly **two** projects (composio 61, inngest-js 2). nango and pg-boss use it nowhere.

| Project | Idiom | Rewrite mechanism |
|---|---|---|
| **nango** | `file:../<dir>` internally (`.claude/knowledge-base/references/nango/packages/utils/package.json:19`); every **published** package carries a **pinned exact semver** — `.claude/knowledge-base/references/nango/packages/runner-sdk/package.json:13-15`, `.claude/knowledge-base/references/nango/packages/node-client/package.json:28` | A hand-rolled zx script. `bumpReference()` at `.claude/knowledge-base/references/nango/scripts/publish.mjs:200-213` regexes a concrete semver (`:205`) — it **structurally cannot rewrite a `workspace:` or `file:` specifier**, which is why published packages must already carry pinned versions. Publish at `:134`. |
| **composio** | `workspace:*` in `dependencies` for real runtime edges (`.claude/knowledge-base/references/composio/ts/packages/core/package.json:110`); provider packages declare the sibling **twice** — a range in `peerDependencies` (`.claude/knowledge-base/references/composio/ts/packages/providers/openai/package.json:40`) and `workspace:*` in `devDependencies` (`:44`), with no `dependencies` block at all | pnpm + changesets. `.claude/knowledge-base/references/composio/ts/scripts/changeset-release.sh:18` runs `pnpm changeset publish`; pnpm replaces the protocol at pack time. Config at `.claude/knowledge-base/references/composio/.changeset/config.json:13`, `:15`. |
| **pg-boss** | A plain published caret range — `.claude/knowledge-base/references/pg-boss/packages/proxy/package.json:38` and `.claude/knowledge-base/references/pg-boss/packages/dashboard/package.json:53` both pin `"pg-boss": "^12.16.0"` while the root is `12.18.2` (`.claude/knowledge-base/references/pg-boss/package.json:3`) | None needed — the specifier was always a registry range. Cost: children never test against unreleased parent source. |

**The block a value-imported sibling sits in is unambiguous across the corpus: `dependencies`.** nango's `runner-sdk` value-imports `@nangohq/egress` (`.claude/knowledge-base/references/nango/packages/runner-sdk/lib/uncontrolledFetch.ts:3`) and `@nangohq/providers` (`.claude/knowledge-base/references/nango/packages/runner-sdk/lib/action.ts:1`), and both sit in `dependencies` (`:13`, `:15`). Type-only siblings go to `devDependencies` (`.claude/knowledge-base/references/nango/packages/nango-yaml/package.json:20`, `.claude/knowledge-base/references/nango/packages/providers/package.json:19`).

**But nango exhibits theo-rag's E5 defect too**, which is important calibration: `nango-yaml` and `providers` publish `.d.ts` referencing `@nangohq/types` while keeping it a devDependency. The researcher found no `bundledDependencies` or d.ts-rollup compensating and flagged it **unverified rather than asserting breakage**. So E5 is a *widespread* trap, not a theo-rag peculiarity — which strengthens the case for a gate over a one-off fix.

Honest negative recorded: the plan (EC-10) allowed for "no peer instance" of cross-package value imports. **That hypothesis is false** — 3 of 3 workspaces have real cross-package value imports. What is absent is agreement on how to express them.

---

## Coverage Corner 3 — Tools

Answers Q1 (install-and-execute CI gates) and Q2 (`npm pack` + tarball analysers).

### The census — denominator first

Reference projects publishing at least one package to npm: **10** — anthropic-sdk, openai-node, stripe-node (`.claude/knowledge-base/references/stripe-node/.github/workflows/main.yml:142`), inngest-js, mcp-typescript-sdk (`.claude/knowledge-base/references/mcp-typescript-sdk/.github/workflows/main.yml:87`), nango, composio, pg-boss (`.claude/knowledge-base/references/pg-boss/.github/workflows/publish.yml:30`), bullmq (`.claude/knowledge-base/references/bullmq/.github/workflows/release.yml:41`), r2r (`.claude/knowledge-base/references/r2r/.github/workflows/publish-to-npm.yml:33`).

**publint: 4/10. attw: 4/10.** The same four — anthropic-sdk, openai-node, composio, inngest-js. Six npm publishers use neither.

| Project | attw | publint | Pack source | Blocking? |
|---|---|---|---|---|
| anthropic-sdk | `@arethetypeswrong/core` API in `attw.mjs` + filter script — `.claude/knowledge-base/references/anthropic-sdk/scripts/lint:20-21` | `publint dist` — `:24` | own `execSync('npm pack')` — `.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw.mjs:14` | Yes (`set -e` at `scripts/lint:3` + `process.exitCode = 1` at `.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw-report.cjs:19-21`) |
| openai-node | `attw --pack dist -f json \|\| true` + filter script — `.claude/knowledge-base/references/openai-node/scripts/lint:43-44` | `publint dist` — `:47` | attw CLI `--pack` | Yes — the filter script is the gate; attw's own exit code is deliberately discarded |
| composio | tsdown plugin, `level: 'error'` — `.claude/knowledge-base/references/composio/tsdown.config.base.ts:94-102` | tsdown plugin, `level: 'error'` — `:107-111` | tsdown packs once, shared (`:5-7`) | Yes, **except** disabled whenever `TURBO_HASH` is set (`:8`, `:96`, `:108`) and off entirely for the CLI package (`.claude/knowledge-base/references/composio/ts/packages/cli/tsdown.config.ts:27-28`) |
| inngest-js | `pnpm exec attw inngest.tgz` — `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:96` | `pnpm dlx publint --pack npm ./dist` — `:91` | `local:pack` (`.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:32`) | Yes — explicit joined gate at `:98-100` |

inngest's shape is the best of the four and worth copying exactly: both analysers carry `continue-on-error: true` (`:90`, `:95`) **solely so a publint failure does not short-circuit attw**, and a final step hard-fails if either outcome was not success (`:98-100`). You always get both reports in one run, and the build still fails.

anthropic's rationale for using the core API over the CLI is stated at `.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw.mjs:4`: "to reduce the number of deps we have". Both SDKs run the raw problem list through a **selective allowlist** with inline justification (`.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw-report.cjs:4-17`).

### KEY VERDICT — publint and attw would NOT catch BND-1

Graded honestly:

- **Grade A (observed in the clones).** Every invocation feeds the tools a **tarball or a `dist` directory in isolation**. No invocation performs a clean install of the tarball into an empty project, so a missing `dependencies` entry cannot manifest to the analyser. Decisive internal corroboration: inngest runs *both* analysers on the very same package and **still** maintains a separate ~300-line script whose stated purpose is catching dev-vs-prod dependency misplacement. A team already running both would not write and CI-wire that script if either covered the case.
- **Grade B (the tools' own docs, fetched from allowlisted `raw.githubusercontent.com`).** publint's 43 rules are all about `package.json` fields, `exports` condition ordering, file formats and file publication; the nearest neighbour, `LOCAL_DEPENDENCY`, is a *manifest* check, not an import-graph check. attw's 12 problem kinds are scoped to TypeScript type resolution under `node10`/`node16`/`bundler`.
- **Nuance.** attw's `Resolution failed` / `InternalResolutionError` can fire on an unresolvable specifier — but for **type** resolution, and 3 of the 4 projects **actively suppress** the relevant variant (`.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw-report.cjs:12-14`; `.claude/knowledge-base/references/composio/tsdown.config.base.ts:99-101`).
- **Not verifiable here.** Whether attw's `Resolution failed` fires on a value-only, non-type-referenced missing runtime dep in a `node16`-ESM package. Neither tool's source is present locally; no probe package was synthesised.

Relevant to theo-rag: attw/publint would plausibly have caught **E5** (the SDK's type leak, which *is* a type-resolution failure), and would not have caught **E4/BND-1**.

### The highest-leverage gate in the corpus: inngest's `checkDependencies.ts`

Wired as job `inngest_test_deps` (`.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:124`, `run: pnpm run test:deps` at `:133`) → `tsx scripts/checkDependencies.ts` (`.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:23`).

Its docblock states the intent verbatim:

> "The key value of this script is that it can catch when a package is defined within `devDependencies` but we are using it in exported code."
> — `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:7`
> "We highlight those `devDependencies` that should be moved to `dependencies`."
> — `:12`

It walks every file in the TS build with the TypeScript compiler API, filters builtins and relative specifiers, **distinguishes type-only from value imports** (`isTypeOnlyImport`, `:60` / `:163`), and classifies `Missing` (`:202`), `MissingTypes` (`:200`) and — the one that matters —

```ts
} else if (
  !dependencies[importedModule] &&
  devDependencies[importedModule]
) {
  issueType = "DevOnly";
}
```
— `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:205-209`

It reports `module (type)` with a file:line list (`:273-277`) and calls `process.exit(1)` (`:280`).

**Documented limits, which matter for scoping:** it inspects only top-level static `ImportDeclaration` nodes via `sourceFile.forEachChild` (`:150`) — it does not descend into nested scopes, so `await import()` and `require()` are missed. Hence a hard-coded `dynamicallyImportedPackages` allowlist (`:222-227`) and a 17–20 entry `ignoreFiles` list of adapter entry points (`:286-311`). That ignore list **is** the registry of files permitted to touch an optional peer; the skip is applied at `:177`.

**E6 proves it works on theo-rag.** Re-implementing the `DevOnly` rule and running it over the three publishable packages produced exactly three findings — `@usetheo/rag` VALUE from devDeps in `packages/mcp/src/tools.ts:3` (BND-1), `@usetheo/rag` type-only from devDeps ×7 in `packages/sdk/src/` (E5), and `openai` VALUE-imported from `optionalDependencies` ×3 in `packages/core/src/domain/` (SIS-3). One check, three defects, no publish, no registry, no extra CI runner.

---

## Coverage Corner 4 — Techniques

Answers Q5 (gating an optional provider) and Q6 (a drift-proof registry).

### Q5 — the plan's premise was wrong, and the correction is the finding

The plan assumed peers gate optional providers with `await import`. **Not one of the four peers does.** Of the 13 dynamic imports in `inngest/src` (excluding tests), **zero** reference any of its 11 optional peers; they gate `node:os`, `node:async_hooks`, `ulid`, a relative module, and four `@opentelemetry/*` packages — all hard dependencies.

The universal mechanism is **structural isolation**: the optional module is named only inside a file reachable *exclusively* through a non-root subpath export, and wherever possible it is named with `import type` so the specifier is erased at emit.

**inngest — subpath export + type-only import.** `src/index.ts` exports 40+ symbols and **not a single framework adapter**; `src/express.ts`, `src/hono.ts`, `src/react.ts` are unreachable from `.`. The `exports` map has 28 subpath keys, each mapping 1:1 onto a flat `src/{name}.ts`. Six of nine adapters need only types — `.claude/knowledge-base/references/inngest-js/packages/inngest/src/express.ts:24`, `.../src/koa.ts:22`, `.../src/fastify.ts:52`, `.../src/next.ts:23`, `.../src/sveltekit.ts:24`, `.../src/lambda.ts:31` — so the emitted `express.js` has **zero** runtime dependency on `express`. Only three need runtime values: `.../src/hono.ts:21`, `.../src/h3.ts:30-38`, `.../src/react.ts:1`.

**bullmq — never name the module at all (the strongest isolation).** A full-tree grep for `from 'redis'` / `require('redis')` / `import('redis')` across `bullmq/src` returns **zero real imports** — the only hits are JSDoc examples (`.claude/knowledge-base/references/bullmq/src/classes/node-redis-client.ts:18`, `.claude/knowledge-base/references/bullmq/src/classes/redis-connection.ts:87`). The optional driver is reached only by the caller constructing the client and handing it in (`.claude/knowledge-base/references/bullmq/src/classes/node-redis-client.ts:184`), typed against a hand-written structural interface so **no type import is needed either**. The contract is documented in-source at `.claude/knowledge-base/references/bullmq/src/classes/node-redis-client.ts:12`. Notably this file **is** re-exported from the root barrel (`.claude/knowledge-base/references/bullmq/src/classes/index.ts:9`) and that is harmless — proving the invariant is not "keep the adapter out of the barrel" but **"do not name the optional module"**.

**openai-node / anthropic-sdk — wildcard subpath exports.** Both use `"./*"` (`.claude/knowledge-base/references/openai-node/package.json:77`, `.claude/knowledge-base/references/anthropic-sdk/package.json:98`), making every source file an entry point. `ws` is a value import in exactly three files (`.claude/knowledge-base/references/openai-node/src/realtime/ws.ts:1`, `src/beta/realtime/ws.ts:1`, `src/resources/responses/ws.ts:3`); the node adapter downgrades to type-only and takes the socket by injection (`.claude/knowledge-base/references/openai-node/src/internal/ws-adapter-node.ts:1`). `zod` is a value import only in `.claude/knowledge-base/references/openai-node/src/helpers/zod.ts:2-3` and `.claude/knowledge-base/references/anthropic-sdk/src/helpers/zod.ts:2`.

**The fragile seam — a cautionary tale directly relevant to E5.** openai's root barrel *does* transitively reach a module that re-exports from a `ws`-importing file:

```ts
export { type ResponsesWSClientOptions } from './ws';
```
— `.claude/knowledge-base/references/openai-node/src/resources/responses/index.ts:6`

It stays safe only because of the inline `type` modifier plus `"isolatedModules": true` (`.claude/knowledge-base/references/openai-node/tsconfig.json:33`). **Delete the word `type` on that one line and `openai`'s root import starts requiring `ws`**, breaking every `--no-optional` install. Nothing mechanical guards it — openai-node has no `checkDependencies.ts`. This is exactly the class of one-keyword fragility that argues for the static gate rather than convention.

**Missing-module surfacing — an honest negative with a rule conflict.** None of the four peers constructs a typed error, a domain error, or a "please install X" message for an absent optional peer. All accept the raw `ERR_MODULE_NOT_FOUND`, betting that a self-describing subpath specifier (`inngest/hono`, `openai/helpers/zod`) is diagnostic enough. **There is no prior art in this corpus for the helpful-error path**, which `.claude/rules/error-handling.md § 2` would prefer. theo-rag must decide deliberately rather than assume the peer default is compliant.

Graceful-degradation prior art does exist for *capability* detection (not peer absence): `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/execution/als.ts:126` wraps `await import("node:async_hooks")` in a try, and the catch installs a no-op fallback and warns (`:137`). `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/execution/otel/util.ts:33` returns `{ success: false, error }` rather than throwing (`:61`) — and its comment records that static imports there caused version conflicts with host OTel setups.

**Ranked ladder the corpus actually uses:**

1. **Never name the optional module** — structural interface + caller-supplied client (bullmq `node-redis-client.ts:184`; openai `ws-adapter-node.ts:1`). Zero import, zero export-map surface, zero failure mode.
2. **`import type` only** — erased at emit (six of nine inngest adapters).
3. **Value import confined to a dedicated file exposed only as a subpath export**, never value-re-exported from the root barrel.
4. **Mechanize the invariant** — a dependency linter with an explicit allowlist of files permitted to touch an optional peer (`checkDependencies.ts:177`, `:280`, `:286`).
5. **`await import` is NOT the peer-gating tool** — reserved for runtime-capability detection with a real fallback, or for dodging host version conflicts.

### Q6 — the drift-proof registry: only nango solves it

**inngest declares the union and enforces nothing.** `SupportedFrameworkName` at `.claude/knowledge-base/references/inngest-js/packages/inngest/src/types.ts:1705` lists 19 literals (`:1706-1724`); there is no `Record<SupportedFrameworkName, …>` and no `never` exhaustiveness idiom anywhere in `inngest/src`. Adding a 20th member compiles clean and is wired nowhere. **mcp-typescript-sdk** uses a runtime `Map<string, …>` (`.claude/knowledge-base/references/mcp-typescript-sdk/src/shared/protocol.ts:323`) with an unregistered method degrading to `MethodNotFound` at `:704` — defensible for an open negotiated protocol, wrong for a closed provider enum. **This is exactly DEL-17's shape.**

nango enforces it with four constructs:

**A. Declare once, `as const` + derived union.**
```ts
] as const;                                                 // scopes.ts:53
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];  // scopes.ts:55
```
— `.claude/knowledge-base/references/nango/packages/types/lib/api-keys/scopes.ts:53`, `:55`. One declaration yields both the runtime array and the type union, so they cannot drift.

**B. `satisfies Record<TheUnion, …>` at every consumer** — the workhorse. The intent is written as a comment at the site:

> "`satisfies Record<UsageMetric, …>` forces an entry per metric — adding a new `UsageMetric` without updating this object fails to typecheck."
> — `.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsage.ts:18-19`

Applied on the **HTTP surface** (`} satisfies Record<UsageMetric, z.ZodTypeAny>;` at `.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsage.ts:29` and `:79`; `.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsageTopDimensionValues.ts:26`), in the **data layer** (`.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.ts:22`, `:26`), and in the **contract types** themselves (`.claude/knowledge-base/references/nango/packages/types/lib/billing/types.ts:178`). Same idiom in inngest's AI package: `} satisfies Record<AiAdapter.Format, AiAdapter>` at `.claude/knowledge-base/references/inngest-js/packages/ai/src/adapter.ts:137`.

Critical nuance: **`Record<string, …>` gives you nothing.** nango uses it deliberately for genuinely open registries (`.claude/knowledge-base/references/nango/packages/authz/lib/permissions.ts:35`), validating value shape while permitting any key set. Exhaustiveness comes only from `Record<TheUnion, …>`.

**C. Derive the runtime array from the type-checked object** — `Object.keys(COUNTER_METRICS_SET) as CounterUsageMetric[]` at `.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.ts:27`, rationale at `:11`. Deriving rather than re-typing is what makes two surfaces structurally incapable of diverging.

**D. When you need an ordered array, not an object** — a free-floating tuple assertion:
```ts
] as const satisfies readonly ApiKeyScope[];                                          // :55
true satisfies [Exclude<ApiKeyScope, (typeof apiKeyScopes)[number]>] extends [never] ? true : never;   // :60
```
— `.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:55`, `:60`, with the two-sided contract explained at `:57-58`. The `[…]` tuple wrapper defeats distributivity. Zero runtime code.

**E. Only where a `switch` is unavoidable** — `((_exhaustiveCheck: never) => { throw … })(event)` at `.claude/knowledge-base/references/nango/packages/metering/lib/processors/usage.ts:315-316` (also `.claude/knowledge-base/references/nango/packages/shared/lib/services/plans/plans.ts:342`, `.claude/knowledge-base/references/nango/packages/usage/lib/usage.ts:301`). The runtime `throw` is a backstop for values arriving from outside the type system; the compile error is the primary gate.

**F. Write the enforcement intent as a comment at the `satisfies` site** (`getBillingUsage.ts:18-19`, `clickhouse.query.ts:11`, `api-key-scopes.ts:57-58`) — it is what stops a future contributor from "simplifying" the gate away.

**theo-rag already owns this idiom.** `packages/core/src/domain/embedders/openai-tables.ts:37`, `:47` and `:56` use `as const satisfies Record<OpenAIEmbeddingModel, …>` three times. The DEL-17 fix is not a new technique — it is applying an in-house one. Measured gap: `packages/api/src/worker.ts:621` declares `ConnectorBuilderSet` as a hand-written interface with **14** literal keys, while `CONNECTOR_PROVIDERS` (`packages/core/src/contract/connector/connect-params.ts:4`) has **12**. The delta is exactly `confluence` + `jira`.

---

## Cross-cutting Comparison

| Dimension | nango | inngest-js | anthropic-sdk / openai-node | bullmq | composio | mcp-typescript-sdk | pg-boss |
|---|---|---|---|---|---|---|---|
| Install-published-then-execute gate | **Yes — checkout-free, runs 2 commands** (`cli-verification.yaml:136-176`) | Tarball into a separate project, `tsc` only (`package.json:24`) | `cd dist` smoke — resolution escapes to repo root (`scripts/build:49`) | none found | Binary installer canary (`cli.install-health-check.yml:47`) | Publishes previews, never verifies (`publish.yml:27`) | none found |
| Static dev-vs-prod dependency linter | no | **Yes — `checkDependencies.ts:205-209`** | no | no | no | no | no |
| publint / attw | no | yes (`pr.yml:91`,`:96`) | yes (`scripts/lint:20-24`) | no | yes, but off under Turbo (`tsdown.config.base.ts:8`) | no | no |
| Optional-dep mechanism | n/a | `peerDependenciesMeta` ×11 (`:399`) | `peerDependenciesMeta` (`:86` / `:36`) | `peerDependenciesMeta` (`:81`) | `peerDependenciesMeta` (private pkg) | `peerDependenciesMeta` + explicit `optional:false` (`:130`) | none |
| Optional-provider isolation | n/a | subpath export + `import type` | wildcard `"./*"` + leaf files | **never names the module** (`node-redis-client.ts:12`) | n/a | n/a | n/a |
| Workspace-sibling expression | pinned semver + custom zx rewrite (`publish.mjs:200-213`) | `workspace:` in devDeps only | n/a | n/a | `workspace:*` + pnpm/changesets | n/a | plain caret range (`proxy/package.json:38`) |
| Registry exhaustiveness | **`satisfies Record<Union,…>` + `never` + tuple assertion** | declares union, enforces nothing (`types.ts:1705`) | n/a | n/a | n/a | runtime `Map` (`protocol.ts:323`) | n/a |
| Cross-surface contract | shared type pkg + `satisfies` on both copies (`types.ts:76`) | n/a | n/a | n/a | n/a | conformance harness + expected-failures baseline (`conformance.yml:28`) | n/a |
| Publish-from-root guard | n/a | n/a | **`prepublishOnly` … `exit 1`** (`package.json:22`) | n/a | n/a | n/a | n/a |

---

## ADRs

### D1 — Adopt a static dev-vs-prod dependency linter as M0's primary gate; the pack-and-install job is the secondary

**Decision:** implement a `checkDependencies`-style static AST check over the three publishable packages as the **primary** gate, and a `pnpm pack` + clean-install + import smoke as the **secondary** gate. Not one or the other — both, in that order of priority.

**Rationale:** E6 measured that the static rule finds all three target defects (BND-1, SIS-3, E5) in one run with no publish, no registry and no extra CI runner, and it reports `file:line`. inngest states the intent verbatim (`.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:7`, `:12`) and implements the exact rule at `:205-209`. The secondary gate is required because the static walk inspects only top-level `ImportDeclaration` nodes (`:150`) and therefore misses `await import()` — precisely the shape SIS-3's *correct* siblings use in this repo (`packages/core/src/domain/llm-providers/anthropic-llm-provider.ts:138`). nango's gate covers what the AST walk cannot, because it **runs the code** (`.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:162`, `:176`).

**Alternatives considered:** (a) *publint + attw only* — rejected on Grade-A evidence: every peer invocation analyses a tarball in isolation and never installs it, and inngest runs both analysers **and still** maintains the bespoke script, which is dispositive. They would have caught E5 (a type-resolution failure) but not BND-1. Worth adopting as a **third**, cheap layer, not as the gate. (b) *Only the pack-and-install job* — rejected as the primary: it is the slowest signal, needs a scratch registry or careful tarball wiring, and reports a stack trace rather than a `file:line`. (c) *`pkg-pr-new` per commit* (`.claude/knowledge-base/references/mcp-typescript-sdk/.github/workflows/publish.yml:27`) — rejected: it publishes without verifying; nothing installs the preview back in CI.

**Consequences:** M0 gains a gate that fails in seconds on the developer's machine and in CI, before anything is published. The `ignoreFiles` allowlist (`checkDependencies.ts:286-311`) becomes theo-rag's explicit registry of files permitted to touch an optional dependency — a reviewable artifact rather than a convention. Cost: the allowlist must be maintained, and dynamic imports need the companion `dynamicallyImportedPackages` list (`:222-227`).

### D2 — Fix the SDK's dependency block first; it is the precondition that unlocks the recommended BND-1 remedy

**Decision:** move `@usetheo/rag` from `devDependencies` to `dependencies` in `packages/sdk/package.json`, then have the SDK **value-re-export** `CONNECTOR_PROVIDERS`, and change `packages/mcp/src/tools.ts:3` to import it from `@usetheo/rag-sdk`.

**Rationale:** `ROADMAP-v9.md § M0 Top risks` frames this as a choice between "promote `@usetheo/rag` to a dependency of mcp (creating the mcp→core edge the topology avoids)" and "re-export via the SDK". The roadmap recommends the SDK route but notes the SDK "already does a type-import". E5 makes the decision cost-free: the SDK's published `.d.ts` files **already** reference 8 `@usetheo/rag/contract/*` subpaths across 10 files, and E5 measured 10 × TS2307 in a real consumer. The SDK therefore **must** carry `@usetheo/rag` in `dependencies` regardless of BND-1, simply to be typecheckable. Once it does, the value re-export adds zero new dependency edges, and mcp keeps its single edge to the SDK — `packages/mcp/src/tools.ts:3` is the **only** `@usetheo/rag` reference in the entire mcp package (every other import goes through `@usetheo/rag-sdk`), so the blast radius is one line. The corpus is unanimous that a value-imported sibling belongs in `dependencies` (`.claude/knowledge-base/references/nango/packages/runner-sdk/package.json:13`, `:15`; `.claude/knowledge-base/references/composio/ts/packages/core/package.json:110`).

**Alternatives considered:** (a) *promote `@usetheo/rag` to a dependency of mcp* — rejected: creates the mcp→core edge the topology deliberately avoids, and leaves E5 unfixed. (b) *duplicate the enum in the SDK* — rejected: that is DEL-17 recurring one package over. (c) *publish the contract slice as its own package* — rejected as premature (YAGNI, `.claude/rules/parsimony-ladder.md` rung 1); it solves a problem the SDK route already solves, at the cost of a fourth published artifact. (d) *`peerDependencies` on the SDK* — rejected: the corpus reserves optional peers for genuinely swappable third-party providers, never for a first-party contract package the consumer cannot supply.

**Consequences:** one new runtime edge sdk→core, which the corpus considers the normal expression. E5 closes as a side effect. BND-10 becomes a genuinely free choice (see D3) rather than a forced fix.

### D3 — Close BND-10 by exporting the ninth slice; do not rely on the barrel to fix BND-1

**Decision:** add `export * from './connector/index.js';` to `packages/core/src/contract/index.ts`, and record that this is **hygiene, not the BND-1 remedy**.

**Rationale:** the barrel exports 8 of 9 slices while `connector/` exists on disk; the omission is what pushed mcp to the deep subpath. But fixing the barrel does **not** fix BND-1 — `@usetheo/rag` would still be absent from mcp's `dependencies`, and E4 would reproduce identically. Conflating the two is the trap the roadmap's own `[BND-10 — low, but é a causa-raiz de BND-1]` note risks. The corpus offers no evidence that a root barrel should omit a slice that has a public `exports` subpath (`packages/core/package.json` declares `./contract/connector`).

**Alternatives considered:** (a) *keep it at 8 and document why in an ADR* — the DoD explicitly permits this; rejected because no rationale for the omission was found in the code or the git history, which makes it an accident rather than a decision. (b) *remove the `./contract/connector` subpath export* — rejected: the SDK legitimately uses it (`packages/sdk/src/resources/connectors.ts:9`).

**Consequences:** the barrel becomes complete and the "why is connector special?" question disappears. No behavioural change; no consumer is currently reachable.

### D4 — Express `openai` as an optional peer and isolate it, rather than moving it to `dependencies`

**Decision:** convert `openai` from `optionalDependencies` to `peerDependencies` + `peerDependenciesMeta: { openai: { optional: true } }`, and remove the three static imports from the public barrel path — either by `await import` (matching the six existing siblings) or by isolating them behind subpath exports.

**Rationale:** the census is unusually decisive — **`optionalDependencies` is used by 0 of 238 manifests**, while `peerDependenciesMeta.optional` is used by 7 independent projects (openai-node `:86`, anthropic-sdk `:36`, stripe-node `:60`, bullmq `:81`, mcp-typescript-sdk `:125`, inngest `:399`, composio cli-keyring `:64`). Equally decisive: **an optional peer is never also in `dependencies`** (0/18 entries), so "just move `openai` to `dependencies`" — the DoD's stated alternative — would contradict the entire corpus and force every consumer to install a provider most will not use. theo-rag already has the lazy pattern in six siblings (`packages/core/src/domain/llm-providers/anthropic-llm-provider.ts:138`, `packages/core/src/domain/embedders/cohere-embedder.ts:72`, `packages/core/src/domain/loaders/ocr-loader.ts:24`, `.../office-loader.ts:51`, `.../csv-loader.ts:22`, `packages/core/src/domain/rerankers/local-reranker.ts:35`); `openai` is the outlier at `packages/core/src/domain/embedders/openai-embedder.ts:29`, `packages/core/src/domain/transcription/openai-transcription-provider.ts:14`, and the llm-provider barrel re-export at `packages/core/src/domain/llm-providers/index.ts:25`.

**Alternatives considered:** (a) *move `openai` to `dependencies`* — the DoD offers this and the ADR is asked to decide; rejected on the 0/18 census plus the product consequence (every consumer pays for a provider they may not use). (b) *subpath-export isolation instead of `await import`* (the inngest/openai pattern) — attractive and arguably stronger, but rejected for M0 as the larger change: it would restructure `packages/core`'s public surface, whereas `await import` matches six siblings already in the tree and is the smaller diff (`.claude/rules/parsimony-ladder.md` rung 5). Recorded as the natural follow-up if the provider surface grows. (c) *bullmq's never-name-the-module DI* — the strongest isolation in the corpus (`.claude/knowledge-base/references/bullmq/src/classes/node-redis-client.ts:12`), but it changes the public factory API and is out of M0's scope.

**Consequences:** `pnpm install --no-optional` plus a barrel import stops throwing. One honest gap: the corpus provides **no prior art for a helpful "install X" error** — all four peers accept the raw `ERR_MODULE_NOT_FOUND`. `.claude/rules/error-handling.md § 2` prefers a typed error, so theo-rag must decide deliberately; the recommendation below proposes a typed error precisely *because* the corpus does not supply one.

### D5 — Make DEL-17 a compile error via `satisfies Record<ConnectorProvider, …>`, using the idiom already in the repo

**Decision:** type the worker's `ConnectorBuilderSet` (`packages/api/src/worker.ts:621`) as `Record<ConnectorProvider, (credentialMaterial: string) => Connector>` and derive any runtime provider list from a type-checked object rather than re-declaring it; extend `CONNECTOR_PROVIDERS` to include `confluence` and `jira` (or remove them from the HTTP surface).

**Rationale:** the drift is measured — `ConnectorBuilderSet` has 14 literal keys, `CONNECTOR_PROVIDERS` has 12, delta exactly `confluence` + `jira`, and `packages/api/src/server/handlers/connectors.ts:571` serves both. nango's pattern converts exactly this into a compile error at the consumer that forgot to wire it (`.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsage.ts:29`, rationale comment at `:18-19`), with the array derived rather than re-typed (`.claude/knowledge-base/references/nango/packages/usage/lib/clickhouse/clickhouse.query.ts:27`). The counter-examples are instructive: inngest declares `SupportedFrameworkName` (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/types.ts:1705`) with no `Record` mapping anywhere and has exactly DEL-17's silent-gap shape. Decisively for KISS: **theo-rag already uses `as const satisfies Record<Union, …>` three times** in `packages/core/src/domain/embedders/openai-tables.ts:37`, `:47`, `:56` — this is applying an in-house idiom, not importing a foreign one.

**Alternatives considered:** (a) *a runtime parity test* (`expect(Object.keys(builders)).toEqual([...CONNECTOR_PROVIDERS])`) — rejected as the primary mechanism: Q7 found **no** cross-package runtime parity test in the entire corpus, and a compile error is strictly earlier and cannot be forgotten. Recommended as a cheap **companion** for the HTTP surface, which registers routes in a loop and is not type-bound to the enum. (b) *the `((_x: never) => …)` idiom* — appropriate only where a `switch` is unavoidable (`.claude/knowledge-base/references/nango/packages/metering/lib/processors/usage.ts:315-316`); the builder table is an object, so `Record` is the better fit. (c) *the free-floating tuple assertion* (`.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:60`) — reserve for the case where an ordered array is required.

**Consequences:** adding a provider to the enum without a builder becomes a `tsc` failure naming the missing key. The `confluence`/`jira` decision becomes explicit rather than accidental. Per D5-F, the `satisfies` site must carry a comment explaining why it exists, or a future contributor will "simplify" the gate away.

### D6 — Use `pnpm pack`, never `npm pack`, and forbid publishing from the repo root

**Decision:** every packaging gate uses `pnpm pack` / `pnpm publish`; M0's DoD wording is corrected accordingly. Add an `anthropic-style` guard that makes a wrong-path publish impossible.

**Rationale:** E2/E3 measured the difference — `npm pack` leaves `"@usetheo/rag-sdk": "workspace:*"` in the manifest and `npm install` then fails with `EUNSUPPORTEDPROTOCOL` before any import is attempted, masking BND-1 behind a tooling error; `pnpm pack` rewrites it to `0.0.0-rc.0`. The corpus corroborates that the rewrite is the package manager's job: composio relies on pnpm+changesets (`.claude/knowledge-base/references/composio/ts/scripts/changeset-release.sh:18`), and nango — which uses no workspace protocol — hand-rolls a rewriter that **structurally cannot** handle `workspace:`/`file:` specifiers (`.claude/knowledge-base/references/nango/scripts/publish.mjs:205`), which is exactly why its published packages must already carry pinned semver. For the guard, `prepublishOnly` that unconditionally `exit 1`s (`.claude/knowledge-base/references/anthropic-sdk/package.json:22`, `.claude/knowledge-base/references/openai-node/package.json:22`) converts a convention into a mechanical invariant.

**Alternatives considered:** (a) *keep `npm pack` and pre-rewrite the manifest ourselves* — rejected as reinventing a package-manager feature (`.claude/rules/parsimony-ladder.md` rung 2/3); nango's script is the cautionary example of what hand-rolling costs. (b) *no publish guard* — rejected: theo-rag has no npm-publish job today, so the first one written is exactly when the invariant should be encoded, before habits form.

**Consequences:** M0's DoD text changes. The gate becomes pnpm-native, consistent with the repo's existing `pnpm-workspace.yaml` and `.npmrc` hardening.

---

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | **Add a static dev-vs-prod dependency check over `core`, `sdk`, `mcp`**, modelled on `checkDependencies.ts:205-209` — classify `Missing` / `MissingTypes` / `DevOnly`, distinguish type-only from value imports, exit 1 with `file:line`. Wire as its own CI job and a `pnpm` script. E6 proves it flags all three target defects today. | Q1, Q2, D1, `.claude/rules/testing.md` | **HIGH** |
| 2 | **Move `@usetheo/rag` to `dependencies` of `packages/sdk`, have the SDK value-re-export `CONNECTOR_PROVIDERS`, and repoint `packages/mcp/src/tools.ts:3` at `@usetheo/rag-sdk`.** Closes BND-1 (E4) and the unrecorded SDK type leak (E5) together; one-line blast radius in mcp. | Q3, Q4, D2, `.claude/rules/architecture.md § 2` | **HIGH** |
| 3 | **Add a `pnpm pack` → clean-install-outside-the-workspace → import smoke** for all three packages, asserting both a trivial entry import *and* one deep command that exercises lazily-imported code (nango's two-tier design, `cli-verification.yaml:162` + `:176`). Must use `pnpm pack` (E2/E3) and must not run with the repo checked out in an ancestor directory (the anthropic `cd dist` blind spot). | Q1, Q8, D1, D6 | **HIGH** |
| 4 | **Type `ConnectorBuilderSet` as `Record<ConnectorProvider, …>`** and resolve `confluence`/`jira` explicitly — either into the enum or out of the HTTP surface. Add a comment at the `satisfies` site explaining the gate. Companion runtime parity test for the route-registration loop, which is not type-bound. | Q6, Q7, D5 | **HIGH** |
| 5 | **Convert `openai` to `peerDependenciesMeta.optional` and make its three imports lazy** (`openai-embedder.ts:29`, `openai-transcription-provider.ts:14`, `llm-providers/index.ts:25`), matching the six existing `await import` siblings. Wrap the dynamic import so absence raises a **typed** domain error naming the package to install — the corpus has no prior art here, and `.claude/rules/error-handling.md § 2` requires better than a raw `ERR_MODULE_NOT_FOUND`. | Q3, Q5, D4, `.claude/rules/error-handling.md § 2` | **HIGH** |
| 6 | **Export the ninth contract slice** from `packages/core/src/contract/index.ts` (BND-10), recorded as hygiene rather than as the BND-1 fix. | Q6, D3 | MEDIUM |
| 7 | **Add `publint` + `attw` to the build path**, using inngest's joined-gate shape (`pr.yml:90-100`) so both reports appear in one run and either failure fails the build. Adopt as a third layer with an explicit caveat: 4/10 peers use them and they do **not** detect undeclared runtime deps. **Verify first that they behave sensibly against a source-shipping package** — every peer ships compiled `dist/`, while `@usetheo/rag` ships `src/**/*.ts` (D4 of the plan); if the output is noise, scope them to `sdk` and `mcp` only. | Q2, D1 | MEDIUM |
| 8 | **Add `prepublishOnly` guards** to all three publishable packages before the first npm-publish job is written (`anthropic-sdk/package.json:22`). | Q8, D6 | MEDIUM |
| 9 | **Correct M0's DoD text**: three publishable packages, not four; `pnpm pack`, not `npm pack`; BND-1 is latent-at-publish rather than live on the registry (E1). Add E5 to M0's covered findings. | E1, E2, E5, E6, D6 | MEDIUM |

## Blocked questions (if any)

None. All 8 research questions were answered; every coverage corner is populated. Four claims are recorded with an explicit lower evidence grade rather than being dropped:

| Claim | Grade | Why |
|---|---|---|
| Whether attw's `Resolution failed` fires on a value-only missing runtime dep in a `node16`-ESM package | **not verified** | Neither tool's source is present in the clones; no probe package was synthesised. Affects only the strength of D1's rejection of "publint+attw alone", not its direction. |
| Whether the anthropic/openai `cd dist` smoke really escapes to the repo-root `node_modules` | **reasoned, not executed** | The clones carry no `node_modules`. Derived from Node's documented resolution algorithm plus the verified cwd at `.claude/knowledge-base/references/anthropic-sdk/scripts/build:49`. |
| Whether nango's published `.d.ts` genuinely break for consumers (its `@nangohq/types` devDependency) | **flagged, not asserted** | No `bundledDependencies` or d.ts-rollup step was found, but breakage was not reproduced. Cited only as evidence that E5 is a widespread trap. |
| Exactly which pnpm behaviour performs composio's `workspace:` rewrite | **asserted from tooling present** | `pnpm changeset publish` plus the changesets config were verified; no explicit rewrite flag exists because it is pnpm's built-in behaviour. E3 independently measured the rewrite on theo-rag's own package, so the mechanism is confirmed even though composio's config line is not. |

Two plan hypotheses were **falsified** by the evidence and are recorded as findings rather than quietly dropped: (1) Q5 assumed peers gate optional peers with `await import` — none do; the mechanism is subpath isolation plus `import type`. (2) EC-10 anticipated that workspace children might be mutually independent — all 3 workspaces have real cross-package value imports.

## Halt-loop progress (audit trail)

- Execution mode: research driven by 4 parallel sub-agents (2 questions each) rather than a ralph-loop, with the blueprint authored directly. Every hard gate declared by `cycle-discover.md § Halt-loop contracts` was still enforced: all questions `done`, all citations verified on disk, four corners populated, ≥ 1 ADR present.
- Questions answered: 8 / 8. Questions blocked: 0.
- Experiments run first-hand against theo-rag: 6 (E1–E6).
- Load-bearing citations independently re-verified by the author (not only by the researching agent): `checkDependencies.ts:7`, `:12`, `:205-209`, `:271-282`; `pr.yml:124-135`.
- Plan hypotheses falsified and recorded: 2.
- Defects found beyond the audit's scope: 2 (E2 workspace-protocol tarball; E5 SDK published-types leak).

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/v9-m0-published-package-integrity-plan.md`
- Edge-case review: `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-edge-cases-2026-07-25.md`
- Plan confidence: `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-discover-plan-confidence-2026-07-25.md`
- Milestone: `ROADMAP-v9.md § M0`
- Project rules consumed: `.claude/rules/architecture.md`, `.claude/rules/testing.md`, `.claude/rules/error-handling.md`, `.claude/rules/parsimony-ladder.md`, `.claude/rules/cycle-discover.md`, `.claude/rules/discover-web-allowlist.txt`
