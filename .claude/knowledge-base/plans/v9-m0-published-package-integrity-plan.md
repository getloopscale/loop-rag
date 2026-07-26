---
slug: v9-m0-published-package-integrity
created_at: 2026-07-25
goal: Ship a dependency-integrity gate that fails on the three publishable packages'
  dev-vs-prod defects and prove the packed artifact installs and imports outside the
  workspace.
milestone_id: M0
roadmap: ROADMAP-v9.md
---

# Plan: Published-package integrity — make the artifact that leaves the workspace provably installable

> **Version 1.1** — revised after `/edge-case-plan` (report: `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-plan-edge-cases-2026-07-25.md`, verdict PLAN NEEDS ADJUSTMENT, 4 MUST FIX). All four are absorbed below; they share one root cause the v1.0 draft under-propagated — **`@usetheo/rag` is a source-shipping package**, so its consumer contract is a *typecheck*, not a Node import, and every bare specifier in its shipped `src/` (type-only included) is part of its public dependency surface. See § Absorbed MUST-FIX items.
>
> theo-rag has never observed the artifact it publishes. Every CI check (`pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build` at `.github/workflows/ci.yml:49-56`) resolves modules through the pnpm workspace, so a dependency declared in the wrong block is structurally invisible. The plan lands a static dev-vs-prod dependency linter as the **primary** gate (measured to flag all three target defects in one pass — the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" E6), fixes the four defects it finds (BND-1, the unrecorded SDK type leak, SIS-3, DEL-17), closes the root-cause barrel omission (BND-10), and adds a `pnpm pack` → clean-install → two-tier import smoke as the **secondary** gate that covers what a static AST walk cannot see. Expected outcome: `pnpm test:deps` exits 0 on a tree where it exits 1 today, and a tarball installed in a directory with no repo ancestor imports and runs.

## Goal

> Enable external consumers of `@usetheo/rag`, `@usetheo/rag-sdk` and `@usetheo/rag-mcp` to install and import the published tarballs without resolution failures, measured by `pnpm test:deps` and `pnpm test:pack` both exiting `0` in CI where `test:deps` reports 4 findings today.

## Context

`ROADMAP-v9.md § M0` groups four audit findings — BND-1 (high), BND-10 (low, root cause), SIS-3 (medium), DEL-17 (medium) — under one milestone because they share one root cause: **nothing in this repository observes the artifact it publishes.** `.github/workflows/publish.yml` publishes a Docker image only; there is no npm-publish job anywhere.

The discovery cycle re-verified all four findings first-hand and ran six experiments (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)"). Three of them change what this plan can honestly claim:

1. **E1 corrects the roadmap's framing.** `npm view` returns 404 for all three packages — nothing is published. BND-1 is *latent-at-publish, certain-on-publish*, not live on the registry. Priority unchanged (the cost of closing is low; the cost of discovering it at first publish is high), wording corrected per Unbreakable Rule 3.
2. **E2 invalidates M0's DoD as literally written.** `npm pack` leaves `"@usetheo/rag-sdk": "workspace:*"` in the tarball manifest; `npm install` then dies with `EUNSUPPORTEDPROTOCOL` before any import is attempted — the gate would fail for the wrong reason and **mask** BND-1. `pnpm pack` performs the rewrite (E3). The roadmap carries this correction in its post-discover amendment block.
3. **E5 is a defect the audit never recorded.** `packages/sdk/package.json:33` declares `"dependencies": {}` while 10 emitted `.d.ts` files type-import 8 `@usetheo/rag/contract/*` subpaths, producing 10 × `TS2307` in a real consumer. `@usetheo/rag-sdk` is runtime-clean and type-broken. The same fix and the same gate close it, so M0 absorbs it.

Also corrected: M0's DoD says "os 4 pacotes". Only **three** are publishable — `packages/api` is `private: true`.

Audit evidence: `.claude/knowledge-base/audits/2026-07-25-system-design.md`. Blueprint verdict: SHIPPABLE 94.3/100 (`.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md`).

## Baseline Context (deep review of current state)

Repository state at plan time: branch `develop`, HEAD `ed5faac`.

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/scripts/check-dependencies.ts` (NEW) | 0 | — | (file to be created — the primary gate) | — |
| `packages/core/scripts/check-dependencies.test.ts` (NEW) | 0 | — | (file to be created — RED tests for the gate) | — |
| `packages/core/scripts/pack-smoke.ts` (NEW) | 0 | — | (file to be created — the secondary gate) | — |
| `packages/core/package.json` | 209 | `3d0ee4e` (2026-07-17) | Manifest of `@usetheo/rag`; ships `src/**/*.ts` (source, not `dist`) | `exports` map keys must not change; `files` must keep excluding tests |
| `packages/sdk/package.json` | 37 | `949af71` (2026-06-22) | Manifest of `@usetheo/rag-sdk`; declares `dependencies: {}` | Public `exports` map and `files: ["dist"]` unchanged |
| `packages/mcp/package.json` | 47 | `86a738e` (2026-07-10) | Manifest of `@usetheo/rag-mcp`; carries `@usetheo/rag` in `devDependencies` | `bin.theo-rag-mcp` and both `exports` keys unchanged |
| `packages/mcp/src/tools.ts` | 276 | `2b238e1` (2026-07-12) | Canonical MCP tool set; line 3 value-imports `CONNECTOR_PROVIDERS` from `@usetheo/rag/contract/connector` | `TOOLS` shape and every tool name must stay byte-identical (`tool-parity.contract.test.ts` asserts it) |
| `packages/sdk/src/index.ts` | 54 | `a3024f9` (2026-06-23) | Public entrypoint of the SDK; currently exports zero values sourced from core | Every currently-exported symbol must remain exported (`sdk` contract tests assert the surface) |
| `packages/core/src/contract/index.ts` | 8 | `5eedc4e` (2026-06-10) | Contract barrel; re-exports 8 of 9 slices, omits `connector` | Existing 8 `export *` lines must remain |
| `packages/api/src/worker.ts` | 1165 | `3e6f292` (2026-07-17) | Worker composition root; `ConnectorBuilderSet` (line 621) is a hand-written interface with 14 literal keys | `buildConnectorFactory` signature and dispatch behavior unchanged; file is already near the 500-LoC budget → no net growth allowed |
| `packages/core/src/contract/connector/connect-params.ts` | 83 | `8f49de1` (2026-07-11) | Declares `CONNECTOR_PROVIDERS` (12 entries) + `ConnectorProvider` | `ConnectParams` discriminated union arms must keep matching the HTTP routes |
| `packages/core/src/domain/embedders/openai-embedder.ts` | 248 | `6cefec6` (2026-06-12) | OpenAI embeddings provider; static `import OpenAI from 'openai'` at line 29 and `import type { ClientOptions }` at line 30 | `createOpenAIEmbedder(opts)` stays **synchronous**; `opts.client` injection seam preserved |
| `packages/core/src/domain/llm-providers/openai-llm-provider.ts` | 209 | `ff6c500` (2026-06-15) | OpenAI chat provider; static `import OpenAI from 'openai'` at line 32 | `createOpenAILlmProvider(...)` stays synchronous; `LlmProviderError` hierarchy unchanged |
| `packages/core/src/domain/transcription/openai-transcription-provider.ts` | 159 | `93b0fa4` (2026-07-08) | Whisper transcription provider; static `import OpenAI, { toFile } from 'openai'` at line 14 | `createOpenAITranscriptionProvider(...)` stays synchronous; `TranscriptionError` messages unchanged |
| `packages/core/src/domain/llm-providers/index.ts` | 36 | `9ad3b67` (2026-06-24) | Public barrel that re-exports the OpenAI provider at line 25 | Every exported name preserved |
| `packages/core/src/domain/_internal/load-optional-module.ts` (NEW) | 0 | — | (file to be created — typed optional-dependency loader) | — |
| `.github/workflows/ci.yml` | 56 | `78bfcf4` (2026-07-21) | Per-repo correctness gate (typecheck + unit + build, all packages) | Existing `packages` job steps unchanged; new jobs are additive |
| `package.json` (workspace root) | — | `ed5faac` (2026-07-25) | Private workspace root; carries no runtime deps | `private: true` and the "no runtime deps" property must hold |
| `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/tests/contract/connector-registry-parity.contract.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md` (NEW) | 0 | — | (file to be created — promoted + revised from the audit draft) | — |
| `CHANGELOG.md` | — | `ed5faac` (2026-07-25) | Public contract (Unbreakable Rule 6) | `[Unreleased]` section structure preserved |

### Current callers / dependents

- **Symbol:** `CONNECTOR_PROVIDERS` (and type `ConnectorProvider`) in `packages/core/src/contract/connector/connect-params.ts:4`
  - **Callers (production):** `packages/mcp/src/tools.ts:3` (the **only** `@usetheo/rag` reference in the entire mcp package — verified by `grep -rn "from '@usetheo/rag/" packages/mcp/src/`), plus intra-core consumers of `ConnectParams`.
  - **Callers (tests):** `packages/mcp/tests/contract/tool-parity.contract.test.ts` (asserts the tool surface derived from `TOOLS`).
  - **External (public API consumed by other repos):** yes — exported through the `./contract/connector` subpath declared in `packages/core/package.json`; consumed by `packages/sdk/src/resources/connectors.ts:9` as a **type-only** import today.

- **Symbol:** `@usetheo/rag/contract/*` type imports inside `packages/sdk/src/`
  - **Callers (production):** `packages/sdk/src/types.ts:9`, `:10`, `:11`; `packages/sdk/src/resources/connectors.ts:9`, `documents.ts:9`, `collections.ts:6`, `webhooks.ts:6`, `answers.ts:2`, `chunks.ts:2`, `elements.ts:2` — 10 files, 8 distinct subpaths.
  - **Callers (tests):** the SDK contract suite under `packages/sdk/tests/contract/`.
  - **External:** yes — these types are re-emitted into `dist/*.d.ts`, which is what E5 measured breaking.

- **Symbol:** `ConnectorBuilderSet` in `packages/api/src/worker.ts:621`
  - **Callers (production):** `buildConnectorFactory` in the same file (`packages/api/src/worker.ts:656`) and the worker composition root that constructs the literal.
  - **Callers (tests):** the api contract suite under `packages/api/tests/contract/`.
  - **External:** no — `packages/api` is `private: true`.

- **Symbol:** default export of `openai` (`OpenAI`) + `toFile` + type `ClientOptions`
  - **Callers (production):** `packages/core/src/domain/embedders/openai-embedder.ts:29`, `:30`, `:68`, `:71`, `:182`; `packages/core/src/domain/llm-providers/openai-llm-provider.ts:32`, `:143`; `packages/core/src/domain/transcription/openai-transcription-provider.ts:14`, `:86`, `:106`.
  - **Re-exported by public barrels:** `packages/core/src/domain/embedders/index.ts:24-25`, `packages/core/src/domain/llm-providers/index.ts:25`.
  - **External:** yes — reachable from a consumer's `import '@usetheo/rag/llm-providers'`.

### Domain glossary

- **Publishable package** — a workspace package without `private: true`. Exactly three: `@usetheo/rag`, `@usetheo/rag-sdk`, `@usetheo/rag-mcp`. `@usetheo/rag-api` is `private`.
- **DevOnly finding** — an import specifier that appears in shipped code while its package sits in `devDependencies` (never `dependencies`). The rule name is borrowed from the peer implementation.
- **Value import vs type-only import** — a value import survives emit and must resolve at runtime; `import type` is erased by TypeScript and only needs to resolve at *typecheck* time. Both need a declared dependency, but in different blocks and for different reasons.
- **Two-tier assertion** — the packaging smoke asserts a trivial entry import *and* one deep command that drives lazily-imported code, so a shallow `--version`-style check cannot pass a broken deep subtree.
- **Source-shipping package** — `@usetheo/rag` publishes `src/**/*.ts`, not a compiled `dist/`. Consumers typecheck our source, so **type-only** imports are as load-bearing as value imports for this package's consumers.
- **Hoisting blindness** — pnpm resolves a workspace devDependency from the shared store, so an in-repo import of a devDependency always succeeds locally. Hoisting is why no existing CI step can see BND-1.

### Architecture boundaries affected

Per `.claude/rules/architecture.md`:

- **§ 2 (Dependency Inversion).** T1.3 removes three concrete-SDK imports from `packages/core`'s domain layer and replaces them with a lazily-loaded module behind a structural interface — this moves the code *toward* compliance (the domain stops naming a concrete SDK at module scope). Direction: inward-narrowing.
- **§ 1 (Layering) — new edge `sdk → core` at runtime.** Today the edge exists only as an erased type import. T1.1 promotes it to a declared runtime dependency. Direction: outward layer (`sdk`, an interface adapter) depending on the contract layer (`core/contract`) — permitted, and the corpus is unanimous that a value-imported sibling belongs in `dependencies` (`.claude/knowledge-base/references/nango/packages/runner-sdk/package.json`).
- **Edge deliberately NOT created: `mcp → core`.** `ROADMAP-v9.md § M0 Top risks` names it; T1.1 avoids it by routing the value through the SDK, preserving the existing `mcp → sdk` single edge.
- **§ 3 (Module cohesion).** The two gate scripts are tooling, not domain code; they live under `packages/core/scripts/` and are excluded from the published `files` array, so they add no public surface.

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` (SHIPPABLE 94.3/100). Load-bearing sections consumed: §"Measured baseline (experiments run against theo-rag, 2026-07-25)" (E1–E6), §"Coverage Corner 1 — Integration Tests" (the checkout-free install-then-execute gate), §"Coverage Corner 2 — Dependencies" (the 238-manifest optional-dependency census), §"Coverage Corner 3 — Tools" (why publint/attw do **not** catch BND-1), §"Coverage Corner 4 — Techniques" (the optional-provider isolation ladder and the drift-proof registry idioms), §"ADRs" (D1–D6), §"Recommendations for the project" (the 9 ranked recommendations this plan implements).
- **Patterns skills** — none exist in this repository (`.claude/skills/*-patterns/` is empty), so no pattern is consumed and none is overridden.
- **Reference projects** (read-only clones under `.claude/knowledge-base/references/`):
  - `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts` — the `DevOnly` rule the primary gate is modelled on; its docblock states the intent at `:7` and `:12`, the rule itself is at `:205-209`, the reporting at `:273-277`, `process.exit(1)` at `:280`, the `ignoreFiles` allowlist at `:286-311`, the `dynamicallyImportedPackages` allowlist at `:222-227`, and the documented top-level-only walk limitation at `:150`.
  - `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml` — the joined-gate CI shape (`:90-100`) and the standalone dependency job (`:124`, `:133`).
  - `.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml` — the only true installed-artifact smoke in the corpus: checkout-free job (`:136`, `:148`) with the two-tier assertion (`:162` entry, `:176` deep).
  - `.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsage.ts` — `satisfies Record<Union, …>` with the enforcement intent written as a comment at the site (`:18-19`, applied at `:29`).
  - `.claude/knowledge-base/references/nango/packages/runner-sdk/package.json` — a value-imported workspace sibling declared in `dependencies` (`:13`, `:15`).
  - `.claude/knowledge-base/references/anthropic-sdk/package.json:22` and `.claude/knowledge-base/references/openai-node/package.json:22` — the `prepublishOnly` guard that unconditionally `exit 1`s.
  - `.claude/knowledge-base/references/bullmq/package.json:78-83` — `peerDependencies` + `peerDependenciesMeta.optional` for a swappable driver.
- **In-house prior art** — `packages/core/src/domain/embedders/openai-tables.ts:37`, `:47`, `:56` already use `as const satisfies Record<Union, …>` three times; `packages/core/src/domain/embedders/cohere-embedder.ts:68-75` already implements the lazy `ensureClient` + structural-interface pattern this plan applies to `openai`.
- **Audit draft ADR** — `system-design-output/adr/0012-contrato-de-optional-dependencies.md` (status `proposed`), promoted and revised by T4.1 rather than copied, per `ROADMAP-v9.md § Restrições rígidas`.

## Objective

- [ ] A static dev-vs-prod dependency linter exists, is unit-tested, and exits non-zero on the current tree with 4 findings.
- [ ] `@usetheo/rag` is declared in `packages/sdk`'s `dependencies`, the SDK value-re-exports `CONNECTOR_PROVIDERS`, and `packages/mcp/src/tools.ts:3` imports it from `@usetheo/rag-sdk`.
- [ ] `packages/core/src/contract/index.ts` exports all 9 contract slices.
- [ ] `openai` is a `peerDependenciesMeta.optional` peer, its three static imports are lazy, and a missing `openai` raises a typed error naming the package.
- [ ] `ConnectorBuilderSet` is `Record<ConnectorProvider, …>`, `confluence`/`jira` are resolved explicitly, and a contract test proves the three surfaces cannot diverge.
- [ ] A `pnpm pack` → clean-install-outside-the-workspace → two-tier import smoke passes for all three publishable packages, wired as its own CI job.
- [ ] ADR 0007 (promoted from the audit draft 0012) records the optional-dependency contract decision with alternatives and consequences.

## ADRs

### D1 — The static dependency linter is the primary gate; the pack-and-install smoke is secondary

**Decision:** implement a `checkDependencies`-style static AST check over the three publishable packages as the **primary** gate, and a `pnpm pack` + clean-install + two-tier import smoke as the **secondary** gate. Both, in that priority order.

**Rationale:** the blueprint measured (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)", E6) that the static rule finds all target defects in one run with no publish, no registry and no extra CI runner, and it reports `file:line`. The secondary gate is required because the static walk inspects only top-level import declarations and therefore cannot see `await import()` — precisely the shape T1.3 introduces. Compliance: `.claude/rules/testing.md § 2` places the linter in the fast unit tier and the smoke in the slow E2E tier, which is the correct pyramid shape; Unbreakable Rule 9 (Don't Reinvent) is honored because the rule is borrowed from a battle-tested peer rather than invented.

**Alternatives considered:** (a) *publint + attw only* — rejected: every peer invocation analyses a tarball or a `dist` directory in isolation and never installs it, so a missing `dependencies` entry cannot manifest to the analyser; decisively, the peer that runs both analysers **still** maintains the bespoke script (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 3 — Tools"). They would catch the SDK type leak but not BND-1. (b) *Only the pack-and-install job as the gate* — rejected as primary: slowest signal, needs careful tarball wiring, and reports a stack trace rather than a `file:line`. (c) *Publish preview packages per commit and install them back* — rejected: publishing to verify inverts the risk this milestone exists to remove.

**Consequences:** a gate that fails within seconds locally and in CI, before anything is published. Cost: the linter's ignore/dynamic allowlists become maintained artifacts, and the smoke job adds ~1–2 min to CI.

### D2 — Close the SDK's dependency block first; it unlocks the recommended BND-1 remedy

**Decision (revised in v1.1 per EC-1):** move `@usetheo/rag` from `devDependencies` to `dependencies` in the SDK; have the SDK **type**-re-export `ConnectorProvider`/`ConnectParams` from core and declare the runtime array **locally** as `as const satisfies readonly ConnectorProvider[]`; repoint the MCP import at `@usetheo/rag-sdk`.

**Rationale:** the SDK's published declaration files already reference 8 core subpaths across 10 files while the manifest declares an empty `dependencies` block, measured as 10 × `TS2307` in a real consumer (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)", E5). The SDK must therefore carry the dependency regardless of BND-1, simply to be typecheckable — that half of v1.0's decision stands.

What v1.0 got wrong, and EC-1 caught: a **value** re-export would put `export { CONNECTOR_PROVIDERS } from '@usetheo/rag/contract/connector'` into the SDK's emitted `dist/index.js`, and `packages/core/package.json:128-133` publishes only `src/**/*.ts` with every `exports` `default` condition pointing at a `.ts` file. Node does not type-strip inside `node_modules`, so that specifier is unloadable — BND-1 would be relocated from `mcp` to `sdk`, not fixed. The type-only imports work today precisely because they are erased and never reach runtime.

The corrected shape is the corpus's own answer for two surfaces that cannot import each other at runtime: bind both copies to one shared type and enforce conformance with `satisfies` (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests"; `.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:55`, `:60` for the free-floating tuple assertion). The array is declared once in the SDK, the union is imported as a type from core, and a divergence is a **compile error** — so this is not the duplication that D5 rejects, it is the same single-source-of-truth mechanism expressed at the type level. Compliance: `.claude/rules/architecture.md § 1`; `.claude/rules/parsimony-ladder.md` rung 5 (three lines beat restructuring core's publish shape).

**Deferred, deliberately:** making core ship a compiled `dist` would allow a true value re-export and is arguably the better long-term answer. It changes the package's publish shape, its `exports` map and its build wiring — a second risk dimension, which `ROADMAP-v9.md § Restrições rígidas` forbids bundling into one milestone. Recorded in § Deliberately out of scope.

**Alternatives considered:** (a) *promote `@usetheo/rag` to a dependency of MCP* — rejected: creates the `mcp → core` edge the topology deliberately avoids (`ROADMAP-v9.md § M0 Top risks`) and leaves the SDK type leak unfixed; and it would fail for the same source-shipping reason EC-1 identified, since MCP's `dist/tools.js` would still name a `.ts`-resolving specifier. (b) *duplicate the enum inside the SDK with no type binding* — rejected: **that** is DEL-17 recurring one package over. The adopted shape is not this: the array is bound to the core-owned `ConnectorProvider` union by `satisfies`, so drift is a compile error rather than a silent divergence. (c) *publish the contract slice as a fourth package* — rejected as premature per `.claude/rules/parsimony-ladder.md` rung 1; it solves a problem the SDK route already solves at the cost of another published artifact. (d) *declare core as a `peerDependency` of the SDK* — rejected: the corpus reserves optional peers for genuinely swappable third-party providers, never for a first-party contract package the consumer cannot supply.

**Consequences:** one new **declared** edge `sdk → core`, needed for type resolution; at runtime the SDK's emitted JS still names no core specifier, so the edge cannot fail at import time. The SDK stops being "zero runtime dependencies" — its package description must be corrected in the same commit, or the manifest starts lying (the exact failure mode this milestone exists to kill). The SDK gains a 14-entry literal that a compile error keeps synchronized with core's union; the `satisfies` site must carry a comment explaining why, per D5's own lesson.

### D3 — Close the barrel omission as hygiene, explicitly NOT as the BND-1 remedy

**Decision:** add the ninth slice export to the contract barrel, and record in the commit message and the CHANGELOG that this is hygiene, not the BND-1 fix.

**Rationale:** the barrel exports 8 of 9 slices (`packages/core/src/contract/index.ts`) while `connector/` exists on disk with a public `./contract/connector` subpath export; the omission is what pushed MCP to the deep subpath in the first place. But fixing the barrel does **not** fix BND-1 — `@usetheo/rag` would still be absent from MCP's `dependencies` and the runtime failure would reproduce identically. Conflating the two is the trap the roadmap's own `[BND-10 — causa-raiz de BND-1]` note risks. No rationale for the omission was found in the code or the git history, which makes it an accident rather than a decision.

**Alternatives considered:** (a) *keep the barrel at 8 slices and record the reason in an ADR* — the DoD explicitly permits this; rejected because there is no reason to record. (b) *remove the `./contract/connector` subpath export instead* — rejected: the SDK legitimately consumes it at `packages/sdk/src/resources/connectors.ts:9`.

**Consequences:** the barrel becomes complete and the "why is connector special?" question disappears. No behavioural change; the added export is additive to the public surface, so it cannot break a consumer.

### D4 — Express `openai` as an optional peer and isolate it, rather than moving it to `dependencies`

**Decision:** convert `openai` from `optionalDependencies` to `peerDependencies` + `peerDependenciesMeta: { openai: { optional: true } }`; convert the three static value imports to lazy `await import` behind a shared typed loader; and replace the remaining `openai` **type** references in public option types with hand-written structural interfaces.

**Rationale:** the census is decisive — `optionalDependencies` is used by 0 of 238 reference manifests, while `peerDependenciesMeta.optional` is used by 7 independent projects; and an optional peer is **never** also in `dependencies` (0 of 18 entries) (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 2 — Dependencies"). So "just move `openai` to `dependencies`" — the DoD's stated alternative — would contradict the entire corpus and force every consumer to install a provider most will not use. theo-rag already has the lazy pattern in six siblings (`packages/core/src/domain/embedders/cohere-embedder.ts:68-75` is the template). The structural-interface half matters specifically because `@usetheo/rag` **ships source**: a consumer without `openai` installed typechecks our `.ts` files, so a surviving `import type … from 'openai'` breaks them exactly as the SDK's leak does. Compliance: `.claude/rules/error-handling.md § 2` requires a typed error with context rather than a bare `ERR_MODULE_NOT_FOUND`; the corpus supplies no prior art for the helpful-error path, so this is a deliberate divergence recorded here rather than an accidental one.

**Alternatives considered:** (a) *move `openai` to `dependencies`* — rejected on the 0/18 census plus the product consequence (every consumer pays for a provider most will never construct). (b) *subpath-export isolation instead of lazy import* — arguably stronger, but rejected for M0 as the larger change: it restructures the core package's public surface, whereas the lazy import matches six siblings already in the tree and is the smaller diff (`.claude/rules/parsimony-ladder.md` rung 5). Recorded as the natural follow-up if the provider surface grows. (c) *never name the module at all (caller-supplied client only)* — the strongest isolation in the corpus, but it removes the default-construction path from three public factories, which is a breaking API change and out of M0's scope. (d) *accept the raw `ERR_MODULE_NOT_FOUND` as all four peers do* — rejected: `.claude/rules/error-handling.md § 2` is a project rule and the peers' silence is not evidence that silence is right.

**Consequences:** `pnpm install --no-optional` followed by a public barrel import stops throwing, and a consumer who genuinely lacks `openai` gets a message naming the package to install. Cost: three factories gain an internal `ensureClient` indirection, and the peer declaration means package managers will warn about an unmet optional peer in some configurations — accepted, because a warning is honest where the current manifest is not.

### D5 — Make the connector registry drift a compile error via `satisfies Record<ConnectorProvider, …>`

**Decision:** type the worker's builder set as `Record<ConnectorProvider, (credentialMaterial: string) => Connector>`, resolve `confluence`/`jira` explicitly by adding them to `CONNECTOR_PROVIDERS`, and add a runtime parity contract test for the HTTP route-registration loop, which is not type-bound to the enum.

**Rationale:** the drift is measured — the builder interface has 14 literal keys (`packages/api/src/worker.ts:621-646`) while `CONNECTOR_PROVIDERS` has 12 (`packages/core/src/contract/connector/connect-params.ts:4-16`), delta exactly `confluence` + `jira`, and `packages/api/src/server/handlers/connectors.ts:570` serves both over HTTP. The reference implementation converts exactly this into a compile error at the consumer that forgot to wire it, with the intent written as a comment at the site. Decisively for KISS: theo-rag already uses `as const satisfies Record<Union, …>` three times in `packages/core/src/domain/embedders/openai-tables.ts` — this applies an in-house idiom rather than importing a foreign one.

**Alternatives considered:** (a) *a runtime parity test as the primary mechanism* — rejected as primary: the blueprint found **no** cross-package runtime parity test in the entire corpus, and a compile error is strictly earlier and cannot be forgotten. Adopted as a **companion** for the route loop only. (b) *the exhaustive-`never` switch idiom* — appropriate only where a `switch` is unavoidable; the builder set is an object, so `Record` fits better. (c) *remove `confluence`/`jira` from the HTTP surface instead of adding them to the enum* — rejected: both routes are live and registered (`packages/api/src/server/handlers/connectors.ts:570`); removing a served surface is a public break that M0 has no mandate for, whereas adding two enum members is additive.

**Consequences:** adding a provider to the enum without a builder becomes a `tsc` failure naming the missing key. `confluence`/`jira` become reachable from the SDK and the MCP tool schema — an additive public-surface change. Per the reference's own lesson, the `satisfies` site must carry a comment explaining why it exists, or a future contributor will "simplify" the gate away.

### D6 — Use `pnpm pack`, never `npm pack`, and make publishing from the repo root impossible

**Decision:** every packaging gate uses `pnpm pack`; add a `prepublishOnly` guard to all three publishable packages before the first npm-publish job is ever written.

**Rationale:** E2/E3 measured the difference — `npm pack` leaves the workspace protocol in the manifest and `npm install` then fails with `EUNSUPPORTEDPROTOCOL` before any import is attempted, masking BND-1 behind a tooling error; `pnpm pack` performs the rewrite. The corpus corroborates that the rewrite is the package manager's job. For the guard, an unconditional `exit 1` in `prepublishOnly` converts a convention into a mechanical invariant. Compliance: `.claude/rules/parsimony-ladder.md` rung 2/3 — do not hand-roll a rewriter the package manager already ships.

**Alternatives considered:** (a) *keep `npm pack` and pre-rewrite the manifest ourselves* — rejected as reinventing a package-manager feature (Unbreakable Rule 9); the reference project that hand-rolls a rewriter is the cautionary example, since its script structurally cannot handle workspace specifiers. (b) *no publish guard* — rejected: theo-rag has no npm-publish job today, so the moment before the first one is written is exactly when the invariant gets encoded, before habits form.

**Consequences:** the gate is pnpm-native, consistent with the repo's `pnpm-workspace.yaml`. Anyone writing the future publish job must consciously route around the guard, which is the point.

### D7 — Both gate scripts live in `packages/core/scripts/`, not at the workspace root

**Decision:** place `check-dependencies.ts` and `pack-smoke.ts` under `packages/core/scripts/`, expose them as `test:deps` / `test:pack` scripts of `@usetheo/rag`, and alias both from the workspace root.

**Rationale:** the scripts need the TypeScript compiler API and a TS runner. `packages/core` already declares `typescript` and `tsx` in its `devDependencies`, while the workspace root declares **no** `devDependencies` at all and describes itself as carrying no deps. Reusing an already-installed dependency is `.claude/rules/parsimony-ladder.md` rung 4; adding `typescript` + `tsx` to the root purely to relocate a file would be the redundant-dependency anti-pattern the same rule names. The reference implementation places its equivalent script inside a package (`packages/inngest/scripts/`) for the same reason. `packages/core`'s `files` array publishes only `src/**/*.ts`, so `scripts/` never reaches the tarball.

**Alternatives considered:** (a) *workspace-root `scripts/` with new root devDependencies* — rejected on rung 4 and because it contradicts the root manifest's stated invariant. (b) *a fourth private workspace package for tooling* — rejected on rung 1 (YAGNI); two files do not need a package. (c) *plain JavaScript at the root with no TypeScript dependency* — rejected: the `DevOnly` rule needs a real parser to distinguish type-only from value imports, and hand-rolling one is a Rule 9 violation.

**Consequences:** the audit scope is a parameter of the script rather than a property of its location — the script must be given the three package roots explicitly, and a future fourth publishable package must be added to that list. T0.1 makes that list derive from the workspace manifest instead of being hard-coded, so the omission cannot happen silently.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The static linter's top-level-only walk cannot see `await import()`, and T1.3 deliberately introduces three of them — a false-negative window opens exactly where this plan writes new code | High | The secondary pack-smoke gate (T3.1) **runs** the deep subtree; additionally the linter maintains an explicit `dynamicallyImportedPackages` allowlist so a dynamically-imported package that is in no manifest block at all still fails | T0.1 + T3.1 |
| `@usetheo/rag-sdk` stops being "zero runtime dependencies", which its own `description` field advertises | Medium | T1.1 corrects the description in the same commit; the CHANGELOG records the edge under `§ Changed`. A manifest that lies is the exact defect class M0 exists to close, so leaving the old wording would be self-defeating | T1.1 |
| Adding `confluence` + `jira` to `CONNECTOR_PROVIDERS` widens the public enum, the SDK union and the MCP tool schema | Medium | Additive-only (no member removed), so no consumer breaks; the `ConnectParams` union arm for both providers must match the live route body (`packages/api/src/server/handlers/connectors.ts:570` — Atlassian refresh axis), asserted by the T2.2 parity test | T2.1 |
| `peerDependenciesMeta.optional` makes some package managers emit unmet-peer warnings where `optionalDependencies` was silent | Low | Accepted and documented in ADR 0007 — a warning is honest; the current silence is not. The `--no-optional` CI job proves the runtime path is genuinely clean | T1.3 |
| The pack-smoke job is the slowest gate and depends on the network (pnpm store / registry for third-party deps of the tarballs) | Medium | Run it as a **separate** CI job so it cannot slow the per-commit feedback loop; use the pnpm store cache; on network failure the job fails loudly rather than being skipped (a skipped gate that reports green is the documented anti-pattern from the blueprint's counter-example) | T3.2 |
| `packages/api/src/worker.ts` is 1165 LoC — already far over the 500-LoC budget in `.claude/rules/architecture.md` | Medium | T2.1 must be **net-neutral-or-negative** on that file: the 14-line hand-written interface is replaced by a `Record<ConnectorProvider, …>` type alias, which is strictly shorter. Full remediation of the file's size is explicitly out of M0's scope and is recorded as an unresolved question | T2.1 |
| The SDK now owns a second copy of the provider list (v1.1, EC-1) — a reader who does not notice the `satisfies` binding will read it as the duplication D5 exists to forbid | Medium | Both `satisfies` assertions plus a mandatory intent comment at the site; a `*.test-d.ts` exhaustiveness test; and the D2 rationale spelling out why a value re-export is impossible against a `.ts`-shipping package. If core ever ships `dist` (Q5), collapse this back into a real re-export | T1.1 |
| `@usetheo/rag`'s source-shipping shape makes every type-only dependency part of its public surface — more `@types/*` promotions are likely to surface once T0.1 actually runs | Medium | T0.1's acceptance criterion records the **measured** baseline rather than the predicted count; `ROADMAP-v9.md § M0 Top risks` (2) already declares that gate-discovered defects enter this milestone's scope. The moves are one-line manifest edits | T1.3 |
| Two gates plus new contract tests raise the CI surface a contributor must keep green; a flaky pack-smoke would be worse than no gate | Medium | The smoke asserts only deterministic import/dispatch behavior — no network calls to OpenAI, no database. Any non-determinism found during T3.1 is a bug in the scenario, fixed there per `.claude/rules/testing.md § 3` (flaky tests are bugs) | T3.1 |

## Unresolved Questions

- Q1 — **Does `packages/api/src/worker.ts` (1165 LoC) get split as part of this milestone?** The file already violates the 500-LoC budget and T2.1 touches it. Working assumption: **no** — M0's mandate is packaging integrity, and a 1165-line split is a second, unrelated risk dimension, which `ROADMAP-v9.md § Restrições rígidas` ("um milestone, um release cut") forbids bundling. T2.1 must not increase the file's length. To be confirmed by `/edge-case-plan`.
- Q2 — **Do `confluence` and `jira` belong in `CONNECTOR_PROVIDERS`, or do the HTTP routes get withdrawn?** D5 chose to add them because both routes are live and additive change is safer than removal. The choice is a product decision recorded, not measured; if the routes are known-dead, the opposite choice is cheaper. Needs a human confirmation before T2.1 commits.
- Q3 — **Do publint and attw produce usable output against a source-shipping package?** Blueprint recommendation 7 flags that every peer ships compiled `dist/` while `@usetheo/rag` ships `src/**/*.ts`, so the analysers risk emitting noise. Deliberately **not** planned into M0 (see § Deliberately out of scope); the question stays open for a follow-up.
- Q4 — **Are there external consumers of these packages whose typecheck the new `sdk → core` edge disturbs?** E1 measured 404 on the registry for all three names, so the answer is almost certainly "none". Recorded rather than assumed, because "almost certainly" is not "measured".
- Q5 — **Does `@usetheo/rag` switch to shipping a compiled `dist` rather than `.ts` source?** Raised by EC-1: the source-shipping shape is what makes a value re-export unloadable, forces the TypeScript consumer harness in T3.1, and makes every type-only dependency part of the public surface (EC-2). Working assumption for M0: **keep source-shipping** — the v1.1 design handles it correctly and changing the publish shape is a second risk dimension. The question is genuinely open for a later v9 milestone and deserves its own ADR.

## Dependencies

No new third-party dependency is introduced by this plan. Every tool the two gates need is already installed in the workspace — this is the `.claude/rules/parsimony-ladder.md` rung 4 outcome, deliberately reached (D7).

| Package | Version (pinned) | Block | Change in this plan | Rule 9 — why not hand-rolled / why this one |
|---|---|---|---|---|
| `typescript` | `^5.4.0` (already in `packages/core` devDependencies) | devDependencies | none — reused | The `DevOnly` rule must distinguish type-only from value imports; that requires a real parser. Hand-rolling one is the canonical Rule 9 violation. The compiler API is already present. |
| `tsx` | `^4.19.0` (already in `packages/core` devDependencies) | devDependencies | none — reused | TS runner for both gate scripts. Already installed; adding a second runner would be the redundant-dependency anti-pattern (rung 4). |
| `vitest` | `^4.0.0` (already in every package) | devDependencies | none — reused | Test runner for the new unit + contract tests. Project standard. |
| `@usetheo/rag` | `workspace:*` | `packages/sdk` **dependencies** (moved from devDependencies) | **moved** by T1.1 | First-party contract package; a value-imported sibling belongs in `dependencies` per the corpus. Not a new dependency — a relocation of an existing declaration. |
| `@usetheo/rag` | `workspace:*` | `packages/mcp` devDependencies | **removed** by T1.1 | The single import that justified it is repointed at `@usetheo/rag-sdk`; leaving the declaration would keep the `mcp → core` edge alive on paper. |
| `openai` | `^6.41.0` | `packages/core` **peerDependencies + peerDependenciesMeta.optional** (moved from optionalDependencies) | **moved** by T1.3 | Not a new dependency — a relocation to the block the 238-manifest census says the ecosystem actually uses for this shape (0 uses of `optionalDependencies`, 7 of `peerDependenciesMeta.optional`). |
| `@types/hast` | `^3.0.4` | `packages/core` **dependencies** (moved from devDependencies) | **moved** by T1.3 step 6b (EC-2) | Not a new dependency — a relocation. Core ships `.ts` source, so a consumer typechecking it needs the `hast` types that `rehype-html-loader.ts:1` and `html-extractor.ts:11` reference. Hand-writing the types instead would be a Rule 9 violation. |
| `@types/mdast` | `^4.0.4` | `packages/core` **dependencies** (moved from devDependencies) | **moved** by T1.3 step 6b (EC-2) | Same reasoning, for `remark-md-loader.ts:1` and `markdown-extractor.ts:13`. |
| `@types/papaparse` | `^5.3.0` | `packages/core` **dependencies** (moved from devDependencies) | **moved** by T1.3 step 6b (EC-2) | Same reasoning, for `csv-loader.ts:7`. Note `papaparse` itself stays an optional runtime provider; only its **types** become unconditionally required by the shipped source. |
| `pnpm` | `10.34.4` (pinned in root `packageManager`) | tooling | none — reused | `pnpm pack` performs the workspace→semver rewrite that `npm pack` does not (E2/E3). Hand-rolling the rewrite is explicitly rejected in D6. |

CVE posture: no version bump and no new package is proposed, so this plan introduces no new CVE surface. `/deps-audit` scans the existing manifests unchanged.

## Dependency Graph

```
Phase 0 (the gate lands FIRST, RED against the current tree)
   │
   ├──────────────┬──────────────┐
   ▼              ▼              ▼
Phase 1        Phase 2        (Phase 1 and Phase 2 are independent —
(defects the   (registry       they touch disjoint files and run
 gate flags)    drift)         in parallel once Phase 0 is green)
   │              │
   └──────┬───────┘
          ▼
       Phase 3 (pack + clean-install smoke — needs the fixed manifests
          │      from Phase 1 to be able to pass)
          ▼
       Phase 4 (ADR promotion + CHANGELOG — records the decisions the
          │      previous phases executed)
          ▼
    Final Phase: Integration Validation
```

- **Phase 0 blocks everything.** The linter must exist and go RED against the current tree before any fix lands — it is the instrument that proves the fixes worked. Sequencing it after the fixes would make it unfalsifiable.
- **Phase 1 ∥ Phase 2.** Phase 1 touches `packages/sdk`, `packages/mcp` and `packages/core/src/{contract,domain}`; Phase 2 touches `packages/api/src/worker.ts` and `packages/core/src/contract/connector/`. The single shared file is `connect-params.ts`, edited only by T2.1.
- **Phase 3 requires Phase 1.** The smoke cannot pass while the SDK's `dependencies` block is empty.
- **Phase 4 requires Phases 1–3.** An ADR that records a decision not yet executed is a proposal, not a record.

---

## Phase 0: The gate lands first and goes RED

**Objective:** ship a static dev-vs-prod dependency linter that fails on the current tree, so every subsequent fix has an instrument that proves it.

### T0.1 — Build the dev-vs-prod dependency linter

#### Objective

Create `packages/core/scripts/check-dependencies.ts`: walk every shipped source file of each publishable package with the TypeScript compiler API, resolve each non-relative, non-builtin import specifier against that package's manifest, and classify it as `Missing`, `MissingTypes` or `DevOnly`. Exit `1` with a `file:line` report when any finding exists.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** implements the linter script plus its unit tests, and derives the list of packages to audit from the workspace rather than hard-coding it. It does **not** fix any defect — on the current tree it is expected to exit `1`.

**Why it is necessary now:** per D1 this is M0's primary gate, and per the plan's ordering constraint it must precede the fixes so it is falsifiable. the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" E6 already ran this rule against theo-rag and measured exactly the findings this task's RED test asserts, so the expected output is known before a line is written — that is what makes the RED test executable rather than aspirational.

#### Evidence

- The rule to implement, verbatim from the peer: `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:205-209` (`DevOnly` classification), with intent stated at `:7` and `:12`, reporting at `:273-277`, and `process.exit(1)` at `:280`.
- The documented limitation this task must reproduce and compensate for: the peer walks only top-level nodes (`.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:150`), hence its `dynamicallyImportedPackages` allowlist at `:222-227` and `ignoreFiles` at `:286-311`.
- The measured expected findings on this repo: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" row E6 — `@usetheo/rag` value-imported from devDependencies ×1 in mcp, `@usetheo/rag` type-only from devDependencies ×7 in sdk, `openai` value-imported from optionalDependencies ×3 in core.
- The current manifests that produce those findings: `packages/mcp/package.json` (`@usetheo/rag` under `devDependencies`), `packages/sdk/package.json:33` (`"dependencies": {}`), `packages/core/package.json` (`openai` under `optionalDependencies`).
- Why no existing CI step can see this: `.github/workflows/ci.yml:49-56` runs only workspace-resolved commands.

#### Files to edit

```
packages/core/scripts/check-dependencies.ts (NEW) — the linter: workspace discovery, TS-API import walk, classification, reporting, exit code
packages/core/scripts/check-dependencies.test.ts (NEW) — RED tests first: fixture manifests + fixture sources per classification
packages/core/package.json — add "test:deps" script; no dependency change
package.json (workspace root) — add "test:deps" alias delegating to the core package
```

#### Deep file dependency analysis

- **`packages/core/scripts/check-dependencies.ts` (NEW)** — no file depends on it at creation time; T0.2 wires it into CI and T1.x/T2.x consume its verdict. It imports only `typescript` and `node:fs`/`node:path`, both already available (Baseline Context row: `packages/core/package.json`, devDependencies `typescript ^5.4.0`).
- **`packages/core/scripts/check-dependencies.test.ts` (NEW)** — must be picked up by `packages/core/vitest.contract.config.ts`, whose `include` is `['src/**/*.test.ts', 'tests/unit/**/*.test.ts', …]`. **`scripts/` is not in that list**, so this task MUST add `'scripts/**/*.test.ts'` to the `include` array in the same commit, or the tests silently never run — a green-but-empty suite is the exact anti-pattern the blueprint's counter-example documents.
- **`packages/core/package.json`** — gains one `scripts` entry. Baseline row notes the `exports` map and `files` array must not change; adding a script touches neither.
- **`package.json` (workspace root)** — gains one `scripts` entry. Its stated invariant ("carries no runtime deps") is preserved because no dependency block is touched (D7).

#### Deep Dives

- **Package discovery.** Read `pnpm-workspace.yaml` / the root `workspaces` glob, load every matching `package.json`, and keep those **without** `private: true`. Discovery yields exactly three today and cannot silently miss a fourth (D7 consequence). Note: a discovered package with no `files` array is a finding in itself (it would publish everything) — report it as `Missing` metadata rather than crashing.
- **Which files count as "shipped".** For a package with `files: ["dist"]` the shipped inputs are the sources its build compiles (`src/**/*.ts`, excluding `*.test.ts` / `__tests__/`). For `@usetheo/rag`, which ships `src/**/*.ts` directly, the shipped set is the `files` glob minus its own negations. Tests, fixtures and `scripts/` are never shipped and must be excluded — auditing a test file would produce noise findings for `vitest`.
- **Classification (mirrors the peer at `:200-209`).** Given a bare specifier `m` and the package manifest:
  - `m` in `dependencies` → OK.
  - `m` in `peerDependencies` → OK (declared, consumer-supplied).
  - `m` not in `dependencies`/`peerDependencies` but in `devDependencies` → **`DevOnly`**.
  - `m` not in `dependencies`/`peerDependencies` but in `optionalDependencies` **and imported as a value** → **`DevOnly`** (same class: the manifest promises the package works without it, while the import makes it mandatory). Type-only from `optionalDependencies` is OK.
  - `m` in no block at all, but `@types/m` (or the scoped mangling `@types/scope__name`) is in **any** block, and the import is **type-only** → OK. **Added in v1.1 per EC-2** — without this rule the gate false-positives on five shipped core files (`packages/core/src/domain/loaders/rehype-html-loader.ts:1`, `remark-md-loader.ts:1`, `csv-loader.ts:7`, `packages/core/src/domain/elements/html-extractor.ts:11`, `markdown-extractor.ts:13`) whose types come from `@types/hast` / `@types/mdast` / `@types/papaparse`.
  - `m` in no block at all → **`Missing`** (value import) or **`MissingTypes`** (type-only import).
  - **Type-only imports are load-bearing for a source-shipping package.** For a package whose `files` publishes `.ts` (i.e. `@usetheo/rag`), a type-only specifier satisfied only by a **devDependency** is still a `DevOnly` finding, because the consumer typechecks our source. For a package that ships compiled `dist` with emitted `.d.ts` (the SDK, MCP), the same reasoning applies to whatever the `.d.ts` references. The rule therefore does not weaken by package shape — it is uniform, which is what E5 taught.
- **Type-only vs value.** An `import type { X } from 'm'` and an `import { type X } from 'm'` where **every** named binding carries the inline modifier are type-only. A default import, a namespace import, a side-effect import (`import 'm'`), or any binding without `type` is a value import. The type-vs-value distinction is the whole point of the rule and must be unit-tested in both directions.
- **Subpath specifiers.** `@usetheo/rag/contract/connector` must resolve to the package name `@usetheo/rag`; `node:fs` and bare builtins (`fs`, `path`, …) are filtered out; relative specifiers are skipped.
- **Dynamic imports.** The AST walk is top-level-only, matching the peer. To avoid the false-negative that opens in T1.3, the script additionally does a **whole-file** scan for `await import('<bare-specifier>')` and classifies those specifiers too, treating them as **value** imports for the `Missing` check but as satisfied by `peerDependencies`/`optionalDependencies` for the `DevOnly` check. The whole-file scan is the one deliberate divergence from the peer, and it exists because this repository's optional-provider idiom *is* `await import` (six existing siblings).
- **Invariants.** The script never writes to any file. It never network-calls. Its exit code is `0` (no findings) or `1` (≥ 1 finding); any other exit is a crash and must surface the stack.
- **Edge cases:** a package with an empty `dependencies` object (the SDK today) must not be treated as "no manifest"; a workspace specifier (`workspace:*`) counts as a declared version; a file that fails to parse must fail the run loudly, never be skipped silently.

#### Pseudo-code / Signatures

```pseudocode
type Issue = { pkg: string, specifier: string, kind: 'Missing'|'MissingTypes'|'DevOnly',
               typeOnly: boolean, sites: Array<{file: string, line: number}> }

function checkDependencies(workspaceRoot: string): Issue[]
  packages = discoverPublishablePackages(workspaceRoot)      -- private:true excluded
  issues = []
  for pkg in packages:
    manifest = readManifest(pkg)
    for file in shippedSourceFiles(pkg):                      -- excludes tests + scripts
      for imp in topLevelImports(file) + dynamicImports(file):
        name = packageNameOf(imp.specifier)                   -- '@usetheo/rag/contract/x' -> '@usetheo/rag'
        if isBuiltin(name) or isRelative(imp.specifier): continue
        kind = classify(name, imp.typeOnly, manifest)
        if kind: issues.push({...})
  return issues

function main()
  issues = checkDependencies(repoRoot())
  if issues.isEmpty(): print('dependency check: OK (N packages audited)'); exit 0
  for issue in issues: print(`${issue.kind}  ${issue.pkg}  ${issue.specifier} (${issue.typeOnly ? 'type' : 'value'})`)
                       for site in issue.sites: print(`    ${site.file}:${site.line}`)
  exit 1

# Example — current tree
input:  repo at ed5faac
output: exit 1
        DevOnly  @usetheo/rag-mcp  @usetheo/rag (value)
            packages/mcp/src/tools.ts:3
        DevOnly  @usetheo/rag-sdk  @usetheo/rag (type)
            packages/sdk/src/types.ts:9 ... (10 files)
        DevOnly  @usetheo/rag       openai (value)
            packages/core/src/domain/embedders/openai-embedder.ts:29 ... (3 files)
```

#### Tasks

1. Add `'scripts/**/*.test.ts'` to the `include` array of `packages/core/vitest.contract.config.ts`, and assert with a deliberately-failing placeholder that the new path is picked up before writing anything else.
2. Write the RED unit tests against in-memory/tmpdir fixture packages, one per classification and one per type-only/value axis.
3. Implement workspace discovery (non-`private` packages only) and shipped-file resolution.
4. Implement the top-level import walk with the TypeScript compiler API, extracting specifier + line + type-only flag.
5. Implement the whole-file `await import('…')` scan and merge its specifiers into the same classification pipeline.
6. Implement `classify()` per the Deep Dives table, including the `optionalDependencies` + value-import → `DevOnly` rule.
7. Implement the report renderer (`kind  pkg  specifier (type|value)` + indented `file:line` sites) and the exit code.
8. Add `"test:deps": "tsx scripts/check-dependencies.ts"` to `packages/core/package.json` and `"test:deps": "pnpm --filter @usetheo/rag run test:deps"` to the root manifest.
9. Run it against the real tree and record the output verbatim in the commit message — this is the RED evidence for Phases 1 and 2.

#### TDD

```
RED:     test_classifies_value_import_from_devDependencies_as_DevOnly() — fixture pkg declaring 'lodash' only in devDependencies, source `import _ from 'lodash'`; asserts one issue with kind==='DevOnly' && typeOnly===false
RED:     test_classifies_type_only_import_from_devDependencies_as_DevOnly() — same fixture, source `import type { X } from 'lodash'`; asserts kind==='DevOnly' && typeOnly===true
RED:     test_accepts_value_import_declared_in_dependencies() — fixture declaring 'lodash' in dependencies; asserts issues.length === 0
RED:     test_accepts_value_import_declared_in_peerDependencies() — fixture declaring 'lodash' in peerDependencies; asserts issues.length === 0
RED:     test_flags_value_import_from_optionalDependencies_as_DevOnly() — fixture declaring 'openai' in optionalDependencies, source `import OpenAI from 'openai'`; asserts kind==='DevOnly'
RED:     test_accepts_type_only_import_from_optionalDependencies() — same fixture, source `import type { ClientOptions } from 'openai'`; asserts issues.length === 0
RED:     test_classifies_undeclared_specifier_as_Missing() — source imports 'nowhere'; asserts kind==='Missing'
RED:     test_classifies_undeclared_type_only_specifier_as_MissingTypes() — `import type {X} from 'nowhere'`; asserts kind==='MissingTypes'
RED:     test_resolves_subpath_specifier_to_package_name() — source `import {A} from '@scope/pkg/deep/path'` with '@scope/pkg' in devDependencies; asserts the issue's specifier is '@scope/pkg'
RED:     test_ignores_node_builtins_and_relative_specifiers() — source imports 'node:fs', 'path' and './sibling.js'; asserts issues.length === 0
RED:     test_accepts_a_type_only_import_satisfied_by_an_at_types_package() — fixture declaring '@types/hast' in dependencies and source `import type { Root } from 'hast'`; asserts issues.length === 0 (EC-2)
RED:     test_flags_a_value_import_that_only_has_an_at_types_package() — same fixture, source `import { parse } from 'hast'`; asserts kind === 'Missing' (types do not satisfy a runtime need)
RED:     test_classifies_a_re_export_from_a_devDependency_as_DevOnly() — source `export { x } from 'lodash'` with lodash in devDependencies only; asserts kind === 'DevOnly' && typeOnly === false (EC-5: a re-export declaration carries a real runtime specifier the import-only walk misses)
RED:     test_classifies_export_type_from_as_type_only() — source `export type { X } from 'lodash'`; asserts typeOnly === true
RED:     test_treats_the_first_string_literal_argument_of_loadOptionalModule_as_a_specifier() — source `await loadOptionalModule('nowhere', 'cap')`; asserts kind === 'Missing' (EC-6: T1.3 centralises every dynamic import behind a variable specifier, blinding the literal-only scan)
RED:     test_detects_bare_specifier_inside_await_import() — source `async function f(){ const m = await import('nowhere'); }`; asserts kind==='Missing' (closes the peer's documented top-level-only gap)
RED:     test_excludes_private_packages_from_the_audit() — fixture workspace with a `private: true` package containing a DevOnly violation; asserts it is not reported
RED:     test_excludes_test_files_from_the_audit() — fixture with `src/a.test.ts` importing 'vitest' (a devDependency); asserts issues.length === 0
RED:     test_reports_every_site_of_a_repeated_specifier() — three files import the same DevOnly package; asserts one issue with sites.length === 3
RED:     test_exits_1_when_issues_exist_and_0_when_clean() — drives main() with both fixtures; asserts the exit codes
RED:     test_fails_loudly_on_an_unparseable_source_file() — fixture with syntactically invalid TS; asserts it throws a typed error naming the file, never silently skips it (negative case per rules/testing.md § 4.1)
GREEN:   Implement packages/core/scripts/check-dependencies.ts to satisfy all of the above
REFACTOR: Extract classify() and packageNameOf() as pure exported functions so each is unit-addressable; keep the file ≤ 500 LoC (split reporting into a sibling module if it grows past)
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests

(none — single-threaded)

The linter is a synchronous, single-pass file walk with no shared mutable state across workers and no async I/O beyond `tsx` module loading.

#### Acceptance Criteria

- [ ] `pnpm test:deps` executed against the tree at `ed5faac` exits `1` and its stdout names, at minimum, the measured defect sites: `packages/mcp/src/tools.ts:3`, the 10 SDK type-import sites, the 3 `openai` sites in `packages/core/src/domain/`, and the `@types`-backed sites from EC-2 that survive the `@types/X` rule (`hast`, `mdast`, `papaparse` are satisfied by that rule and must **not** appear; anything else that appears is a genuine new finding and enters scope per `ROADMAP-v9.md § M0 Top risks` (2)).
- [ ] The full RED output is recorded verbatim in the commit body as the exact baseline — the count is **measured**, not predicted, because T0.1's own run is the first honest measurement of it.
- [ ] `pnpm --filter @usetheo/rag test` runs the 16 RED tests above (proven by the reported test count increasing by ≥ 16, not by the suite merely staying green).
- [ ] The script writes no file and makes no network call (asserted by review of its imports: only `typescript`, `node:fs`, `node:path`).
- [ ] Pass: complexity — `npx eslint --no-eslintrc --rule '{"complexity":["error",10]}' <changed files>` exits `0` (every function under 10).
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files.
- [ ] Pass: size — `packages/core/scripts/check-dependencies.ts` ≤ 500 lines (`.claude/rules/architecture.md`).
- [ ] No new dependency appears in any manifest (`git diff` on every `package.json` shows only `scripts` entries).

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)
- [ ] The RED output of `pnpm test:deps` is pasted verbatim into the commit body as the baseline evidence Phases 1–2 will be measured against

---

### T0.2 — Wire the linter into CI as its own job

#### Objective

Add a `dependencies` job to `.github/workflows/ci.yml` that runs `pnpm test:deps`, so the gate fires on every pull request and push independently of the existing typecheck/test/build job.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** adds one CI job that installs and runs `pnpm test:deps`, separate from the `packages` job.

**Why it is necessary now:** a gate that only a developer can run by hand is a convention, not a gate. Separating it from the `packages` job matches the reference shape (`.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:124`, `:133`), where the dependency check is a standalone job so its verdict is legible in the PR checks list rather than buried in a composite step. Landing the wiring in Phase 0 — while the gate is still RED — makes the transition to green in Phases 1–2 visible in CI history.

#### Evidence

- Current CI has three steps in one job and no dependency check: `.github/workflows/ci.yml:49-56`.
- The peer's standalone job shape: `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:124` (job) and `:133` (`run: pnpm run test:deps`).
- The joined-gate discipline (both reports in one run, either failure fails the build): `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:90-100`.
- The counter-example this must not become — a job whose name claims a check its body never performs — is documented in the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests".

#### Files to edit

```
.github/workflows/ci.yml — add a `dependencies` job (checkout + pnpm + node 22 + install + pnpm test:deps)
```

#### Deep file dependency analysis

- **`.github/workflows/ci.yml`** — Baseline row: 56 LoC, last touched `78bfcf4`; the existing `packages` job must be left byte-identical (its Node-22 pin exists because the runtime image requires it, per the CHANGELOG entry for `78bfcf4`). The new job reuses the same pinned action SHAs and the same `runs-on: [self-hosted, linux, x64]` — GitHub-hosted minutes are billing-blocked org-wide, so a job that forgets this will never start.

#### Deep Dives

- The job must run on the same triggers as `packages` (the existing `on: pull_request` / `push: [develop, main]` block covers it — no trigger change).
- It needs `pnpm install --frozen-lockfile` because the linter runs through `tsx`, which lives in `packages/core`'s `node_modules`.
- It must **not** be marked `continue-on-error`. The reference uses that flag only to let two analysers both report before a final joined step hard-fails; there is one gate here, so the flag would only hide failures.
- Invariant to preserve: the `concurrency` group and `permissions: contents: read` already declared at the workflow level apply to the new job automatically; do not redeclare them per-job.

#### Tasks

1. Add a `dependencies` job with the same `runs-on`, pinned `actions/checkout`, `pnpm/action-setup` and `actions/setup-node@…` (node 22, cache pnpm) as the existing `packages` job.
2. Add `pnpm install --frozen-lockfile`.
3. Add the gate step: `- name: Dependency integrity (dev-vs-prod)` / `run: pnpm test:deps`.
4. Push and confirm the job appears in the PR checks list and is **red** at this point in the plan.

#### TDD

```
RED:     test_ci_workflow_declares_a_dependency_gate_job() — in packages/mcp/tests/contract/dependency-integrity.contract.test.ts, parse .github/workflows/ci.yml and assert `jobs.dependencies` exists AND one of its steps' `run` contains 'test:deps'
RED:     test_ci_dependency_job_is_not_continue_on_error() — asserts the job and each of its steps have no `continue-on-error: true`, so a failure cannot report green (the documented smoke-passes-while-broken anti-pattern)
RED:     test_ci_dependency_job_runs_on_the_self_hosted_runner() — asserts `runs-on` includes 'self-hosted' (a GitHub-hosted job would never start; a never-started job is indistinguishable from a passing one in some views)
GREEN:   Add the `dependencies` job to .github/workflows/ci.yml
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests

(none — single-threaded)

The tests parse a YAML file; the CI concurrency group is a platform feature already declared at workflow scope and is not code under test.

#### Acceptance Criteria

- [ ] `.github/workflows/ci.yml` contains a `dependencies` job whose step runs `pnpm test:deps`.
- [ ] The three contract assertions above pass — `pnpm --filter @usetheo/rag-mcp test` exits `0` with the new test names in its report.
- [ ] `git diff` shows the existing `packages` job unchanged.
- [ ] The `dependencies` job is observed **red** in CI at this commit — `gh run view <run-id> --json conclusion` returns `failure`, and the run URL is recorded in the commit body (the gate proving itself falsifiable).
- [ ] Pass: lint — `pnpm -r lint` zero warnings on changed files.
- [ ] Pass: size — `.github/workflows/ci.yml` ≤ 500 lines.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green (the new contract test passes; `test:deps` itself is expected red until Phase 1)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected

---

## Phase 1: Close the defects the gate flags

**Objective:** turn every `DevOnly` finding into a correctly-declared dependency, without creating the `mcp → core` edge the topology avoids.

### T1.1 — Declare `@usetheo/rag` in the SDK, own `CONNECTOR_PROVIDERS` there under a `satisfies` binding, repoint MCP

#### Objective

Move `@usetheo/rag` from `devDependencies` to `dependencies` in `packages/sdk/package.json`; in `packages/sdk/src/index.ts` re-export `ConnectorProvider`/`ConnectParams` as **types** from core and declare `CONNECTOR_PROVIDERS` locally as `as const satisfies readonly ConnectorProvider[]`; change `packages/mcp/src/tools.ts:3` to import from `@usetheo/rag-sdk`; drop `@usetheo/rag` from the MCP manifest.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** one manifest move, one type re-export plus one type-bound literal, one import rewrite, one manifest removal — plus a correction to the SDK's `description`, which currently advertises "zero runtime dependencies".

**v1.1 correction (EC-1):** v1.0 specified a **value** re-export. A value re-export cannot work — `packages/core/package.json:128-133` publishes only `src/**/*.ts` and every `exports` `default` condition targets a `.ts` file, which Node refuses to load from inside `node_modules`. A value re-export would move BND-1 from `mcp` to `sdk` rather than closing it. The type-bound local literal keeps the runtime graph free of any core specifier while a compile error still prevents divergence.

**Why it is necessary now:** per D2, the SDK must carry the dependency regardless of BND-1 because its published declaration files already reference 8 core subpaths (E5: 10 × `TS2307` in a real consumer). Once it does, routing MCP's single core import through the SDK adds **zero** new dependency edges and keeps `mcp → sdk` as MCP's only edge — which is exactly what `ROADMAP-v9.md § M0 Top risks` recommends. Doing it in one task rather than two is deliberate: splitting the manifest move from the re-export would leave an intermediate commit where the SDK declares a dependency it does not yet use, which the linter from T0.1 would not catch but a reviewer would rightly question.

#### Evidence

- The single MCP core import: `packages/mcp/src/tools.ts:3` — `import { CONNECTOR_PROVIDERS, type ConnectParams } from '@usetheo/rag/contract/connector';`, consumed at `packages/mcp/src/tools.ts:198` via `z.enum(CONNECTOR_PROVIDERS)`. `grep -rn "from '@usetheo/rag/" packages/mcp/src/` returns this line and nothing else — blast radius is one line.
- The SDK's empty dependency block: `packages/sdk/package.json:33` — `"dependencies": {}`, with `@usetheo/rag` at `devDependencies`.
- The 10 SDK files that type-import core subpaths (Baseline Context § Current callers): `packages/sdk/src/types.ts:9`, `:10`, `:11`; `packages/sdk/src/resources/connectors.ts:9`, `documents.ts:9`, `collections.ts:6`, `webhooks.ts:6`, `answers.ts:2`, `chunks.ts:2`, `elements.ts:2`.
- The measured consumer failure: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" row E5 — 10 × `TS2307` under `tsc --strict --moduleResolution nodenext`.
- The corpus rule that a value-imported sibling belongs in `dependencies`: `.claude/knowledge-base/references/nango/packages/runner-sdk/package.json:13`, `:15`.
- The SDK's own claim that must be corrected: `packages/sdk/package.json` `description` — "Hand-written, zero runtime dependencies."
- The source-shipping property that forces the type-bound literal (EC-1): `packages/core/package.json:128-133` (`files: ["src/**/*.ts", …]`, no `dist`) plus every `exports` `default` condition targeting `./src/**/*.ts`; the runtime floor is `node >= 22.19.0` (root `package.json` `engines`), and Node does not type-strip inside `node_modules`.
- The corpus idiom for two surfaces that cannot import each other at runtime, bound to one shared type: `.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:55`, `:60` (free-floating tuple assertion, zero runtime cost) and the two-copies-one-interface case at `.claude/knowledge-base/references/nango/packages/types/lib/billing/types.ts:76`.

#### Files to edit

```
packages/sdk/package.json — move "@usetheo/rag" devDependencies -> dependencies; correct the `description`
packages/sdk/src/index.ts — re-export ConnectorProvider + ConnectParams as TYPES; declare CONNECTOR_PROVIDERS locally with `as const satisfies readonly ConnectorProvider[]` + the intent comment
packages/mcp/src/tools.ts — line 3: import CONNECTOR_PROVIDERS / ConnectParams from '@usetheo/rag-sdk'
packages/mcp/package.json — remove "@usetheo/rag" from devDependencies
packages/mcp/tests/contract/dependency-integrity.contract.test.ts — assertions that the edge topology holds
```

#### Deep file dependency analysis

- **`packages/sdk/package.json`** (Baseline row: 37 LoC, `949af71`) — the `exports` map and `files: ["dist"]` stay untouched; only the dependency blocks and the description change. Downstream: `packages/mcp/package.json` already declares `@usetheo/rag-sdk` in `dependencies`, so MCP transitively acquires core — this is the intended new topology.
- **`packages/sdk/src/index.ts`** (Baseline row: 54 LoC, `a3024f9`) — today exports zero values sourced from core; gains one `export { CONNECTOR_PROVIDERS }` plus type re-exports. Invariant from the Baseline row: every currently-exported symbol must remain exported. Downstream: the SDK contract suite under `packages/sdk/tests/contract/` asserts the public surface and will need the new names added to its expected set.
- **`packages/mcp/src/tools.ts`** (Baseline row: 276 LoC, `2b238e1`) — only line 3 changes. Invariant from the Baseline row: `TOOLS` and every tool name stay byte-identical, which `packages/mcp/tests/contract/tool-parity.contract.test.ts` already asserts — that existing test is the regression net for this edit and must stay green **without modification**.
- **`packages/mcp/package.json`** (Baseline row: 47 LoC, `86a738e`) — loses one devDependency; `bin` and both `exports` keys unchanged.

#### Deep Dives

- **What the SDK exposes.** `ConnectorProvider` and `ConnectParams` re-exported as **types** from core (erased at emit — zero runtime specifier), plus `CONNECTOR_PROVIDERS` declared **locally** as a `readonly` tuple with `as const satisfies readonly ConnectorProvider[]`. Exposing only what MCP needs keeps the SDK surface honest (`.claude/rules/architecture.md § 3` — minimize the public API).
- **Why not a value re-export (EC-1).** Core publishes `.ts` source and its `exports` `default` conditions resolve to `.ts` files; a value re-export would emit an unloadable specifier into the SDK's `dist/index.js` and relocate BND-1 rather than close it. The type-only imports work today only because they never reach runtime.
- **Why the local array is not the duplication D5 rejects.** The literal is *bound* to core's union: adding a provider to `CONNECTOR_PROVIDERS` in core without adding it here is a `tsc` failure at the `satisfies` site, and adding one here that core does not know is also a failure. Divergence is impossible without a compile error — which is exactly the mechanism D5 adopts for the builder set, applied across a boundary the runtime cannot cross. The `satisfies` site MUST carry a comment saying so, or a future contributor will "simplify" it into a plain `string[]` and silently restore the drift.
- **Two-sided binding.** `satisfies readonly ConnectorProvider[]` alone proves every entry is a *valid* provider but not that *every* provider is present. Add the exhaustiveness half from the corpus: `true satisfies [Exclude<ConnectorProvider, (typeof CONNECTOR_PROVIDERS)[number]>] extends [never] ? true : never;` (`.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:60`; the tuple wrapper defeats distributivity). Zero runtime code, both directions covered.
- **Invariant: `z.enum(CONNECTOR_PROVIDERS)` at `packages/mcp/src/tools.ts:198`** requires a readonly non-empty tuple of string literals. A re-export preserves the `as const` tuple type; a widening (e.g. re-declaring as `string[]`) would break the call at compile time. The typecheck is therefore itself a guard.
- **Edge case — pnpm workspace resolution.** After the move, `@usetheo/rag` appears in the SDK's `dependencies` as `workspace:*`; `pnpm pack` rewrites it to the concrete version (E3). The rewrite is what T3.1 verifies end-to-end.
- **Negative case.** If someone later re-adds `@usetheo/rag` to MCP's manifest or re-adds a direct `@usetheo/rag` import to `packages/mcp/src/`, the contract test below fails. The test is the drift guard for the topology decision, which no compiler enforces.

#### Pseudo-code / Signatures

```pseudocode
-- packages/sdk/src/index.ts (added)
export type { ConnectorProvider, ConnectParams } from '@usetheo/rag/contract/connector';
import type { ConnectorProvider } from '@usetheo/rag/contract/connector';

/**
 * Runtime provider list. Declared HERE (not re-exported) because @usetheo/rag ships
 * .ts source, so a value re-export would emit a specifier Node cannot load from
 * node_modules (plan v9-m0 D2 / EC-1). The two assertions below make divergence from
 * core's ConnectorProvider union a COMPILE ERROR in both directions — do NOT relax
 * them to `string[]`, that silently restores the drift they exist to prevent.
 */
export const CONNECTOR_PROVIDERS = [ /* ...providers... */ ] as const satisfies readonly ConnectorProvider[];
true satisfies [Exclude<ConnectorProvider, (typeof CONNECTOR_PROVIDERS)[number]>] extends [never] ? true : never;

-- packages/mcp/src/tools.ts:3 (rewritten)
import { CONNECTOR_PROVIDERS, type ConnectParams } from '@usetheo/rag-sdk';

# Example — the gate firing when core adds a provider the SDK did not
input:  core CONNECTOR_PROVIDERS gains 'linear'; sdk array untouched
output: tsc error — Type 'true' does not satisfy the constraint ... [Exclude<...>] is ['linear']

# Example — the topology assertion
input:  read packages/mcp/package.json + grep "@usetheo/rag'" and "@usetheo/rag/" in packages/mcp/src/
output: { manifestDeclaresCore: false, sourceImportsCore: [] }
```

#### Tasks

1. Write the RED contract assertions (below) and confirm they fail against the current tree.
2. Move `@usetheo/rag` to `dependencies` in `packages/sdk/package.json` and correct the `description` to state the real dependency.
3. Add the type re-exports, the locally-declared `CONNECTOR_PROVIDERS` tuple with **both** `satisfies` assertions, and the intent comment to `packages/sdk/src/index.ts`.
4. Update the SDK's public-surface contract test's expected export set with the three new names.
5. Rewrite `packages/mcp/src/tools.ts:3` to import from `@usetheo/rag-sdk`.
6. Remove `@usetheo/rag` from `packages/mcp/package.json` devDependencies.
7. Run `pnpm install` to refresh the lockfile, then `pnpm test:deps` and confirm the two `@usetheo/rag` findings are gone (only the three `openai` findings remain).

#### TDD

```
RED:     test_sdk_declares_core_as_a_runtime_dependency() — reads packages/sdk/package.json; asserts dependencies['@usetheo/rag'] is defined AND devDependencies['@usetheo/rag'] is undefined
RED:     test_sdk_description_does_not_claim_zero_runtime_dependencies() — asserts the description string does not match /zero runtime dependencies/i (a manifest that lies is the defect class M0 closes)
RED:     test_sdk_value_exports_CONNECTOR_PROVIDERS() — `import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk'`; asserts Array.isArray && length === 12 (pre-T2.1) and that it contains 'google-drive' and 'slack'
RED:     test_sdk_emitted_js_names_no_core_specifier() — builds the SDK and greps dist/**/*.js for '@usetheo/rag/' and "@usetheo/rag'"; asserts zero matches (EC-1: a value re-export would emit a specifier Node cannot load from a .ts-shipping package — this test is the guard that the type-only edge stays type-only)
RED:     test_sdk_provider_list_is_exhaustive_against_the_core_union() — a *.test-d.ts type test asserting `[Exclude<ConnectorProvider, (typeof CONNECTOR_PROVIDERS)[number]>] extends [never]`; fails if core declares a provider the SDK array omits (run by the existing typecheck.include in packages/sdk — add `src/**/*.test-d.ts` if absent)
RED:     test_mcp_source_contains_no_direct_core_import() — greps packages/mcp/src/**/*.ts for "from '@usetheo/rag'" and "from '@usetheo/rag/"; asserts zero matches
RED:     test_mcp_manifest_does_not_declare_core_in_any_block() — asserts '@usetheo/rag' absent from dependencies, devDependencies, peerDependencies and optionalDependencies of packages/mcp/package.json
RED:     test_mcp_connect_tool_schema_still_enumerates_every_provider() — builds the connect tool's zod schema and asserts z.enum options deep-equal CONNECTOR_PROVIDERS (proves the repoint did not widen the type)
RED:     test_mcp_connect_tool_rejects_an_unknown_provider() — parses { provider: 'not-a-provider' } against the schema; asserts a ZodError naming the `provider` path (negative case per rules/testing.md § 4.1)
GREEN:   Apply the manifest move, the re-exports, and the one-line MCP repoint
REFACTOR: None expected — the change is four small edits
VERIFY:  pnpm --filter @usetheo/rag-sdk test && pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests

(none — single-threaded)

Module-graph topology and manifest content are static; no shared mutable state is introduced.

#### Acceptance Criteria

- [ ] `pnpm test:deps` no longer reports any `@usetheo/rag` finding for `@usetheo/rag-sdk` or `@usetheo/rag-mcp` (the `openai` findings remain until T1.3).
- [ ] The pre-existing `packages/mcp/tests/contract/tool-parity.contract.test.ts` passes **unmodified**.
- [ ] `packages/sdk/package.json` `description` no longer claims zero runtime dependencies.
- [ ] A consumer typecheck fixture importing `@usetheo/rag-sdk` types resolves with zero `TS2307` (verified end-to-end by T3.1; asserted here by `pnpm --filter @usetheo/rag-sdk typecheck` staying green).
- [ ] Pass: complexity — `npx eslint --no-eslintrc --rule '{"complexity":["error",10]}' <changed files>` exits `0` (every function under 10).
- [ ] Pass: lint — `pnpm -r lint` zero warnings on changed files.
- [ ] Pass: size — every changed file ≤ 500 lines (`packages/mcp/src/tools.ts` stays at 276).

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] `pnpm-lock.yaml` regenerated and committed
- [ ] File-size budget respected

---

### T1.2 — Export the ninth contract slice

#### Objective

Add `export * from './connector/index.js';` to `packages/core/src/contract/index.ts` so the barrel exports all 9 slices, and record in the CHANGELOG that this is hygiene, not the BND-1 remedy.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** one line added to the contract barrel, plus a contract test that asserts barrel/disk parity so the omission cannot silently recur.

**Why it is necessary now:** per D3 the omission is the root cause that pushed MCP to the deep subpath in the first place, and `ROADMAP-v9.md § M0` requires either the export or an ADR justifying its absence. No justification exists in the code or the git history, so exporting is the honest resolution. It is scheduled after T1.1 deliberately: fixing the barrel first would have made it tempting to treat BND-1 as closed, which is exactly the conflation D3 warns against.

#### Evidence

- The barrel exports 8 slices and omits `connector`: `packages/core/src/contract/index.ts` (8 lines, all `export *`, last touched `5eedc4e`).
- The slice exists on disk and has a declared public subpath: `packages/core/src/contract/connector/connect-params.ts` and the `./contract/connector` key in `packages/core/package.json` `exports`.
- The SDK consumes the subpath directly: `packages/sdk/src/resources/connectors.ts:9`.
- The reasoning that this does not fix BND-1: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "ADRs" D3.

#### Files to edit

```
packages/core/src/contract/index.ts — add the ninth `export *` line
packages/core/src/contract/index.test.ts (NEW) — barrel/disk parity assertions
CHANGELOG.md — [Unreleased] § Fixed entry stating this is hygiene, not the BND-1 fix
```

#### Deep file dependency analysis

- **`packages/core/src/contract/index.ts`** (Baseline row: 8 LoC, `5eedc4e`) — invariant: the existing 8 export lines remain. Downstream: any consumer of `@usetheo/rag/contract` gains new exported names. Because it is purely additive, no existing import can break; the only theoretical hazard is a **name collision** between the connector slice and one of the other eight, which the RED test below checks for explicitly.
- **`packages/core/src/contract/index.test.ts` (NEW)** — co-located per `.claude/rules/testing.md § 5`; picked up by the existing `src/**/*.test.ts` include in `packages/core/vitest.contract.config.ts` with no config change needed.

#### Deep Dives

- **Parity rule.** Every directory under `packages/core/src/contract/` that contains an `index.ts` MUST be re-exported by the barrel. Deriving the expected set from the filesystem rather than hard-coding nine names is what makes the test a drift guard instead of a checklist — the reference corpus records a hand-maintained blocked-list that silently stopped covering new members, which is the anti-pattern to avoid.
- **Collision check.** `export *` silently drops a name that is ambiguous across two modules in some toolchains and errors in others. The test asserts the union of exported names has no duplicate origin, so a future slice that reuses a name fails loudly.
- **Edge case:** `_shared/` is a real slice and is already exported — the filesystem-derived expectation must include it and must not special-case the underscore prefix.

#### Tasks

1. Write the RED parity + collision tests; confirm they fail (the barrel is missing `connector`).
2. Add the ninth `export *` line.
3. Add the CHANGELOG entry under `[Unreleased] § Fixed`, wording it as hygiene and explicitly stating it is not the BND-1 remedy.

#### TDD

```
RED:     test_contract_barrel_exports_every_slice_directory_on_disk() — reads dirs under src/contract/ that contain index.ts, asserts each appears in an `export * from './<dir>/index.js'` line of index.ts; asserts 9 slices today
RED:     test_contract_barrel_exports_CONNECTOR_PROVIDERS() — `import * as contract from './index.js'`; asserts contract.CONNECTOR_PROVIDERS is defined
RED:     test_contract_barrel_has_no_duplicate_export_names_across_slices() — collects every exported name per slice module and asserts no name appears in two slices (guards `export *` silent shadowing)
GREEN:   Add `export * from './connector/index.js';` to packages/core/src/contract/index.ts
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests

(none — single-threaded)

Static module re-export; no runtime state.

#### Acceptance Criteria

- [ ] `packages/core/src/contract/index.ts` contains 9 `export *` lines.
- [ ] The three RED tests pass — `pnpm --filter @usetheo/rag test` exits `0` and its reported test count rises by 3.
- [ ] `pnpm -r typecheck` is green (proves no name collision was introduced).
- [ ] The CHANGELOG entry exists under `[Unreleased] § Fixed` and states this is hygiene, not the BND-1 fix.
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `packages/core/src/contract/index.ts` ≤ 500 lines (9 lines).

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] CHANGELOG `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] File-size budget respected

---

### T1.3 — Make `openai` a real optional peer

#### Objective

Move `openai` from `optionalDependencies` to `peerDependencies` + `peerDependenciesMeta.optional`, replace the three static value imports with a lazily-loaded module behind a shared typed loader that raises a domain error naming the package, and replace the remaining `openai` type references in public option types with hand-written structural interfaces.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** one manifest move, one new ~40-line internal loader, three provider files converted to the `ensureClient` idiom their six siblings already use, and the removal of two `openai`-typed fields from public option types in favour of structural interfaces.

**Why it is necessary now:** per D4, the manifest currently makes a promise the code breaks — `optionalDependencies` asserts the package works without `openai`, while three top-level value imports make it mandatory the moment a public barrel is imported. The structural-interface half is not optional polish: `@usetheo/rag` **ships source**, so a surviving `import type … from 'openai'` breaks a consumer's typecheck exactly as the SDK leak did (E5's failure mode, one package over). Doing it in the same task as the manifest move is required — moving the manifest first would leave a commit where `--no-optional` is advertised as safe and still throws.

#### Evidence

- The three static value imports: `packages/core/src/domain/embedders/openai-embedder.ts:29`, `packages/core/src/domain/llm-providers/openai-llm-provider.ts:32`, `packages/core/src/domain/transcription/openai-transcription-provider.ts:14`.
- The type-level leak in a **public** option type: `packages/core/src/domain/embedders/openai-embedder.ts:30` (`import type { ClientOptions } from 'openai'`), surfaced at `:68` (`client?: OpenAI`) and `:71` (`clientOptions?: ClientOptions`).
- Reachability from public barrels: `packages/core/src/domain/embedders/index.ts:24-25` and `packages/core/src/domain/llm-providers/index.ts:25`.
- The six lazy siblings that make this an in-house idiom, with the template at `packages/core/src/domain/embedders/cohere-embedder.ts:68-75` (`ensureClient` + `await import('cohere-ai')` + structural `CohereEmbedClient`) and `packages/core/src/domain/llm-providers/anthropic-llm-provider.ts:135-145`.
- The census that selects `peerDependenciesMeta.optional` over both alternatives: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 2 — Dependencies" (0/238 use `optionalDependencies`; 7 use `peerDependenciesMeta.optional`; 0/18 optional peers also sit in `dependencies`).
- The peer manifest shape to copy: `.claude/knowledge-base/references/bullmq/package.json:78-83`.
- The typed-error requirement, which the corpus does **not** supply prior art for: `.claude/rules/error-handling.md § 2`.

#### Files to edit

```
packages/core/src/domain/_internal/load-optional-module.ts (NEW) — typed lazy loader + OptionalDependencyMissingError
packages/core/src/domain/_internal/load-optional-module.test.ts (NEW) — RED tests for the loader
packages/core/src/domain/embedders/openai-embedder.ts — lazy client; replace `OpenAI`/`ClientOptions` option types with structural interfaces
packages/core/src/domain/llm-providers/openai-llm-provider.ts — lazy client
packages/core/src/domain/transcription/openai-transcription-provider.ts — lazy client + lazy `toFile`
packages/core/package.json — openai: optionalDependencies -> peerDependencies + peerDependenciesMeta.optional; @types/hast + @types/mdast + @types/papaparse: devDependencies -> dependencies (EC-2)
packages/mcp/tests/contract/dependency-integrity.contract.test.ts — assert no shipped core source top-level-imports 'openai'
```

#### Deep file dependency analysis

- **`packages/core/src/domain/_internal/load-optional-module.ts` (NEW)** — consumed by the three provider files. Three call sites satisfy the Rule-of-3 threshold in `.claude/rules/parsimony-ladder.md`, so the abstraction is earned rather than speculative.
- **`packages/core/src/domain/embedders/openai-embedder.ts`** (Baseline row: 248 LoC, `6cefec6`) — invariant: `createOpenAIEmbedder(opts)` stays **synchronous** and the `opts.client` injection seam is preserved. The client construction at `:182` moves from the factory body into an `ensureClient()` awaited inside the already-async `embed` path, mirroring `cohere-embedder.ts:68-75`. Downstream: the embedders barrel re-exports it; existing unit tests inject `opts.client` and therefore never trigger the dynamic import — which is precisely why a **separate** test that omits `client` is required (below).
- **`packages/core/src/domain/llm-providers/openai-llm-provider.ts`** (Baseline row: 209 LoC, `ff6c500`) — already declares a narrowed injected-client shape at `:45`, so only the construction path at `:143` needs the lazy treatment. Invariant: `LlmProviderError` messages unchanged (existing tests assert them).
- **`packages/core/src/domain/transcription/openai-transcription-provider.ts`** (Baseline row: 159 LoC, `93b0fa4`) — imports **two** values, `OpenAI` (`:86`) and `toFile` (`:106`); both come from the same lazily-loaded module object, so one `ensureModule()` serves both. Invariant: `TranscriptionError` messages unchanged.
- **`packages/core/package.json`** (Baseline row: 209 LoC, `3d0ee4e`) — only the dependency blocks change; `exports` and `files` untouched.

#### Deep Dives

- **The loader's contract.** `loadOptionalModule<T>(specifier, capability)` performs `await import(specifier)`; on a resolution failure it throws `OptionalDependencyMissingError` carrying the specifier, the capability name, and a remediation sentence (`install \`openai\` to use the OpenAI embedder`). Any **other** error (a module that exists but throws at import time) is re-thrown unchanged — swallowing it would violate `.claude/rules/error-handling.md § 2`. Discriminating the two: `ERR_MODULE_NOT_FOUND` / `MODULE_NOT_FOUND` codes, or a message naming the specifier; anything ambiguous re-throws.
- **Structural interfaces replacing `openai` types.** `OpenAIEmbedderOptions.client` becomes `OpenAIEmbedClient` — a hand-written interface with the single method actually used (`embeddings.create`). `clientOptions` becomes `OpenAIClientOptions` with the fields actually forwarded (`apiKey`, `baseURL`, `maxRetries`, `timeout`), not a re-export of the SDK's type. The hand-written interface is the corpus's strongest isolation rung applied at the type level (the reference driver-client interface in bullmq is the model), and it is what makes a source-shipping package typecheckable without the peer installed.
- **Breaking-change surface.** Narrowing `client?: OpenAI` to `client?: OpenAIEmbedClient` is a **relaxation** for callers passing a real `OpenAI` instance (structural typing accepts it) and a restriction only for callers who passed an `OpenAI` and then read SDK-specific fields back off the options object — no such caller exists in this repo. Recorded in the CHANGELOG under `§ Changed`, not `§ Removed`.
- **Memoization and its concurrency shape.** `ensureClient()` caches the constructed client in a closure variable, exactly as the six siblings do. Two concurrent `embed()` calls can both observe `client === undefined` and both `await import(...)`; Node's module cache makes the second import a cache hit, and the second assignment overwrites the first with an equivalent instance. The observable invariant is therefore "every caller receives a usable client and no caller sees `undefined`" — not "exactly one client is constructed". The concurrency test below asserts the invariant that actually matters rather than an implementation detail the siblings do not guarantee either.
- **Negative case — absent peer.** With `openai` absent, `import '@usetheo/rag/llm-providers'` must **not** throw; only calling the OpenAI factory's async path must, and with the typed error. Deferred failure is the whole point of the contract, and it is asserted by the T3.1 `--no-optional` smoke as well as by the unit test below (which simulates absence by injecting a rejecting importer).
- **Edge case:** a consumer who has `openai` installed must observe zero behavior change — same client options forwarded, same retry behavior, same error messages.

#### Pseudo-code / Signatures

```pseudocode
-- packages/core/src/domain/_internal/load-optional-module.ts
export class OptionalDependencyMissingError extends Error {
  constructor(readonly specifier: string, readonly capability: string, cause?: unknown)
  -- message: `${capability} requires the optional peer '${specifier}'. Install it: pnpm add ${specifier}`
}

export async function loadOptionalModule<T>(
  specifier: string,
  capability: string,
  importer: (s: string) => Promise<unknown> = (s) => import(s),   -- test seam
): Promise<T>
  try: return await importer(specifier) as T
  catch e:
    if isModuleNotFound(e, specifier): throw new OptionalDependencyMissingError(specifier, capability, e)
    throw e                                                       -- never swallow (rules/error-handling.md § 2)

-- packages/core/src/domain/embedders/openai-embedder.ts (shape)
let client = opts.client;
const ensureClient = async (): Promise<OpenAIEmbedClient> => {
  if (client !== undefined) return client;
  const mod = await loadOptionalModule<{ default: new (o?: OpenAIClientOptions) => OpenAIEmbedClient }>(
    'openai', 'OpenAI embedder');
  client = new mod.default(opts.clientOptions);
  return client;
};

# Example — absent peer
input:  createOpenAIEmbedder({}).embed(['hello'])   with `openai` not installed
output: rejects with OptionalDependencyMissingError
        message: "OpenAI embedder requires the optional peer 'openai'. Install it: pnpm add openai"
```

#### Tasks

1. Write the RED loader tests and the three provider absent-peer tests; confirm they fail.
2. Implement `load-optional-module.ts` with the injectable `importer` seam.
3. Convert `openai-embedder.ts` to `ensureClient`, and replace `client?: OpenAI` / `clientOptions?: ClientOptions` with `OpenAIEmbedClient` / `OpenAIClientOptions` structural interfaces.
4. Convert `openai-llm-provider.ts` to `ensureClient`, reusing its existing narrowed client shape.
5. Convert `openai-transcription-provider.ts` to a single `ensureModule()` serving both `OpenAI` and `toFile`.
6. Move `openai` in `packages/core/package.json` from `optionalDependencies` to `peerDependencies` + `peerDependenciesMeta: { openai: { optional: true } }`, keeping the `^6.41.0` range.
6b. **(EC-2)** Move `@types/hast`, `@types/mdast` and `@types/papaparse` from `devDependencies` to `dependencies` of `packages/core` — a consumer typechecking the shipped `src/**/*.ts` needs them to resolve the bare `hast` / `mdast` / `papaparse` type imports at `rehype-html-loader.ts:1`, `remark-md-loader.ts:1`, `csv-loader.ts:7`, `html-extractor.ts:11` and `markdown-extractor.ts:13`. The gap is E5's defect class inside core itself, unrecorded until `/edge-case-plan` measured it. `@types/node`, `@types/js-yaml`, `@types/pg` and `@types/seedrandom` are **not** moved unless T0.1's RED output shows a shipped bare import of the corresponding module that no runtime dependency already satisfies (`js-yaml`, `pg` and `seedrandom` are all in `dependencies`, so their `@types` are only needed at build time).
7. Add the "no shipped core source top-level-imports `openai`" contract assertion.
8. Run `pnpm test:deps` and confirm it exits `0` — the gate from T0.1 is now green.

#### TDD

```
RED:     test_loader_returns_the_module_when_the_import_resolves() — injects an importer resolving to { default: Sentinel }; asserts the returned module is that object
RED:     test_loader_throws_OptionalDependencyMissingError_when_the_module_is_absent() — importer rejects with a MODULE_NOT_FOUND-coded error; asserts the thrown error is instanceof OptionalDependencyMissingError, that error.specifier === 'openai', and that error.message contains "pnpm add openai" (negative case, typed error per rules/error-handling.md § 2)
RED:     test_loader_rethrows_a_non_resolution_error_unchanged() — importer rejects with new TypeError('boom'); asserts the exact TypeError propagates and is NOT wrapped (never swallow)
RED:     test_loader_preserves_the_original_error_as_cause() — asserts err.cause is the injected rejection
RED:     test_openai_embedder_factory_is_synchronous_and_does_not_import_openai() — spies on the injected importer; calls createOpenAIEmbedder({}); asserts the importer was NOT called (laziness is the contract)
RED:     test_openai_embedder_surfaces_the_typed_error_when_the_peer_is_absent() — createOpenAIEmbedder({}) with a rejecting importer; awaits embed(['x']); asserts rejects with OptionalDependencyMissingError naming 'openai'
RED:     test_openai_embedder_uses_the_injected_client_without_importing() — createOpenAIEmbedder({ client: fake }); asserts embed() resolves via the fake and the importer was never called
RED:     test_openai_llm_provider_surfaces_the_typed_error_when_the_peer_is_absent() — same shape against createOpenAILlmProvider
RED:     test_openai_transcription_provider_surfaces_the_typed_error_when_the_peer_is_absent() — same shape against createOpenAITranscriptionProvider
RED:     test_openai_transcription_loads_toFile_from_the_same_lazy_module() — asserts the importer is invoked exactly once per provider instance across a transcribe() call that needs both OpenAI and toFile
RED:     test_core_manifest_declares_openai_as_an_optional_peer() — reads packages/core/package.json; asserts peerDependencies.openai === '^6.41.0', peerDependenciesMeta.openai.optional === true, and optionalDependencies.openai is undefined AND dependencies.openai is undefined (the 0/18 corpus invariant)
RED:     test_no_shipped_core_source_top_level_imports_openai() — scans packages/core/src/**/*.ts excluding tests; asserts zero top-level `from 'openai'` occurrences (value OR type)
RED:     test_public_embedder_option_types_do_not_reference_the_openai_module() — asserts openai-embedder.ts contains no `from 'openai'` at all, so a source-shipping consumer without the peer still typechecks
RED:     test_core_declares_the_at_types_packages_its_shipped_sources_need() — asserts dependencies['@types/hast'], ['@types/mdast'] and ['@types/papaparse'] are defined and that none of the three remains in devDependencies (EC-2)
RED:     test_loader_rethrows_when_module_not_found_names_a_different_specifier() — importer rejects with an ERR_MODULE_NOT_FOUND naming 'some-transitive-dep'; asserts the original error propagates and OptionalDependencyMissingError is NOT raised (EC-7: misattributing a transitive failure sends the operator to install a package that is already installed)
GREEN:   Implement the loader, convert the three providers, move the manifest block
REFACTOR: Extract the two structural interfaces (OpenAIEmbedClient, OpenAIClientOptions) into the embedder module's public types section; keep each changed file under its current LoC + 40
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests

T1.3 introduces `await import` inside a memoized `ensureClient()` closure shared by every call on a provider instance — concurrent callers can race on the cache slot. Two **concurrent test** cases are therefore mandatory; each is an **atomic-counter invariant** over N=20 simultaneous first calls, driven by `Promise.all` as the happens-before barrier. Single-threaded TDD cannot observe either interleaving.

CONCURRENCY: test_concurrent_first_calls_all_receive_a_usable_client() —
  Given a provider built with no injected client and an importer that resolves after a 10ms delay,
  When 20 embed() calls are issued with Promise.all() before any has completed,
  Then all 20 resolve successfully, none observes `undefined`, and no call rejects.
  (Atomic-invariant shape: the guarantee is "every caller gets a usable client", NOT "the module
   is imported exactly once" — Node's module cache makes duplicate imports free, and the six
   existing siblings make the same trade. Asserting single-import would test an implementation
   detail the codebase deliberately does not guarantee.)

CONCURRENCY: test_concurrent_first_calls_all_reject_with_the_typed_error_when_the_peer_is_absent() —
  Given a rejecting importer,
  When 20 embed() calls are issued concurrently,
  Then all 20 reject with OptionalDependencyMissingError and none rejects with a raw
  ERR_MODULE_NOT_FOUND (proves the failed load is not cached as a poisoned success).

VERIFY: `pnpm --filter @usetheo/rag test`

#### Acceptance Criteria

- [ ] `pnpm test:deps` exits `0` — all four findings from T0.1's RED baseline are closed.
- [ ] `packages/core/package.json` has `openai` in `peerDependencies` + `peerDependenciesMeta.optional`, and in neither `dependencies` nor `optionalDependencies`.
- [ ] `grep -rn "from 'openai'" packages/core/src/` returns zero matches outside test files.
- [ ] The three factory functions remain synchronous (asserted by the tests calling them without `await`).
- [ ] Existing OpenAI provider unit tests pass **unmodified** where they inject a client — `git diff --stat packages/core/src/domain/**/__tests__ packages/core/src/domain/**/*.test.ts` reports zero changed lines for those files, and `pnpm --filter @usetheo/rag test` exits `0`.
- [ ] Pass: complexity — `npx eslint --no-eslintrc --rule '{"complexity":["error",10]}' <changed files>` exits `0` (every function under 10).
- [ ] Pass: lint — `pnpm -r lint` zero warnings on changed files.
- [ ] Pass: size — `openai-embedder.ts` ≤ 500, `openai-llm-provider.ts` ≤ 500, `openai-transcription-provider.ts` ≤ 500, `load-optional-module.ts` ≤ 500.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] CHANGELOG `[Unreleased]` updated under `§ Changed` with the option-type narrowing (Unbreakable Rule 6)
- [ ] File-size budget respected

---

## Phase 2: One source of truth for the connector registry

**Objective:** make a divergence between the enum, the worker builder set and the HTTP routes a compile error or a failing contract test — never a silent gap.

### T2.1 — Type the builder set as `Record<ConnectorProvider, …>` and resolve `confluence`/`jira`

#### Objective

Add `confluence` and `jira` to `CONNECTOR_PROVIDERS` (with their `ConnectParams` union arms matching the live Atlassian route body), and replace the hand-written 14-key `ConnectorBuilderSet` interface with `Record<ConnectorProvider, (credentialMaterial: string) => Connector>`, carrying a comment that explains why the gate exists.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** two enum members added, one union arm added, and a 26-line hand-written interface replaced by a one-line mapped type plus an explanatory comment.

**Why it is necessary now:** per D5 the drift is measured — 14 builder keys against 12 enum members, delta exactly `confluence` + `jira`, with both served over HTTP. Because T1.1 made the SDK re-export the enum, this drift is now directly visible in the SDK's and MCP's public surface, which is what turns a latent inconsistency into a user-facing one. Fixing it here, in the same milestone, prevents shipping a registry that is simultaneously single-sourced and wrong.

#### Evidence

- The 14-key hand-written interface: `packages/api/src/worker.ts:621-646`.
- The 12-member enum: `packages/core/src/contract/connector/connect-params.ts:4-16`, with the doc comment at `:3` explicitly saying "The 12 connector providers".
- Both missing providers are served over HTTP by a registration loop: `packages/api/src/server/handlers/connectors.ts:570` — `for (const providerId of ['confluence', 'jira'] as const)`, with the comment at `:566-569` documenting that both share one Atlassian OAuth app and the same refresh-axis connect body.
- The in-house idiom being applied: `packages/core/src/domain/embedders/openai-tables.ts:37`, `:47`, `:56` — `as const satisfies Record<OpenAIEmbeddingModel, …>` used three times.
- The reference pattern with its intent-comment discipline: `.claude/knowledge-base/references/nango/packages/server/lib/controllers/v1/plans/usage/getBillingUsage.ts:18-19` (rationale) and `:29` (application).

#### Files to edit

```
packages/core/src/contract/connector/connect-params.ts — add 'confluence','jira' to CONNECTOR_PROVIDERS; add the Atlassian ConnectParams union arm; update the "12 providers" doc comment
packages/api/src/worker.ts — replace the ConnectorBuilderSet interface with a Record<ConnectorProvider,…> type alias + intent comment
packages/api/tests/contract/connector-registry-parity.contract.test.ts (NEW) — parity assertions across the three surfaces
```

#### Deep file dependency analysis

- **`packages/core/src/contract/connector/connect-params.ts`** (Baseline row: 83 LoC, `8f49de1`) — invariant: the `ConnectParams` discriminated-union arms must keep matching the HTTP routes. The Atlassian arm must therefore mirror the Microsoft-365 refresh-axis shape the handler comment describes (`packages/api/src/server/handlers/connectors.ts:566-569`), not be invented. Downstream: the SDK's `connectors` resource (`packages/sdk/src/resources/connectors.ts:9`) and the MCP connect tool schema (`packages/mcp/src/tools.ts:198`) both widen automatically — additive, so nothing breaks.
- **`packages/api/src/worker.ts`** (Baseline row: 1165 LoC, `3e6f292`) — invariant from the Baseline row: `buildConnectorFactory` signature and dispatch behavior unchanged, and the file must not grow. Replacing 26 lines of interface with ~4 lines of type alias + comment makes this task net **negative** on LoC, which is the mitigation recorded in `## Drawbacks & Risks`. Downstream: the worker composition root constructing the builder literal now fails to typecheck if any provider is unwired — which is the entire point.
- **`packages/api/tests/contract/connector-registry-parity.contract.test.ts` (NEW)** — matches the `tests/contract/**/*.contract.test.ts` include already declared in `packages/api/vitest.contract.config.ts`; no config change needed.

#### Deep Dives

- **Why the enum grows rather than the routes shrink.** Both Atlassian routes are registered and live; withdrawing a served surface is a public break M0 has no mandate for (D5 alternative c). Adding two members is additive on every consuming surface. The direction is flagged as **Q2** in `## Unresolved Questions` because it is a product decision, not a measurement.
- **The mapped type.** `export type ConnectorBuilderSet = Readonly<Record<ConnectorProvider, (credentialMaterial: string) => Connector>>` — `Readonly` preserves the `readonly` modifier every current member carries. The per-provider doc comments currently attached to each interface member (which record which roadmap milestone added each builder) are consolidated into one block comment above the alias; deleting that history silently would lose real provenance.
- **The intent comment is load-bearing.** Directly above the alias: an explanation that this `Record` is the drift gate — adding a provider to `CONNECTOR_PROVIDERS` without a builder must fail `tsc` here. The reference project's own lesson is that without this comment a future contributor "simplifies" the gate away.
- **What the compile error looks like.** Adding a 15th member to `CONNECTOR_PROVIDERS` without wiring a builder produces `Property 'x' is missing in type '{…}' but required in type 'ConnectorBuilderSet'` at the literal's construction site — a message naming the missing key.
- **What the type gate cannot cover.** The HTTP route-registration loop takes provider ids as string literals, not as `ConnectorProvider` values, so it is not type-bound to the enum. The gap is closed by T2.2's runtime parity test — the companion the ADR explicitly calls for.
- **Edge case:** the enum's order is observable through `z.enum(CONNECTOR_PROVIDERS)` error messages and the SDK's union; appending the two new members rather than inserting them keeps existing message text stable.
- **Negative case:** a `ConnectParams` payload for `confluence` missing `refresh_token` must be rejected by the zod schema with a path naming the field, not silently accepted.

#### Pseudo-code / Signatures

```pseudocode
-- packages/api/src/worker.ts (replacing the 26-line interface)
/**
 * Per-provider connector builder set. The `Record<ConnectorProvider, …>` below IS the drift
 * gate (plan v9-m0 D5): adding a provider to CONNECTOR_PROVIDERS without wiring a builder
 * here is a `tsc` failure naming the missing key. Do NOT relax it to Record<string, …> —
 * that silently restores the 14-vs-12 gap this replaced.
 */
export type ConnectorBuilderSet =
  Readonly<Record<ConnectorProvider, (credentialMaterial: string) => Connector>>;

# Example — the gate firing
input:  CONNECTOR_PROVIDERS gains 'linear'; no builder added
output: tsc error TS2741: Property 'linear' is missing in type '{ ... }'
        but required in type 'ConnectorBuilderSet'.
```

#### Tasks

1. Write the RED parity + negative-case tests; confirm they fail against the current tree (14 ≠ 12).
2. Append `'confluence'` and `'jira'` to `CONNECTOR_PROVIDERS` and update the doc comment at `packages/core/src/contract/connector/connect-params.ts:3` from "12" to the real count.
3. Add the Atlassian `ConnectParams` union arm mirroring the Microsoft-365 refresh-axis shape described at `packages/api/src/server/handlers/connectors.ts:566-569`.
4. Replace the `ConnectorBuilderSet` interface with the mapped type alias, consolidating the per-member provenance comments into one block above it.
5. Add the intent comment explaining the gate.
6. Run `pnpm -r typecheck` and confirm the worker's builder literal still satisfies the type (it already has all 14 keys).

#### TDD

```
RED:     test_connector_providers_and_builder_set_have_identical_key_sets() — in the new api contract test, asserts the constructed builder literal's Object.keys() sorted deep-equals [...CONNECTOR_PROVIDERS].sorted()
RED:     test_every_registered_http_connect_route_has_an_enum_member() — enumerates the app's registered POST /v1/connectors/{provider}/connect routes and asserts each provider appears in CONNECTOR_PROVIDERS (this is the surface the type gate cannot reach)
RED:     test_every_enum_member_has_a_registered_http_connect_route() — the reverse direction; catches an enum member that is publicly advertised but unroutable
RED:     test_connector_providers_includes_confluence_and_jira() — asserts both members are present
RED:     test_connect_params_accepts_the_atlassian_refresh_axis_body_for_confluence() — parses { provider:'confluence', collection_id:'c1', refresh_token:'r' }; asserts success
RED:     test_connect_params_rejects_confluence_without_refresh_token() — asserts a ZodError whose issue path includes 'refresh_token' (negative case per rules/testing.md § 4.1)
GREEN:   Add the two enum members + the union arm; replace the interface with the Record mapped type
REFACTOR: Consolidate the per-member provenance comments into one block above the alias; confirm packages/api/src/worker.ts LoC decreased
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

Type-level enforcement and pure schema parsing; the builder dispatch function is documented as pure (`packages/api/src/worker.ts:650-653` — "Pure — no env, no I/O").

#### Acceptance Criteria

- [ ] `CONNECTOR_PROVIDERS.length === 14` and the builder literal's key set is identical to it.
- [ ] `packages/api/src/worker.ts` LoC is **lower** than 1165 after the change (`wc -l` recorded in the commit body).
- [ ] `packages/api/src/worker.ts` contains the intent comment naming the drift gate.
- [ ] Adding a fake 15th enum member locally produces a `tsc` error naming the missing key (executed once during development, recorded in the commit body; the fake member is not committed).
- [ ] The six RED tests pass — `pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag-api test` exits `0` and the reported test count rises by 6.
- [ ] Pass: complexity — `npx eslint --no-eslintrc --rule '{"complexity":["error",10]}' <changed files>` exits `0` (every function under 10).
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `connect-params.ts` ≤ 500 lines; `worker.ts` does not grow (pre-existing budget breach out of scope per Q1).

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] CHANGELOG `[Unreleased]` updated under `§ Added` (two providers reachable from the SDK and MCP)
- [ ] File-size budget respected

---

### T2.2 — Prove the three surfaces cannot diverge again

#### Objective

Extend the parity contract test so it asserts the enum, the MCP connect tool schema and the SDK re-export all expose the same provider set, closing the loop the type system cannot reach across package boundaries.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** adds cross-surface assertions to the contract suite — enum ↔ MCP tool schema and enum ↔ SDK re-export — on top of the enum ↔ builder ↔ route assertions T2.1 landed.

**Why it is necessary now:** D5 adopts the runtime parity test as a **companion**, not a replacement, precisely because the HTTP route loop and the MCP tool schema are not type-bound to the enum. The blueprint found no cross-package runtime parity test anywhere in the corpus (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests"), and the one hand-maintained blocked-list it did find had silently stopped covering new members — so the assertion must derive both sides, never hard-code either.

#### Evidence

- The MCP surface that consumes the enum: `packages/mcp/src/tools.ts:198` — `provider: z.enum(CONNECTOR_PROVIDERS)`.
- The SDK surface after T1.1: the value re-export added to `packages/sdk/src/index.ts`.
- The HTTP surface: `packages/api/src/server/handlers/connectors.ts:570`.
- The derive-don't-re-type discipline and the hand-maintained-list cautionary tale: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests".
- The existing MCP parity-test precedent to mirror: `packages/mcp/tests/contract/tool-parity.contract.test.ts`.

#### Files to edit

```
packages/mcp/tests/contract/dependency-integrity.contract.test.ts — add enum <-> MCP tool schema <-> SDK re-export parity assertions
packages/api/tests/contract/connector-registry-parity.contract.test.ts — add a guard that the parity assertions derive both sides
```

#### Deep file dependency analysis

- **`packages/mcp/tests/contract/dependency-integrity.contract.test.ts`** — created in T0.2 and extended in T1.1/T1.3; this task adds its final assertions. It lives in the MCP package because that is the only place where all three surfaces (`@usetheo/rag-sdk` re-export, the MCP tool schema, and — transitively — the core enum) are simultaneously importable.
- **`packages/api/tests/contract/connector-registry-parity.contract.test.ts`** — created in T2.1; gains a meta-assertion that no expected provider list is hard-coded as a literal array in the test file itself.

#### Deep Dives

- **Derive both sides.** The MCP side is read out of the built tool schema (`z.enum` options), not from a literal; the SDK side is read from the re-exported value; the core side from the enum. A test that hard-codes 14 names would pass while the surfaces diverged from each other — the exact failure mode of the hand-maintained blocked list.
- **Meta-assertion.** The parity test file is itself scanned for a hard-coded provider-name array; finding one fails the suite. The meta-assertion is unusual and deliberate: the test's value depends entirely on it deriving rather than restating, and nothing else enforces that.
- **Edge case:** if `z.enum` options are exposed as a readonly tuple, comparison must be order-insensitive (sort both sides) so a future reordering does not produce a false failure.
- **Negative case:** the suite must fail if a provider is present in the MCP schema but absent from the enum — simulated by constructing the schema from a locally-mutated copy of the enum inside the test and asserting the parity helper reports the difference.

#### Tasks

1. Write the RED cross-surface assertions and confirm they fail when fed a deliberately mismatched copy.
2. Implement a small shared parity helper inside the test file (sorted set comparison with a diff-rendering failure message).
3. Add the meta-assertion that no literal provider array exists in either parity test file.
4. Run both contract suites.

#### TDD

```
RED:     test_mcp_connect_tool_schema_matches_the_enum_exactly() — extracts the z.enum options from the built connect tool schema; asserts the sorted set equals the sorted CONNECTOR_PROVIDERS set
RED:     test_sdk_reexport_matches_the_core_enum_exactly() — imports CONNECTOR_PROVIDERS from '@usetheo/rag-sdk' and compares against the value reachable through the MCP dependency graph; asserts identical sorted sets
RED:     test_parity_helper_reports_a_provider_present_in_one_surface_only() — feeds the helper two sets differing by one member; asserts it fails and that the message names the differing member (negative case: proves the assertion can fail)
RED:     test_parity_test_files_contain_no_hardcoded_provider_list() — reads both parity test files as text; asserts neither contains a literal array of three or more known provider names (guards the derive-don't-restate discipline)
GREEN:   Implement the parity helper and the cross-surface assertions
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-mcp test && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

Pure set comparison over statically-imported values.

#### Acceptance Criteria

- [ ] All four assertions pass — `pnpm --filter @usetheo/rag-mcp test && pnpm --filter @usetheo/rag-api test` exits `0`.
- [ ] Neither parity test file contains a hard-coded provider list (proven by the meta-assertion, which is itself run).
- [ ] Introducing a fake 15th enum member locally makes `pnpm --filter @usetheo/rag-mcp test` exit `1` with a failure message containing the fake member name (executed once during development, output pasted into the commit body; the fake member is not committed).
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `wc -l <changed files>` reports every file at 500 lines or fewer.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected

---

## Phase 3: Prove the packed artifact installs and runs

**Objective:** pack all three publishable packages with `pnpm pack`, install them in a directory with no repository ancestor, and assert both a trivial entry import and one deep command — the secondary gate that covers what the static walk cannot.

### T3.1 — Build the pack → clean-install → two-tier import smoke

#### Objective

Create `packages/core/scripts/pack-smoke.ts`: for each publishable package, run `pnpm pack`, install the tarball into a temporary directory outside the repository tree, then assert (a) the entry module imports and (b) one deep command executes — plus a `--no-optional` variant proving the public barrels import without `openai`, and a consumer typecheck proving the SDK's declaration files resolve.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** implements the secondary gate as a script with a two-tier assertion per package, run against a scratch directory created outside the repo.

**Why it is necessary now:** per D1 the static gate cannot see `await import()` — and T1.3 deliberately introduced three of them, so the false-negative window is open exactly where this milestone wrote new code. Only a gate that **runs** the deep subtree closes it, which is why the reference gate installs and then executes two commands rather than checking a version string. Landing it after Phase 1 is required: the smoke cannot pass while the SDK's dependency block is empty.

#### Evidence

- The reference design, checkout-free with a two-tier assertion: `.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:136` (job), `:148` (setup-node, no checkout), `:162` (tier-1 entry assertion), `:176` (tier-2 deep command).
- The blind spot to avoid — a smoke whose isolation is `cd dist`, letting Node's resolution walk up to the repository's own `node_modules`: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests" (anthropic/openai `scripts/build:49-50`).
- The measured reason to use `pnpm pack` and never `npm pack`: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" rows E2 (`EUNSUPPORTEDPROTOCOL`) and E3 (pnpm rewrites the specifier).
- The measured runtime failure this gate must reproduce-then-prevent: row E4 (`ERR_MODULE_NOT_FOUND: Cannot find package '@usetheo/rag'`).
- The measured type failure it must also cover: row E5 (10 × `TS2307`).
- The counter-example of a gate that reports success while installing nothing: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 1 — Integration Tests".

#### Files to edit

```
packages/core/scripts/pack-smoke.ts (NEW) — pack, install into an out-of-tree tmpdir, run the two-tier assertions
packages/core/scripts/pack-smoke.test.ts (NEW) — unit tests for the pure helpers (scenario table, tmpdir placement, tarball naming)
packages/core/package.json — add the "test:pack" script
package.json (workspace root) — add the "test:pack" alias
```

#### Deep file dependency analysis

- **`packages/core/scripts/pack-smoke.ts` (NEW)** — reuses the same `tsx` runner as T0.1 (D7); no new dependency. It shells out to `pnpm pack` and `pnpm install` via `node:child_process`, and to `node --input-type=module -e '…'` for the import assertions.
- **`packages/core/scripts/pack-smoke.test.ts` (NEW)** — covered by the `scripts/**/*.test.ts` include added in T0.1; unit-tests only the pure helpers, because the end-to-end path is inherently slow and is exercised by the script itself in CI (`.claude/rules/testing.md § 2` — the E2E tier stays thin).
- **`packages/core/package.json` / root `package.json`** — one `scripts` entry each; no dependency blocks touched.

#### Deep Dives

- **Out-of-tree isolation is the whole gate.** The scratch directory must be created under the OS temp root (`os.tmpdir()`), never under the repository, because Node resolves `node_modules` by walking **up** the directory tree — a scratch dir inside the repo would silently resolve every missing specifier from the workspace store and the gate would pass while broken. Escaping isolation is the documented blind spot in the anthropic/openai smoke. The script asserts, before installing, that the scratch path does not have the repository root as an ancestor, and aborts loudly if it does.
- **Packing order.** `@usetheo/rag` first, then `@usetheo/rag-sdk` (which depends on it), then `@usetheo/rag-mcp` (which depends on the SDK). Each consumer installs the **sibling tarballs**, not registry versions, so a locally-broken dependency cannot be masked by a published one.
- **Two-tier assertions per package.** The harness differs by **publish shape**, which v1.0 missed (EC-3, EC-4): `@usetheo/rag` ships `.ts` source, so its consumer contract is a **typecheck**, not a bare Node import; `@usetheo/rag-mcp`'s entry module is a `bin` that boots a server on import, so importing it would hang the harness.
  - `@usetheo/rag` — **TypeScript consumer, not `node -e`.** Tier 1: a fixture `.ts` importing the root, compiled with `tsc --strict --moduleResolution nodenext`; assert zero diagnostics. Tier 2: the same fixture also imports `@usetheo/rag/contract/connector` and asserts `CONNECTOR_PROVIDERS.length === 14` under `tsx` (a deep subpath — where the barrel omission lived). Rationale: `packages/core/package.json:128-133` publishes `src/**/*.ts` with `exports` `default` conditions targeting `.ts`, and Node does not type-strip inside `node_modules`, so a bare `node -e "import '@usetheo/rag'"` is unsatisfiable **by design** and would make the gate permanently red for a non-defect. The typecheck is also what closes EC-2 end-to-end (the `@types` moves) and is the same instrument that measured E5.
  - `@usetheo/rag-sdk` — plain Node (it ships compiled `dist`). Tier 1: `import { RagClient } from '@usetheo/rag-sdk'` and construct one. Tier 2: `import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk'` and assert `length === 14`. Plus a **TypeScript** consumer fixture importing SDK types under `tsc --strict` asserting zero diagnostics — that is the direct E5 assertion, and after D2's v1.1 correction it is the half of the SDK contract that actually depends on `@usetheo/rag` being declared.
  - `@usetheo/rag-mcp` — plain Node, but **never import the entry module**. `packages/mcp/src/index.ts:20`,`:46` calls `main()` unconditionally and `server.connect(new StdioServerTransport())` holds stdin open; `import '@usetheo/rag-mcp'` would hang until the CI job timeout, and a timeout is not a legible verdict. Tier 1: `import '@usetheo/rag-mcp/server'` — the non-booting subpath already declared in the manifest `exports`. Tier 2: spawn the `bin` (`theo-rag-mcp --transport stdio`) as a child process, assert the line `[theo-rag-mcp] connected over stdio` appears on **stderr** within a bounded timeout, then kill it. The spawned graph is the exact one E4 measured failing, and it is the nango two-tier design applied faithfully (`.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml:162`, `:176` — boot the entry, then drive a deep subtree).
- **Every scenario carries a timeout.** No scenario blocks unbounded; a scenario that exceeds its budget is a **failure** with the elapsed time reported, never a hang. Without this, EC-3's class of defect degrades the gate from "red" to "inconclusive".
- **The `--no-optional` variant.** A second install of `@usetheo/rag` with optional peers excluded, followed by `import '@usetheo/rag/llm-providers'` and `import '@usetheo/rag/embedders'`. Expected: both resolve and do not throw. The variant is the SIS-3 proof the DoD requires as a CI job rather than an inspection.
- **The consumer typecheck.** A fixture `tsconfig.json` (`strict`, `moduleResolution: nodenext`) plus one `.ts` file importing SDK types, compiled with the workspace's `typescript` inside the scratch dir. Expected: zero diagnostics. The fixture is the E5 proof.
- **Failure reporting.** Every failure prints: package name, tier, the exact command run, and full stderr. A stack trace with no context is why D1 relegates this to the secondary gate — the reporting must compensate.
- **Determinism.** No network call to OpenAI, no database, no MCP stdio session — only module resolution and pure constructions. Third-party deps of the tarballs still come from the pnpm store/registry, which is the one external dependency (see `## Failure scenarios`).
- **Cleanup.** The scratch directory is removed on success and **retained** on failure, with its path printed, so a CI failure is reproducible locally.
- **Edge case:** `pnpm pack` writes the tarball into the package directory by default; the script must capture the emitted filename from stdout rather than reconstructing `name-version.tgz` (scoped names are mangled).
- **Negative case:** the script must fail — not silently skip — if `pnpm pack` produces no tarball, if the tarball manifest still contains a `workspace:` specifier, or if zero packages were discovered.

#### Pseudo-code / Signatures

```pseudocode
type Scenario = { pkg: string, tier: 1|2, code: string, expect: 'resolves' }

function packSmoke(): number
  root = repoRoot()
  scratch = mkdtemp(os.tmpdir())                          -- MUST NOT be under root
  assert(!isAncestor(root, scratch), 'scratch dir must be outside the repo tree')
  tarballs = {}
  for pkg in ['core','sdk','mcp']:                        -- dependency order
    out = exec('pnpm pack', cwd=packageDir(pkg))
    tarballs[pkg] = parseTarballPath(out)
    assertNoWorkspaceSpecifier(tarballs[pkg])             -- guards E2 regressions
  exec(`npm install --no-save ${allTarballs}`, cwd=scratch)
  failures = []
  for s in scenarios():                                   -- 6 scenarios, 2 tiers x 3 pkgs
    r = exec(`node --input-type=module -e ${s.code}`, cwd=scratch)
    if r.exitCode !== 0: failures.push({...s, stderr: r.stderr})
  failures += runNoOptionalVariant(scratch, tarballs)
  failures += runConsumerTypecheck(scratch)
  if failures.isEmpty(): rm(scratch); print('pack smoke: OK'); return 0
  print(renderFailures(failures)); print(`scratch retained at ${scratch}`); return 1

# Example — the BND-1 regression, caught
input:  packages/mcp/package.json without '@usetheo/rag-sdk' in dependencies
output: exit 1
        FAIL @usetheo/rag-mcp tier 2
          cmd: node --input-type=module -e "import {TOOLS} from '@usetheo/rag-mcp/server'"
          stderr: Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@usetheo/rag-sdk'
```

#### Tasks

1. Write the RED unit tests for the pure helpers (`parseTarballPath`, `isAncestor`, `scenarios()`, `assertNoWorkspaceSpecifier`); confirm they fail.
2. Implement the helpers and the orchestration.
3. Implement the six two-tier scenarios.
4. Implement the `--no-optional` variant.
5. Implement the consumer typecheck fixture and its invocation.
6. Implement failure rendering + scratch retention on failure.
7. Add `"test:pack"` to `packages/core/package.json` and the root alias.
8. Run it against the post-Phase-1 tree and record the passing output in the commit body.
9. Re-run it once with `@usetheo/rag` temporarily removed from the SDK's `dependencies` and confirm it fails at SDK tier 2 — the falsifiability proof; revert immediately and record the output.

#### TDD

```
RED:     test_scratch_dir_is_rejected_when_it_is_inside_the_repo_tree() — calls the guard with a path under the repo root; asserts it throws a typed error naming the path (this guard IS the gate; a scratch dir inside the repo silently resolves everything)
RED:     test_parse_tarball_path_handles_a_scoped_package_name() — feeds real `pnpm pack` stdout for '@usetheo/rag'; asserts the returned path ends with the emitted filename, not a reconstructed 'name-version.tgz'
RED:     test_assert_no_workspace_specifier_fails_on_a_manifest_containing_workspace_protocol() — feeds a fixture manifest with "workspace:*"; asserts it throws naming the offending dependency (guards the E2 masking regression)
RED:     test_assert_no_workspace_specifier_passes_on_a_rewritten_manifest() — feeds a manifest with a concrete version; asserts no throw
RED:     test_scenarios_cover_two_tiers_for_each_publishable_package() — asserts scenarios() yields exactly 6 entries, 2 per package, and that no tier-2 scenario is a bare entry import (a two-tier gate whose second tier is another shallow import is theatre)
RED:     test_core_scenarios_use_the_typescript_consumer_harness_not_bare_node() — asserts both '@usetheo/rag' scenarios have harness === 'tsc'|'tsx', never 'node' (EC-4: core ships .ts; a bare node import is unsatisfiable by design and would make the gate permanently red for a non-defect)
RED:     test_mcp_scenarios_never_import_the_entry_module() — asserts no '@usetheo/rag-mcp' scenario imports the bare package specifier; tier 1 targets the '/server' subpath and tier 2 spawns the bin (EC-3: packages/mcp/src/index.ts boots a stdio server at import and would hang the harness)
RED:     test_every_scenario_declares_a_timeout() — asserts each scenario carries a positive timeout budget; a scenario without one can hang the job, and a timeout is not a legible verdict
RED:     test_a_scenario_exceeding_its_timeout_is_reported_as_a_failure() — drives the runner with a deliberately-blocking scenario; asserts a non-zero return and a message naming the scenario and the elapsed budget, never a silent pass (negative case)
RED:     test_render_failures_includes_the_command_and_stderr() — asserts the rendered output contains the failing command string and the captured stderr
RED:     test_pack_smoke_fails_when_zero_packages_are_discovered() — drives the orchestration with an empty package list; asserts a non-zero return and an explicit reason, never a silent success (negative case per rules/testing.md § 4.1)
GREEN:   Implement packages/core/scripts/pack-smoke.ts
REFACTOR: Keep the file ≤ 500 LoC; split the scenario table into a sibling module if it grows
VERIFY:  pnpm --filter @usetheo/rag test && pnpm test:pack
```

#### Concurrency tests

(none — single-threaded)

The script runs its scenarios sequentially by design: parallel installs into one scratch directory would race on `node_modules`, and the gate's value is determinism, not speed.

#### Acceptance Criteria

- [ ] `pnpm test:pack` exits `0` against the post-Phase-1 tree.
- [ ] With `@usetheo/rag` temporarily removed from the SDK's `dependencies`, `pnpm test:pack` exits `1` and names SDK tier 2 (falsifiability proof, recorded in the commit body, change reverted).
- [ ] The scratch directory used is under `os.tmpdir()` and is asserted not to be a descendant of the repository root.
- [ ] The `--no-optional` variant imports both public barrels without throwing.
- [ ] The SDK consumer typecheck fixture reports zero diagnostics (E5 closed end-to-end) **and** the core consumer typecheck fixture reports zero diagnostics (EC-2 closed end-to-end — the `@types` moves proven from outside the workspace).
- [ ] No scenario imports `@usetheo/rag-mcp`'s entry module, and every scenario has a timeout budget (EC-3); the MCP tier-2 spawn observes `connected over stdio` on stderr and exits within budget.
- [ ] No `@usetheo/rag` scenario runs under bare `node` (EC-4).
- [ ] `pnpm pack` is used; the string `npm pack` appears nowhere in the script.
- [ ] Pass: complexity — `npx eslint --no-eslintrc --rule '{"complexity":["error",10]}' <changed files>` exits `0` (every function under 10).
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `pack-smoke.ts` ≤ 500 lines.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected

---

### T3.2 — Wire the smoke into CI and guard against publishing from the repo root

#### Objective

Add a `packaging` job to `.github/workflows/ci.yml` running `pnpm test:pack`, and add a `prepublishOnly` guard that unconditionally fails to all three publishable packages.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** one CI job plus three one-line manifest entries.

**Why it is necessary now:** per D6 theo-rag has no npm-publish job today, so the moment before the first one is written is exactly when the invariant gets encoded — after a publish habit forms, the guard reads as an obstacle rather than a contract. The CI job matters for the same reason as T0.2: a gate only a developer can run by hand is a convention.

#### Evidence

- The guard to copy, which unconditionally exits non-zero: `.claude/knowledge-base/references/anthropic-sdk/package.json:22` and `.claude/knowledge-base/references/openai-node/package.json:22`.
- The joined-gate CI shape: `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml:90-100`.
- theo-rag currently publishes a Docker image only: `.github/workflows/publish.yml`.
- The pre-existing `publish:check` script in `packages/core/package.json` (`npm publish --dry-run --tag next`) — which must be reconciled with the guard rather than silently left to break.

#### Files to edit

```
.github/workflows/ci.yml — add a `packaging` job running pnpm test:pack
packages/core/package.json — add prepublishOnly; reconcile the existing publish:check script
packages/sdk/package.json — add prepublishOnly
packages/mcp/package.json — add prepublishOnly
packages/mcp/tests/contract/dependency-integrity.contract.test.ts — assert the guard exists on all three manifests
```

#### Deep file dependency analysis

- **`.github/workflows/ci.yml`** (Baseline row: 56 LoC + the `dependencies` job from T0.2) — the new job is additive; the existing jobs must remain unchanged. It must reuse the same pinned action SHAs and `runs-on: [self-hosted, linux, x64]`.
- **`packages/core/package.json`** (Baseline row: 209 LoC) — gains `prepublishOnly`. Its existing `publish:check` (`npm publish --dry-run --tag next`) will now trip the guard; that is the intended behavior, but the script must be updated to `pnpm publish --dry-run --no-git-checks` in the same commit so a dry run does not read as a broken script (D6 also forbids `npm` here).
- **`packages/sdk/package.json`**, **`packages/mcp/package.json`** — gain one script entry each; no other field touched.

#### Deep Dives

- **The guard's exact shape.** `"prepublishOnly": "echo 'publish via the release workflow: pnpm pack + pnpm publish from the package dir' && exit 1"` — the message must name the intended path, or the guard teaches nothing when it fires.
- **Why `prepublishOnly` and not `prepublish`.** `prepublishOnly` runs on publish only, never on install; `prepublish` fires on plain `npm install` in older clients and would break every developer's setup — a guard that breaks the inner loop gets deleted within a week.
- **The job must not be `continue-on-error`.** Same reasoning as T0.2.
- **Edge case:** `pnpm publish --dry-run` still executes lifecycle scripts in some versions; if the dry run is found to trip the guard, the correct resolution is to drop the `publish:check` script entirely (it verifies nothing the packaging smoke does not already verify more strongly) rather than to weaken the guard.
- **Negative case:** the contract test must fail if any publishable package lacks the guard, including a future fourth package — so it derives the package list the same way T0.1 does rather than naming three manifests.

#### Tasks

1. Write the RED contract assertions; confirm they fail.
2. Add the `packaging` job to `.github/workflows/ci.yml`.
3. Add `prepublishOnly` to all three publishable manifests.
4. Reconcile `packages/core`'s `publish:check` with the guard (rewrite to `pnpm`, or remove it if the dry run trips the guard — record which, and why, in the commit body).
5. Confirm in CI that the `packaging` job runs and is green.

#### TDD

```
RED:     test_every_publishable_package_declares_a_prepublishOnly_guard() — derives the publishable package list from the workspace (never hard-coded); asserts each manifest has scripts.prepublishOnly containing 'exit 1'
RED:     test_prepublishOnly_message_names_the_intended_publish_path() — asserts the guard string mentions 'pnpm' (a guard that only says "no" teaches nothing)
RED:     test_no_publishable_manifest_uses_npm_pack_or_npm_publish_in_a_script() — greps every publishable manifest's scripts for 'npm pack' / 'npm publish'; asserts zero matches (D6: npm pack masks BND-1 behind EUNSUPPORTEDPROTOCOL)
RED:     test_ci_workflow_declares_a_packaging_job() — parses .github/workflows/ci.yml; asserts jobs.packaging exists and one of its steps runs 'test:pack'
RED:     test_ci_packaging_job_is_not_continue_on_error() — asserts neither the job nor any step sets continue-on-error: true
GREEN:   Add the packaging job and the three guards; reconcile publish:check
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests

(none — single-threaded)

Manifest and workflow parsing only.

#### Acceptance Criteria

- [ ] All three publishable manifests declare a `prepublishOnly` guard that exits non-zero.
- [ ] No publishable manifest script invokes `npm pack` or `npm publish`.
- [ ] `.github/workflows/ci.yml` declares a `packaging` job running `pnpm test:pack`, observed green in CI.
- [ ] The five RED assertions pass — `pnpm --filter @usetheo/rag-mcp test` exits `0` and the reported test count rises by 5.
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `wc -l <changed files>` reports every file at 500 lines or fewer.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] CHANGELOG `[Unreleased]` updated under `§ Added` (both gates)
- [ ] File-size budget respected

---

## Phase 4: Record the decisions

**Objective:** promote the audit's draft ADR into the knowledge base as a revised, executed decision, and close the CHANGELOG contract.

### T4.1 — Promote and revise ADR 0012 → `.claude/knowledge-base/adrs/0007`

#### Objective

Write `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md`, revising the audit draft to record the decision **actually taken** (D4: optional peer + lazy import + typed error), its alternatives, its measured basis, and its consequences.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does:** authors a new ADR in the knowledge base, revising rather than copying the draft at `system-design-output/adr/0012-contrato-de-optional-dependencies.md`, and marks the draft as superseded-by so the audit trail resolves in both directions.

**Why it is necessary now:** `ROADMAP-v9.md § M0` lists the promotion as a DoD bullet, and `ROADMAP-v9.md § Restrições rígidas` requires the six audit drafts to be "promovida … revisada, não copiada". Doing it last is deliberate: the draft explicitly declines to choose between its options A and B, and an ADR that records a decision before it is executed is a proposal, not a record. Phase 1 executed option B **plus** a third element the draft did not contemplate (the structural-interface type isolation, forced by the source-shipping property), so the revision has real content to add.

#### Evidence

- The draft, status `proposed`, which explicitly leaves the choice open: `system-design-output/adr/0012-contrato-de-optional-dependencies.md` ("Escolher **A ou B** explicitamente e registrar a escolha").
- The next free ADR id in the knowledge base: `.claude/knowledge-base/adrs/` currently holds `0001`, `0003`, `0004`, `0005`, `0006` → `0007`.
- The census that decides the manifest block: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 2 — Dependencies".
- What the draft had no way to know, because it analysed source rather than the published artifact: the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Measured baseline (experiments run against theo-rag, 2026-07-25)" rows E5 and E6.
- The rule that forced the typed error where the corpus has no prior art: `.claude/rules/error-handling.md § 2`.

#### Files to edit

```
.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md (NEW) — the promoted, revised ADR
system-design-output/adr/0012-contrato-de-optional-dependencies.md — status: proposed -> superseded; add a pointer to 0007
CHANGELOG.md — [Unreleased] entries closing the milestone's public-facing story
```

#### Deep file dependency analysis

- **`.claude/knowledge-base/adrs/0007-…` (NEW)** — referenced by the CHANGELOG entry and by `ROADMAP-v9.md § M0`'s DoD. Follows the MADR frontmatter shape the sibling ADRs in the same directory use.
- **`system-design-output/adr/0012-…`** — the audit's own artifact; editing only its status line and adding a supersession pointer preserves the audit trail. Leaving it `proposed` after the decision was made and shipped is the "rascunho órfão" failure mode `ROADMAP-v9.md § M2` names explicitly.
- **`CHANGELOG.md`** — Baseline row: `[Unreleased]` section structure preserved; entries are added under the existing `Added` / `Changed` / `Fixed` headings in the order the format mandates.

#### Deep Dives

- **What the revision must add beyond the draft:** (a) the decision is B, not A, with the 0/238 and 0/18 census as the basis; (b) the block is `peerDependenciesMeta.optional`, which the draft never named; (c) the type-level half — a source-shipping package cannot keep `import type … from 'openai'` in a public option type, which the draft missed because it analysed source rather than the published artifact; (d) the typed error, which the corpus does not do and this project does anyway because a project rule requires it; (e) the standing invariant that the dependency linter now enforces, so the contract cannot drift back silently.
- **Consequences to record honestly:** unmet-peer warnings in some package managers; three factories gain an internal indirection; a consumer using OpenAI must now install it explicitly.
- **CHANGELOG discipline** (Unbreakable Rule 6): entries are written for the consumer, one line each, referencing the milestone. `§ Added` — the two gates, the two connector providers; `§ Changed` — the SDK's new runtime dependency, `openai` becoming an optional peer, the narrowed embedder option types; `§ Fixed` — the MCP runtime resolution failure, the SDK published-types leak, the contract barrel omission.

#### Tasks

1. Write the RED assertions (below); confirm they fail.
2. Author `0007-contrato-de-optional-dependencies.md` with MADR frontmatter, the decision, ≥ 2 rejected alternatives with reasons, the measured basis, and the consequences.
3. Flip the draft's status to `superseded` and add the pointer to 0007.
4. Write the CHANGELOG entries under `[Unreleased]`.

#### TDD

```
RED:     test_adr_0007_exists_and_has_madr_frontmatter() — asserts the file exists and its frontmatter carries status/date/decision-makers keys, matching the sibling ADRs in the directory
RED:     test_adr_0007_records_at_least_two_rejected_alternatives() — asserts the alternatives section names >= 2 rejected options, each with a reason (the plan-confidence ADR-completeness contract)
RED:     test_audit_draft_0012_is_marked_superseded_and_points_at_0007() — asserts the draft's frontmatter status is 'superseded' and its body references 0007 (no orphan draft)
RED:     test_changelog_unreleased_mentions_the_milestone_defects() — asserts [Unreleased] contains entries naming the MCP resolution failure, the SDK types leak and the optional-peer change (Unbreakable Rule 6)
GREEN:   Author the ADR, flip the draft, write the CHANGELOG entries
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-mcp test
```

#### Concurrency tests

(none — single-threaded)

Documentation authoring with file-content assertions.

#### Acceptance Criteria

- [ ] `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md` exists with MADR frontmatter and ≥ 2 rejected alternatives.
- [ ] The ADR states the decision as executed — `grep -c 'optional peer\|await import\|structural interface\|typed error' .claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md` returns a non-zero count and the file contains no "escolher A ou B" wording.
- [ ] `system-design-output/adr/0012-…` is `superseded` and points at 0007.
- [ ] `CHANGELOG.md` `[Unreleased]` carries entries under `Added`, `Changed` and `Fixed` covering every user-visible change in this milestone.
- [ ] The four RED assertions pass — `pnpm --filter @usetheo/rag-mcp test` exits `0` and the reported test count rises by 4.
- [ ] Pass: lint — `pnpm -r lint` exits `0` and prints zero warnings for the changed files.
- [ ] Pass: size — `wc -l <changed files>` reports every file at 500 lines or fewer.

#### DoD

- [ ] All tasks completed and validated
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] CHANGELOG `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] File-size budget respected

---

## Deliberately out of scope

Recorded so the omissions are decisions rather than gaps (`.claude/rules/parsimony-ladder.md` rung 1):

- **publint + attw** (Blueprint recommendation 7, MEDIUM). The blueprint itself flags that 4/10 peers use them, that they do **not** detect undeclared runtime dependencies, and that they risk emitting noise against a source-shipping package. Adding a third layer whose value is unverified against this repository's shape would violate rung 1. Recorded as **Q3**.
- **Subpath-export isolation for optional providers** (D4 alternative b). Stronger than lazy import, but it restructures the core package's public surface — a second risk dimension, which `ROADMAP-v9.md § Restrições rígidas` forbids bundling into one milestone.
- **Splitting `packages/api/src/worker.ts`** (1165 LoC, over budget). Recorded as **Q1**; T2.1 is constrained to be net-negative on that file so the milestone does not make it worse.
- **An actual npm-publish workflow.** M0 makes publishing *safe*; deciding *when* to publish is a separate product decision. The `prepublishOnly` guards are written precisely so that decision must be made explicitly.
- **Making `@usetheo/rag` ship a compiled `dist` instead of `.ts` source** (surfaced by EC-1). It would allow a true value re-export from the SDK and let the packaging smoke use a plain Node import for core, simplifying both. It also changes the package's publish shape, its entire `exports` map and its build wiring — a second risk dimension, forbidden in one milestone by `ROADMAP-v9.md § Restrições rígidas`. The v1.1 design works correctly with the source-shipping shape and does not foreclose the change. Recorded as **Q5**.

## Coverage Matrix

| # | Gap / Requirement (source) | Task(s) | Resolution |
|---|---|---|---|
| 1 | BND-1 — MCP value-imports `@usetheo/rag` while it is a devDependency; the unresolvable specifier is already in `dist` (`ROADMAP-v9.md § M0`) | T1.1 | MCP repointed at `@usetheo/rag-sdk`; core removed from the MCP manifest; proven by `test:deps` + pack-smoke MCP tier 2 |
| 2 | DoD bullet 1 — `pnpm pack` of `@usetheo/rag-mcp` + clean install **outside the workspace** starts without `ERR_MODULE_NOT_FOUND`, output committed | T3.1, T3.2 | Out-of-tree scratch install with a two-tier assertion; wired as the `packaging` CI job; output recorded in the commit body |
| 3 | DoD bullet 2 (NEW defect, E5) — the SDK's published `.d.ts` require dependencies it does not declare (10 × TS2307) | T1.1, T3.1 | `@usetheo/rag` moved into the SDK's `dependencies`; consumer typecheck fixture in the pack smoke proves zero diagnostics |
| 4 | BND-10 / DoD bullet 3 — the contract barrel exports 8 of 9 slices, or the omission is justified in an ADR | T1.2 | Ninth slice exported; filesystem-derived parity test prevents recurrence; recorded as hygiene, not the BND-1 fix (D3) |
| 5 | SIS-3 / DoD bullet 4 — `pnpm install --no-optional` + public barrel import must not throw; `openai` becomes lazy or moves to `dependencies` (ADR decides) | T1.3, T3.1 | ADR D4 decides: optional peer + lazy `await import` + structural interfaces; proven by the `--no-optional` variant of the pack smoke, a CI job, not inspection |
| 6 | DEL-17 / DoD bullet 5 — one source of truth for connector providers; `confluence`/`jira` reachable from SDK and MCP, or removed; contract test proves the 3 surfaces cannot diverge | T2.1, T2.2 | `Record<ConnectorProvider, …>` makes builder drift a compile error; both providers added to the enum; cross-surface parity test derives both sides |
| 7 | DoD bullet 6 — ADR promoted from `system-design-output/adr/0012` | T4.1 | Promoted and revised as `.claude/knowledge-base/adrs/0007`; draft marked superseded |
| 8 | DoD bullet 7 (wiring triad) — CI job that packs and clean-installs the **3** publishable packages | T3.1, T3.2 | `packaging` job; three packages discovered from the workspace, not hard-coded |
| 9 | DoD bullet 7 (wiring triad) — registry contract test | T2.2 | Cross-surface parity assertions with a meta-assertion against hard-coded lists |
| 10 | DoD bullet 7 (wiring triad) — packaging failure is observable in CI | T0.2, T3.2 | Two standalone CI jobs (`dependencies`, `packaging`), neither `continue-on-error`, each asserted by contract tests |
| 11 | DoD bullet 7 — the **primary** gate is a static dev-vs-prod dependency linter | T0.1, T0.2 | Linter built and CI-wired FIRST, RED against the current tree, then green after Phases 1–2 |
| 12 | DoD amendment 1 — `npm pack` → `pnpm pack` | T3.1, T3.2 | `pnpm pack` only; `assertNoWorkspaceSpecifier` guards the masking regression; contract test forbids `npm pack`/`npm publish` in any publishable manifest |
| 13 | DoD amendment 2 — "4 packages" → 3 | T0.1, T3.1 | Publishable packages derived from the workspace by excluding `private: true`; yields three and cannot silently miss a fourth |
| 14 | DoD amendment 3 — new criterion for the SDK `.d.ts` defect | T1.1, T3.1 | Covered by rows 3 and 8 |
| 15 | Top risk 1 — do not create the `mcp → core` edge the topology avoids | T1.1, T2.2 | SDK re-export route (D2); contract test asserts MCP declares core in no manifest block and imports it nowhere in source |
| 16 | Top risk 2 — the packaging gate exposes analogous defects in the other packages; those are in scope | T0.1, T3.1 | Both gates audit **all three** publishable packages, not just MCP; T0.1's RED baseline already surfaced the SDK defect (E5) |
| 17 | TRD-19 (`suggests_adr`) — the optional-dependency contract is undocumented | T4.1 | ADR 0007 records it, with the linter as the standing enforcement |
| 18 | Rule 6 — CHANGELOG discipline | T1.2, T1.3, T2.1, T3.2, T4.1 | `[Unreleased]` entries under `Added` / `Changed` / `Fixed` |
| 19 | EC-1 (MUST FIX) — a value re-export from a `.ts`-shipping core would relocate BND-1 to the SDK, not close it | T1.1 (+ ADR D2 revised) | SDK owns the runtime array locally under a two-sided `satisfies` binding to core's union; `test_sdk_emitted_js_names_no_core_specifier` is the standing guard |
| 20 | EC-2 (MUST FIX) — five shipped core sources bare-import types backed only by `@types/*` devDependencies | T0.1 (classifier `@types/X` rule), T1.3 (step 6b manifest move) | `@types/hast` / `@types/mdast` / `@types/papaparse` promoted to `dependencies`; classifier no longer false-positives; proven end-to-end by T3.1's core typecheck fixture |
| 21 | EC-3 (MUST FIX) — the MCP entry module boots a stdio server, so the smoke would hang | T3.1 | Tier 1 targets the `/server` subpath; tier 2 spawns the bin with a bounded timeout and asserts the stderr banner; every scenario carries a timeout |
| 22 | EC-4 (MUST FIX) — bare `node -e "import '@usetheo/rag'"` is unsatisfiable for a source-shipping package | T3.1 | Core scenarios run under a TypeScript consumer harness (`tsc --strict` + `tsx`), not bare Node |
| 23 | EC-5/EC-6/EC-7 (test-level findings) — re-export declarations, the loader's variable specifier, and transitive `ERR_MODULE_NOT_FOUND` misattribution | T0.1, T1.3 | Five additional RED tests added to the respective TDD blocks |
| 24 | EC-8/EC-9 (test-level findings) — enum widening breaks a count assertion or an exhaustive `switch`; the new union arms need route binding | T2.1 | Pre-edit grep step + `pnpm -r typecheck` as the exhaustiveness proof; SDK arm test binds the shape to the route, not to a comment |

**Coverage: 24/24 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] `pnpm test:deps` exits `0` (it exits `1` with 4 findings at `ed5faac` — the RED baseline recorded in T0.1's commit)
- [ ] `pnpm test:pack` exits `0`, and its falsifiability was demonstrated once by a reverted deliberate break (T3.1)
- [ ] File-size budget respected for every **new** file (per `.claude/rules/architecture.md`); `packages/api/src/worker.ts` did not grow (pre-existing breach out of scope, Q1)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved across the public API — every change is additive (two enum members, one barrel export, three SDK exports) except the deliberately-narrowed embedder option types, which are recorded under `§ Changed`
- [ ] `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md` exists; `system-design-output/adr/0012-…` is `superseded`
- [ ] **Runtime-metric proof** — the two gates ARE this milestone's observability, and "the code exists" is not proof they fire. Both must be observed in a real CI run on the working branch: the `dependencies` job observed **red** at T0.2 and **green** after T1.3, and the `packaging` job observed **green** after T3.2, with both run URLs recorded in the implementation log. A gate that has never failed and never passed in CI is unproven.
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND the PR is merged, move this plan to `.claude/knowledge-base/plans/completed/v9-m0-published-package-integrity-plan.md`

## Failure scenarios

M0 touches external I/O: the npm/pnpm registry (tarball dependency resolution during the smoke install), the local filesystem outside the repository (scratch install directory), the CI runner, and — through the providers changed in T1.3 — the OpenAI HTTP API.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| npm registry (via `pnpm install` inside the scratch dir) | Network unreachable / registry 5xx during the smoke install | Run `pnpm test:pack` with `npm_config_registry` pointed at a closed port | The script exits `1` with the install stderr and the retained scratch path; it **never** exits `0` on an install it failed to perform (the documented "job that installs nothing but reports PASSED" anti-pattern) |
| `pnpm pack` (local tooling) | Produces no tarball, or a tarball whose manifest still contains `workspace:*` | Unit test `test_assert_no_workspace_specifier_fails_on_a_manifest_containing_workspace_protocol` feeds a fixture manifest carrying the protocol | Throws a typed error naming the offending dependency; the smoke aborts before running any scenario, so an uninstallable tarball can never be reported green (guards the E2 masking failure) |
| Filesystem — scratch directory | `mkdtemp` lands inside the repository tree (e.g. `TMPDIR` overridden to a repo path) | Unit test `test_scratch_dir_is_rejected_when_it_is_inside_the_repo_tree` calls the guard with a repo-relative path | Throws a typed error naming the path and aborts. Without this the gate silently resolves every specifier from the workspace store and passes while broken — the exact `cd dist` blind spot the blueprint documents |
| `openai` module resolution (optional peer) | Package absent at runtime (`--no-optional` install, or a consumer who never installed it) | `test_openai_embedder_surfaces_the_typed_error_when_the_peer_is_absent` injects a rejecting importer; the pack smoke's `--no-optional` variant reproduces it end-to-end | Public barrel imports resolve and do **not** throw; only the OpenAI factory's async path rejects, with `OptionalDependencyMissingError` naming `openai` and the install command (`.claude/rules/error-handling.md § 2`) |
| `openai` module resolution — non-resolution failure | The module exists but throws during its own import (broken install, incompatible engine) | `test_loader_rethrows_a_non_resolution_error_unchanged` injects a `TypeError` | The original error propagates unwrapped and unswallowed; it is **not** reported as a missing dependency, which would send the operator down the wrong path |
| OpenAI HTTP API (chat / embeddings / transcription) | 5xx, timeout, rate limit | Not reproduced by this plan — the existing `executeWithBackoff` retry path (`packages/core/src/domain/embedders/_internal/execute-with-backoff.ts`) and the existing provider unit tests own this behavior, and T1.3 must not change it | Unchanged from today. T1.3's acceptance criteria require the existing OpenAI provider unit tests to pass **unmodified**, which is the proof that retry/error behavior was preserved |
| CI runner (self-hosted) | Job never starts (runner offline) or is silently skipped | `test_ci_dependency_job_runs_on_the_self_hosted_runner` + `test_ci_packaging_job_is_not_continue_on_error` | A gate can never report success without running: no `continue-on-error`, and the Global DoD requires both jobs to be **observed** red-then-green / green in real runs with URLs recorded |

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER Phases 0–4 are complete. The plan is NOT done until this chain passes.

**Objective:** validate that the two gates fire in a real CI workload and that the published artifacts genuinely install and import outside the workspace.

### Execution

```
pnpm install --frozen-lockfile
pnpm -r typecheck                 # zero type errors
pnpm -r lint                      # zero lint warnings
pnpm -r test                      # unit + contract suites, every package
pnpm test:deps                    # PRIMARY gate — must exit 0
pnpm test:pack                    # SECONDARY gate — must exit 0
```

Integration and e2e suites (unchanged by this plan, run to prove no regression):

```
pnpm --filter @usetheo/rag-api test:integration
pnpm --filter @usetheo/rag test:e2e
```

Failure-scenario pass (the chaos equivalent for this plan — every row of `## Failure scenarios` that is mechanizable):

```
pnpm --filter @usetheo/rag test -- load-optional-module pack-smoke check-dependencies
npm_config_registry=http://127.0.0.1:1 pnpm test:pack   # expect exit 1 with install stderr, NOT exit 0
```

### Acceptance Criteria

- [ ] All test suites green — `pnpm -r test`, `pnpm --filter @usetheo/rag-api test:integration` and `pnpm --filter @usetheo/rag test:e2e` each exit `0`
- [ ] Coverage ≥ 90% on changed files; the two gate scripts' pure helpers at 100%
- [ ] Zero type errors — `pnpm -r typecheck` exits `0`
- [ ] Zero lint warnings — `pnpm -r lint` exits `0`
- [ ] `pnpm test:deps` exits `0` — measured against the `1`-with-4-findings baseline recorded in T0.1
- [ ] `pnpm test:pack` exits `0`; the deliberate-break run recorded in T3.1 exited `1` naming SDK tier 2
- [ ] Runtime-metric proof — the `dependencies` CI job is observed red at T0.2's commit and green at HEAD; the `packaging` CI job is observed green at HEAD; both run URLs recorded in the implementation log
- [ ] Failure scenarios green — every mechanizable row of `## Failure scenarios` was exercised and the expected behavior observed; the two non-mechanizable rows (OpenAI HTTP behavior, CI runner offline) are covered by "existing tests pass unmodified" and by the workflow contract assertions respectively

### If Validation Fails

1. Identify which failures are caused by this plan's changes vs pre-existing (the `worker.ts` LoC breach and any GraphRAG-related finding are pre-existing and belong to later v9 milestones).
2. Fix all plan-caused failures before declaring the plan complete.
3. Re-run the validation chain to confirm fixes.
4. Pre-existing issues are logged in the PR description but do NOT block plan completion.

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): `@usetheo/rag` publishes only `.ts` source, so the SDK's proposed **value** re-export cannot resolve at runtime
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.1 (and ADR D2, which T1.1 executes)
- **Family:** Format / Boundary
- **Scenario:** `packages/core/package.json:128-133` publishes `files: ["src/**/*.ts", …]` — **no `dist`** — and every `exports` entry's `default` condition points at a `.ts` file (`"./contract/connector": { "default": "./src/contract/connector/index.ts" }`). Node's type-stripping is disabled inside `node_modules`, and the repo's floor is `node >= 22.19.0` (root `package.json` `engines`). Today this is invisible because **every** `@usetheo/rag` reference in the SDK is `import type` — erased at emit, so `dist/index.js` never names the package. T1.1 adds the first **value** re-export: the SDK's emitted `dist/index.js` will contain `export { CONNECTOR_PROVIDERS } from '@usetheo/rag/contract/connector'`, which a plain Node consumer cannot load. BND-1 is not fixed — it is relocated from `mcp` to `sdk`.
- **Impact:** the milestone's headline fix does not work. T3.1's SDK tier-2 assertion (`import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk'`) fails, which is the gate working correctly — but the plan would have to be re-planned mid-implementation, which `.claude/rules/cycle-plan.md § Anti-patterns` forbids.
- **Suggested fix:** keep the **type** re-export from core (erased, correct) and declare the runtime array **locally** in the SDK as `export const CONNECTOR_PROVIDERS = [...] as const satisfies readonly ConnectorProvider[];` — nango's free-floating tuple assertion for two surfaces that cannot import each other at runtime (the M0 blueprint `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md` § "Coverage Corner 4 — Techniques" D; `.claude/knowledge-base/references/nango/packages/utils/lib/api-key-scopes.ts:55`, `:60`). Drift becomes a compile error, not a duplication. ADR D2 must record this correction; `@usetheo/rag` still moves to the SDK's `dependencies` (E5 is a *type* break, and the type resolution genuinely needs the declaration).

### EC-2 (auto-absorbed): five shipped core sources bare-import types backed only by `@types/*` **devDependencies** — the T0.1 linter will fire on them, and they are real consumer breaks
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T0.1 (classifier), T1.3 (manifest hygiene)
- **Family:** Input / Format
- **Scenario:** `packages/core/src/domain/loaders/rehype-html-loader.ts:1` and `packages/core/src/domain/elements/html-extractor.ts:11` import from `'hast'`; `remark-md-loader.ts:1` and `markdown-extractor.ts:13` from `'mdast'`; `csv-loader.ts:7` from `'papaparse'`. None of `hast`/`mdast` is any dependency block — their types come from `@types/hast` / `@types/mdast`, which sit in **devDependencies**. As specified, T0.1's classifier resolves the specifier `hast` against the manifest, finds nothing, and reports `MissingTypes`. The plan's T0.1 acceptance criterion predicts **exactly four** findings; the real run will produce more, and T1.3's exit-0 criterion becomes unreachable.
- **Impact:** two compounding failures — (a) the plan's stated RED baseline is wrong, so "the gate went green" cannot be measured against it; (b) because core ships source, a consumer typechecking our `.ts` files genuinely fails to resolve `hast`/`mdast` — this is E5's defect class inside core itself, currently unrecorded.
- **Suggested fix:** in T0.1's `classify()`, treat `@types/X` in any dependency block as satisfying a **type-only** import of `X`; and in T1.3, move `@types/hast` + `@types/mdast` from `devDependencies` to `dependencies` of `packages/core` (they are required for a consumer to typecheck the shipped source). Update T0.1's acceptance criterion to state the measured baseline count rather than "four".

### EC-3 (auto-absorbed): the pack smoke's MCP tier-1 assertion boots a stdio server and hangs
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1
- **Family:** Resource / Timing
- **Scenario:** `packages/mcp/src/index.ts` is a shebang entrypoint whose top level calls `main()` unconditionally (`:20`, `:46`) — no `import.meta`-vs-`argv` guard. `packages/mcp/package.json` sets both `main` and `bin` to `./dist/index.js`. T3.1's tier-1 scenario is `import '@usetheo/rag-mcp'`, which therefore constructs a `StdioServerTransport` and awaits `server.connect(...)`, holding stdin open. The `node -e` child never exits.
- **Impact:** the secondary gate hangs in CI until the job timeout, and a timeout is not a legible failure — it is indistinguishable from an infrastructure problem, which is precisely the "gate that cannot report honestly" anti-pattern the blueprint's counter-example documents.
- **Suggested fix:** make MCP tier-1 `import '@usetheo/rag-mcp/server'` (the non-booting subpath already declared in the manifest `exports`) and make tier-2 spawn the `bin` with `--transport stdio`, assert the `[theo-rag-mcp] connected over stdio` line appears on **stderr** within a bounded timeout, then kill the child. Add an explicit per-scenario timeout to the runner so no scenario can hang unbounded.

### EC-4 (auto-absorbed): T3.1's core scenarios cannot pass by design — a bare `node -e "import '@usetheo/rag'"` loads a `.ts` file
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1
- **Family:** Format
- **Scenario:** same root cause as EC-1. The plan's core tier-1 (`import '@usetheo/rag'`) and tier-2 (`import '@usetheo/rag/contract/connector'`) scenarios run under plain `node`, which resolves to `./src/index.ts` inside `node_modules` and refuses it.
- **Impact:** the packaging gate is permanently red for one third of its scope, which forces either a bogus allowlist or the deletion of the core scenarios — both of which hollow out the gate.
- **Suggested fix:** for `@usetheo/rag` only, replace the two `node -e` scenarios with a **TypeScript consumer** assertion — a fixture `.ts` file importing both the root and the deep subpath, compiled with `tsc --strict --moduleResolution nodenext` (zero diagnostics) and executed under `tsx`. Record in T3.1's Deep Dives that a source-shipping package's consumer contract is a *typecheck*, not a bare Node import; the SDK and MCP scenarios stay as plain Node because both ship compiled `dist`.

