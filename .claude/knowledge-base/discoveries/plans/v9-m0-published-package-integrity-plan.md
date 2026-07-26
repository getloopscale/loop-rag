# Discovery Plan: Published-package integrity — proving the artifact that leaves the workspace still works

> **Version 1.1** — This discovery investigates how mature TypeScript monorepos guarantee that the tarball they publish to a registry actually installs and imports, and how they express *optional* runtime dependencies and *single-source-of-truth* registries so those contracts cannot silently rot. Reference projects in scope are the eight TS packages cloned under `.claude/knowledge-base/references/` that publish to npm (`openai-node`, `anthropic-sdk`, `stripe-node`, `mcp-typescript-sdk`, `bullmq`, `inngest-js`, `nango`, `pg-boss`). The expected output is a blueprint that lets `/to-plan` choose, with peer evidence, (a) the CI gate that would have caught BND-1, (b) the optional-dependency expression that makes SIS-3 impossible, and (c) the drift-proof registry shape that closes DEL-17.

**Slug:** `v9-m0-published-package-integrity`
**Owner:** cycle-auto-plan (Phase D of `/auto-plan M0 --roadmap ROADMAP-v9.md`)
**Created:** 2026-07-25
**Time budget:** 9h (per-project breakdown in ADR D1)
**Revision:** v1.1 absorbs the 4 MUST-FIX items from `.claude/knowledge-base/reviews/v9-m0-published-package-integrity-edge-cases-2026-07-25.md` (EC-1 Q5 bullmq hotspot, EC-2 Q7 file-suffix filter, EC-3 composio scope, EC-4 inngest-js scope) plus the 3 SHOULD-TEST checkpoints (EC-5, EC-6, EC-7).

## Context

The Staff-level system-design audit of 2026-07-25 (`system-design-output/final_report.md`) recorded 106 findings with `file:line` evidence. Four of them share one root cause — *the repo has no mechanism that observes the artifact it publishes* — and `ROADMAP-v9.md § M0` groups them into a single milestone. All four were re-verified first-hand before this plan was written:

- **BND-1 (high).** `packages/mcp/src/tools.ts:3` value-imports `CONNECTOR_PROVIDERS` from `@usetheo/rag/contract/connector` and consumes it at `tools.ts:198` as `z.enum(CONNECTOR_PROVIDERS)`. `packages/mcp/package.json` lists `@usetheo/rag` under `devDependencies`, while `dependencies` carries only `@modelcontextprotocol/sdk`, `@usetheo/rag-sdk` and `zod`. The unresolvable bare specifier is already emitted into the build output — `packages/mcp/dist/tools.js:1` reads `import { CONNECTOR_PROVIDERS } from '@usetheo/rag/contract/connector';`. pnpm's workspace linking resolves the devDependency in-repo, so `pnpm -r typecheck`, `pnpm -r test` and `pnpm -r build` (the three steps of `.github/workflows/ci.yml`) all pass.
- **BND-10 (low, root cause).** `packages/core/src/contract/index.ts` re-exports eight slices (`_shared`, `answer`, `chunk`, `collection`, `document`, `element`, `retrieval`, `webhook`) and omits `connector`. The omission is why `packages/mcp` reached for the deep subpath in the first place.
- **SIS-3 (medium).** `openai` sits in `optionalDependencies` of `packages/core/package.json`, yet `packages/core/src/domain/embedders/openai-embedder.ts:29` does a static `import OpenAI from 'openai'`, and that module is re-exported from the public barrel at `packages/core/src/domain/embedders/index.ts:25`. Six sibling providers use `await import` instead. An install that skips optional deps therefore breaks at barrel-import time.
- **DEL-17 (medium).** `CONNECTOR_PROVIDERS` at `packages/core/src/contract/connector/connect-params.ts:4` lists twelve providers and does **not** include `confluence` or `jira`, while `packages/api/src/server/handlers/connectors.ts:571` iterates `['confluence', 'jira']` and `packages/api/src/worker.ts:1089-1090` builds both. The registry is duplicated across three surfaces and has already drifted.

Two structural facts about this repo shape the investigation and are not present in the audit:

1. **`.github/workflows/publish.yml` publishes a Docker image, not npm packages.** There is no npm-publish job in the repo. The BND-1 defect is therefore *latent at publish time* rather than provably live on a public registry — an honesty caveat this discovery must carry forward rather than inherit the roadmap's stronger phrasing uncritically.
2. **`@usetheo/rag` ships TypeScript source, not JavaScript.** `packages/core/package.json` sets `files: ["src/**/*.ts", ...]` and every `exports` entry points at `./src/...ts`. Peer SDKs ship compiled `dist/`. Any borrowed gate must be evaluated against *this* packaging shape, not assumed to transfer.

Project rules that constrain what may be borrowed: `.claude/rules/architecture.md § 2` (the composition root wires concretes; the domain must not import a concrete SDK directly) governs the SIS-3 remedy; `.claude/rules/testing.md § 4.1` (edge vs negative cases) governs what the DEL-17 contract test must assert; `.claude/rules/parsimony-ladder.md § Never on the chopping block` forbids resolving any of this by deleting validation or tests.

## Objective

Produce a blueprint that lets `/to-plan` decide, with peer evidence rather than preference, **which packaging gate, which optional-dependency expression, and which registry shape M0 should adopt** — and which candidate techniques to reject as inapplicable to a source-shipping package.

- [ ] All research questions in this plan answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] Every recommendation states explicitly whether it would have caught BND-1, and if not, why it is still worth adopting
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/nango/` | `.github/workflows/`, `scripts/`, `packages/types/` | Only reference that publishes to a real registry and then **installs and exercises** the result in a separate job — the closest analog to the gate M0 needs |
| `.claude/knowledge-base/references/anthropic-sdk/` | `scripts/`, `package.json`, `.github/workflows/` | Only reference wiring `npm pack` + `@arethetypeswrong/core` into its lint path |
| `.claude/knowledge-base/references/openai-node/` | `scripts/`, `package.json`, `.github/workflows/` | Sibling generator-produced SDK; second, independent source for the pack/attw pattern |
| `.claude/knowledge-base/references/mcp-typescript-sdk/` | `.github/workflows/publish.yml`, `package.json` | Publishes an installable preview per commit (`pkg-pr-new`); also the closest peer to `packages/mcp` by domain |
| `.claude/knowledge-base/references/stripe-node/` | `package.json` | Long-lived, conservative optional-peer declaration |
| `.claude/knowledge-base/references/bullmq/` | `package.json`, `src/` | Optional runtime backend (`redis`) declared as optional peer — the exact SIS-3 shape |
| `.claude/knowledge-base/references/inngest-js/` | `packages/inngest/package.json`, `packages/inngest/src/`, `.github/workflows/pr.yml` | 11 optional peers in one package — the highest-cardinality optional-provider surface available, matching core's 7 providers. Workflow added in v1.1 (EC-4): `pr.yml` is the only CI-native instance of the pack+publint+attw gate |
| `.claude/knowledge-base/references/composio/` | `ts/packages/`, `.github/workflows/cli*.yml`, `package.json` | pnpm workspace publishing multiple interdependent packages — the workspace-sibling question. Workflows added in v1.1 (EC-3): `cli.install-health-check.yml` is the second independent instance of install-the-published-artifact-and-run-it |
| `.claude/knowledge-base/references/pg-boss/` | `package.json`, `packages/` | Already a locked dependency of this repo; publishes a root package plus workspace children |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/graphrag/`, `.../lightrag/`, `.../hipporag/`, `.../r2r/`, `.../cocoindex/`, `.../langgraph/`, `.../llama-index/` | Python/mixed-language packaging (PyPI wheels). The defect class is npm/pnpm-specific; PyPI has no hoisting analog |
| `.claude/knowledge-base/references/anythingllm/`, `.../superglue/` | Applications, not published libraries — they have no npm tarball contract to protect |
| `.claude/knowledge-base/references/*/node_modules/`, `*/dist/`, `*/build/` | Build artifacts and installed trees |
| `.claude/knowledge-base/references/nango/packages/webapp/`, `.../connect-ui/`, `.../design-system/` | Front-end apps inside the nango workspace; not published libraries |
| Runtime/CDN behaviour of any registry (npm, JSR, GitHub Packages) | Not observable from a cloned repo; would require live network calls outside the allowlist |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** nango 2h; anthropic-sdk 1.5h; openai-node 1h; mcp-typescript-sdk 1h; inngest-js 1.5h; bullmq 0.5h; stripe-node 0.5h; composio 0.5h; pg-boss 0.5h. Total 9h.

**Rationale:** budget follows evidence density measured during plan preparation, not project fame. A pre-flight sweep (`grep -rl "peerDependenciesMeta" --include=package.json`) found the optional-peer pattern in seven references, so per-project cost there is low — the answer is one `package.json` block each. By contrast only **one** reference (nango) was found to publish-then-verify, so it carries the largest budget: it is the single source for the technique that most directly addresses BND-1, and a single source is exactly what `cycle-discover § Anti-patterns` warns against, so the extra time buys corroboration attempts across anthropic-sdk and mcp-typescript-sdk.

**Alternatives considered:** (a) equal 1h split across all nine — rejected, it starves the one high-value source and over-spends on `package.json` one-liners; (b) single deep dive on nango only — rejected, it would leave every claim single-sourced; (c) no budget — rejected, the halt-loop needs a stop condition.

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next. Do NOT pad with unrelated hotspots from a different question's scope.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue with the next project. If every remaining project is in the same state (every question either `done` or honestly `blocked`), emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest blocked-questions report. Never emit `BLUEPRINT_COMPLETE` from a state with blocked questions.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Unbreakable Rule 3).

**Consequences:** the blueprint will be deepest on the packaging-gate corner and deliberately shallow-but-broad on the optional-peer corner, where breadth (how many independent peers agree) is worth more than depth.

### D2 — Investigation depth: read manifests and CI whole, grep source

**Decision:** `package.json` files and `.github/workflows/*.yml` in scope are read end-to-end. Source trees are grepped for specific symbols (`await import(`, `peerDependenciesMeta`, `satisfies`, `never`) and only matching hotspots are read.

**Rationale:** the contract this discovery is about lives in manifests and CI configuration, which are small and where a single omitted key *is* the defect — partial reading would reproduce exactly the failure mode under investigation. Source trees are large (inngest-js alone exceeds the whole budget if read fully) and the questions about them are shape questions answerable from hotspots.

**Alternatives considered:** (a) read everything — exceeds budget by an order of magnitude; (b) grep everything including manifests — rejected, because the BND-1 class of defect is an *absence*, and grep cannot see an absence; only reading the whole manifest reveals which key is missing.

**Consequences:** claims about manifests will be exhaustive and quotable; claims about runtime code will be hotspot-based and must be labelled as such in the blueprint.

### D3 — Local references are primary; WebFetch is corroboration only

**Decision:** Every claim must be grounded in a cloned reference under `.claude/knowledge-base/references/`. `.claude/rules/discover-web-allowlist.txt` permits `github.com` and `raw.githubusercontent.com`, which may be used to fetch the README or documentation of a *tool* named by a reference (e.g. the `publint` or `arethetypeswrong` repo) in order to state what the tool checks. `publint.dev`, `pnpm.io`, `npmjs.com` and `nodejs.org` are **not** allowlisted; claims that would need them must be marked as unverified rather than asserted.

**Rationale:** the allowlist is the project's stated constraint (`.claude/rules/cycle-discover.md § Cross-references`) and widening it is a rules change, which is out of scope for a discovery phase. Grounding in clones also satisfies the ≥2-independent-sources rule with material that cannot 404 later.

**Alternatives considered:** (a) amend the allowlist to add `pnpm.io` and `publint.dev` — deferred: it is a rules edit that belongs in an ADR of its own, and the local clones already carry enough evidence for every question; (b) assert tool behaviour from memory — rejected outright (Unbreakable Rule 3); memory-sourced claims about tool semantics are exactly the post-rationalised citations `plan-confidence-golden-rule.md § Why this rule exists` documents.

**Consequences:** the blueprint will be able to state *what peers do* with high confidence and *what a tool guarantees* with lower confidence, and must visibly distinguish the two. Any pnpm-specific setting recommendation will carry a "verify against pnpm docs before implementing" caveat.

### D4 — Evaluate every candidate gate against this repo's source-shipping shape

**Decision:** every technique found is scored on whether it works for a package whose `exports` point at `.ts` files (`packages/core/package.json`), not only for the compiled-`dist` shape all reference SDKs use.

**Rationale:** `@usetheo/rag` publishes `src/**/*.ts`. `@arethetypeswrong/core` reasons about types-vs-runtime resolution of a *built* package; a source-shipping package may produce findings that are noise, or may be unanalysable. Recommending a gate without testing this assumption would repeat the audit's own lesson that a green tool run is not evidence.

**Alternatives considered:** ignore the difference and recommend the peer pattern as-is — rejected; it is the single most likely way this discovery produces an unimplementable recommendation.

**Consequences:** at least one otherwise-attractive peer technique is expected to be recommended with a scope restriction (e.g. "apply to `mcp`/`sdk`, not to `core`"), and the blueprint must say so rather than presenting a uniform answer.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | Which reference projects run a CI job that installs the *published* artifact from a registry and then executes it, and what exactly does that job assert? | tools | `.claude/knowledge-base/references/nango/.github/workflows/`, `.claude/knowledge-base/references/mcp-typescript-sdk/.github/workflows/publish.yml`, `.claude/knowledge-base/references/composio/.github/workflows/cli.install-health-check.yml` | SKIP Fase A — YAML/text shape. `grep -rn "npm install -g\|npm i -\|pkg-pr-new\|npm publish" .claude/knowledge-base/references/*/.github/workflows/` to list candidate jobs (v1.1/EC-3: composio's health-check is a confirmed second source) | Read each candidate workflow end-to-end (per D2); capture job graph, what is installed, from which registry, and the assertion that fails the build | Table: project → workflow path:line → what is installed → what is asserted → would it have caught BND-1 (yes/no + why) |
| Q2 | How do peers wire `npm pack` + a tarball analyser (`@arethetypeswrong/core`, `publint`) into their build/lint path, and which failure classes does that analyser actually report? | tools | `.claude/knowledge-base/references/anthropic-sdk/scripts/`, `.claude/knowledge-base/references/openai-node/scripts/`, `.claude/knowledge-base/references/anthropic-sdk/package.json`, `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml`, `.claude/knowledge-base/references/composio/package.json` | `grep -rln "publint\|attw\|arethetypeswrong\|npm pack" .claude/knowledge-base/references/ --include="*.json" --include="*.yml" --include="*.mjs" --include="*.cjs" --include="*.sh"` plus the extensionless `scripts/lint` and `scripts/build` files (v1.1/EC-4: 5 instances across 4 projects confirmed) | Read `.claude/knowledge-base/references/anthropic-sdk/scripts/utils/attw.mjs` and `.claude/knowledge-base/references/anthropic-sdk/scripts/lint` fully; read the openai-node counterpart and `.claude/knowledge-base/references/inngest-js/.github/workflows/pr.yml`; per D3, corroborate the analyser's checked-problem list from its own repo README via allowlisted `github.com` | Invocation snippet per project + the list of problem kinds reported + explicit verdict on whether an unresolvable *runtime* specifier is among them |
| Q3 | Across every TS reference that publishes to npm, how is an optional runtime dependency declared — `optionalDependencies`, `peerDependencies` + `peerDependenciesMeta.optional`, or neither? | deps | `.claude/knowledge-base/references/openai-node/package.json`, `.claude/knowledge-base/references/anthropic-sdk/package.json`, `.claude/knowledge-base/references/stripe-node/package.json`, `.claude/knowledge-base/references/bullmq/package.json`, `.claude/knowledge-base/references/mcp-typescript-sdk/package.json`, `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json`, `.claude/knowledge-base/references/composio/ts/packages/cli-keyring/package.json` | `grep -rln "optionalDependencies\|peerDependenciesMeta" --include=package.json .claude/knowledge-base/references/` to enumerate every manifest in either camp | Read each matched manifest's dependency blocks end-to-end (per D2 — an absent key is the signal); record which mechanism, how many entries, and whether the same package also appears in `dependencies` | Census table: project → mechanism → entries → count of `optionalDependencies` users vs `peerDependenciesMeta` users, with `path:line` per row |
| Q4 | When a published package value-imports a workspace sibling, how does the manifest express that edge so the tarball resolves outside the workspace? | deps | `.claude/knowledge-base/references/nango/packages/types/package.json`, `.claude/knowledge-base/references/nango/scripts/publish.mjs`, `.claude/knowledge-base/references/composio/ts/packages/`, `.claude/knowledge-base/references/pg-boss/packages/` | `grep -rn "workspace:\*\|workspace:\^\|\"file:" --include=package.json .claude/knowledge-base/references/nango/packages/ .claude/knowledge-base/references/composio/ts/packages/ .claude/knowledge-base/references/pg-boss/packages/` | Read `.claude/knowledge-base/references/nango/scripts/publish.mjs` fully to see how versions are rewritten at publish; read two sibling manifests that depend on each other | Description of the workspace-protocol → concrete-semver rewrite step, who performs it, and what happens if the dependency is in the wrong block |
| Q5 | How do peers gate an optional provider at runtime so a static import can never violate the optional contract? | techniques | `.claude/knowledge-base/references/inngest-js/packages/inngest/src/`, `.claude/knowledge-base/references/bullmq/src/classes/redis-connection.ts` | `ast-grep run --pattern 'await import($$$)' --lang typescript .claude/knowledge-base/references/inngest-js/packages/inngest/src/` (confirmed 65 hits); fall back to `grep -rn "await import(" --include="*.ts"` with the pattern QUOTED (EC-5). For bullmq, v1.1/EC-1 replaces the whole-`src/` sweep — the optional-`redis` gating is concentrated in `.claude/knowledge-base/references/bullmq/src/classes/redis-connection.ts`; grep `"redis"` there directly | Read each hotspot with its surrounding function; capture how the missing-module error is detected and what error is raised to the caller | Pattern description + error-handling shape + citations, plus a judgement on whether it satisfies `.claude/rules/error-handling.md § 2` (typed error, not a bare throw) |
| Q6 | How is a provider/kind registry kept as one source of truth across a contract package, an HTTP surface and an SDK, such that adding a member without wiring it is a compile error? | techniques | `.claude/knowledge-base/references/nango/packages/types/`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/`, `.claude/knowledge-base/references/mcp-typescript-sdk/` | `ast-grep run --pattern 'const $NAME = [$$$] as const' --lang typescript` over the three trees; plus `grep -rn "satisfies Record<\|: never\|Record<$" --include=*.ts` to find exhaustiveness enforcement | Read each registry declaration and its consumers; determine whether the mapping is `Record<Enum, T>` (compile-error on omission) or a `switch`/lookup (silent gap) | Pattern per project + the exact TS construct that turns an omission into a compile error + citations |
| Q7 | What does a peer's *contract test* assert to prove two surfaces cannot diverge, as opposed to merely testing each surface separately? | tests | `.claude/knowledge-base/references/nango/packages/`, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/`, `.claude/knowledge-base/references/mcp-typescript-sdk/src/` | `grep -rln "expectTypeOf\|assertType\|Equal<\|toEqual(Object.keys" --include="*.test.ts" --include="*.spec.ts"` over the three trees. v1.1/EC-2: the `*.test-d.ts` filter is REMOVED — zero such files exist in scope; the type-level assertions live inline in `.test.ts` (confirmed in `.claude/knowledge-base/references/inngest-js/packages/inngest/src/react.test.ts` and 5 siblings) | Read each candidate test; classify as type-level (`expectTypeOf`) vs runtime-parity (`Object.keys(A)` compared to `Object.keys(B)`) | Table: test path:line → mechanism → what drift it would catch → whether it needs both surfaces importable in one process |
| Q8 | Do any peers run an integration/smoke test against the *installed* package rather than the source tree, and how is that test isolated from the workspace? | tests | `.claude/knowledge-base/references/nango/.github/workflows/cli-verification.yaml`, `.claude/knowledge-base/references/anthropic-sdk/scripts/`, `.claude/knowledge-base/references/openai-node/scripts/` | `grep -rn "mktemp\|--prefix\|cd \$(mktemp\|--pack-destination\|npx nango\|working-directory" .claude/knowledge-base/references/nango/.github/workflows/ .claude/knowledge-base/references/anthropic-sdk/scripts/ .claude/knowledge-base/references/openai-node/scripts/` | Read each hotspot in full context; capture the isolation mechanism (fresh directory, global install, separate registry) and the smoke assertion executed | Isolation recipe per project + the minimal assertion that proves import-time health + citations |

## Coverage Matrix

| Corner | Questions mapped | Method declared | Status |
|---|---|---|---|
| Integration tests | Q7, Q8 | Q7 → grep contract/type tests then read; Q8 → grep isolation markers in CI/scripts then read | Covered |
| Dependencies | Q3, Q4 | Q3 → grep manifests then read dependency blocks whole; Q4 → grep workspace protocol then read publish script | Covered |
| Tools | Q1, Q2 | Q1 → grep workflow install/publish steps then read workflows whole; Q2 → grep analyser wiring then read scripts whole | Covered |
| Techniques | Q5, Q6 | Q5 → ast-grep `await import` then read hotspots; Q6 → ast-grep `as const` registries + grep exhaustiveness then read | Covered |

**Coverage: 4/4 corners covered (100%)**

Question count: 8 (within the 5–10 budget). Per-corner count: 2/2/2/2 (within the max-3 cap, above the min-1 floor).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `.claude/knowledge-base/references/{project}/{path}` declared in that question's Fase A column exists on disk | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries were attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | The blueprint section for Qx carries at least one `path:line` citation that resolves | Re-iterate Qx (1 retry max), then BLOCKED |
| Two-source rule (per D1 rationale) | Every recommendation-bearing claim cites ≥ 2 independent reference projects, OR is explicitly labelled `single-source` in the blueprint | Label the claim `single-source` and downgrade it from recommendation to observation |
| Source-shipping applicability (per D4) | Each candidate gate is annotated with whether it applies to a package whose `exports` point at `.ts` | Add the annotation before the question may be marked done |
| Allowlist discipline (per D3) | Every external URL fetched is under a domain listed in `.claude/rules/discover-web-allowlist.txt` | Do not fetch; mark the sub-claim `unverified — domain not allowlisted` |
| Glob quoting before BLOCKED (v1.1 / EC-5) | A question may only be marked BLOCKED for "Fase A exhausted" after the query was re-run with the `--include` pattern QUOTED (`--include="*.ts"`) | An unquoted retry does not count as a retry — re-run quoted before consuming a retry budget |
| No history-based methods (v1.1 / EC-6) | No method invokes `git log`/`git blame` over `.claude/knowledge-base/references/` — the clones are shallow (`rev-parse --is-shallow-repository` = `true`) | Mark the sub-question BLOCKED with reason "shallow clone — history unavailable"; never report truncated history as fact |
| Census denominator (v1.1 / EC-7) | Any absence claim (e.g. "no peer uses `optionalDependencies`") records how many manifests were scanned, not only how many matched | Re-run the census over every `package.json` excluding `node_modules/` and record the denominator before the claim may be stated |
| Mid-loop sanity | Total citations to `.claude/knowledge-base/references/` ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project time budget from D1 not exhausted | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance to next project |
| Before promising complete | All 4 coverage corners have populated sections AND ≥ 1 ADR section exists in the blueprint | Refuse the promise; continue iterating |

## Acceptance Criteria

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with a reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path (verified via `Path.exists()`)
- [ ] Every recommendation cites ≥ 2 independent reference projects, or is explicitly labelled `single-source`
- [ ] Every candidate gate carries a verdict on whether it would have caught BND-1, and on whether it applies to a source-shipping package (D4)
- [ ] At least one ADR section in the blueprint synthesizes the decisions taken
- [ ] Time budget respected per project (D1)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] The blueprint remains a document — no file under `packages/` is modified by this cycle (`.claude/rules/cycle-discover.md § Anti-patterns`)
- [ ] ADRs reference at least one project rule file: D3 cites `.claude/rules/discover-web-allowlist.txt` and `.claude/rules/cycle-discover.md`; D4 and Q5 cite `.claude/rules/architecture.md` and `.claude/rules/error-handling.md`; Q7 cites `.claude/rules/testing.md`
