---
slug: issue-128-js-yaml-safe-schema
created_at: 2026-07-25
issue: 128
goal: Make the js-yaml safe-schema invariant in @usetheo/rag mechanically unbreakable.
---

# Plan: Make the js-yaml safe-schema invariant unbreakable (issue #128)

> **Version 1.0** — `@usetheo/rag` is the only project in an 18-peer corpus that restricts the YAML parse schema, and that lead is undefended: the safety of tenant-document frontmatter parsing rests on one `{ schema: JSON_SCHEMA }` argument at one call site, guarded by a test measured to be vacuous. This plan bumps `js-yaml` off the GHSA-52cp-r559-cp3m range **verified against a pre-bump behavioral oracle rather than assumed drop-in**, replaces the vacuous guard with two behavioral assertions through the public API, routes the single call site through a facade that does not expose a `schema` parameter (so the unsafe mode stops being expressible), and closes the boundary with an ESLint import ban in **all three** lint configs plus a contract test that fails if a second importer ever appears. Outcome: a second unsafe call site becomes impossible to add without a red test and a red lint run.

## Goal

> Enable `@usetheo/rag` maintainers to add YAML parsing anywhere in the repo **without** being able to reach an unsafe schema, so that a regression to `DEFAULT_SCHEMA` or a bare `load()` fails mechanically, measured by `pnpm --filter @usetheo/rag test` failing on `yaml-import-boundary.contract.test.ts` and on the two `parseOkfFrontmatter` regression assertions when the invariant is broken.

## Context

GitHub issue #128 reports `js-yaml@4.2.0` inside the vulnerable range of **GHSA-52cp-r559-cp3m** (HIGH — YAML merge-key chains force quadratic CPU consumption; `>=4.0.0 <4.3.0`, patched in 4.3.0). The advisory is **not exploitable in theo-rag today**: the single production call site passes `{ schema: JSON_SCHEMA }`, under which `tag:yaml.org,2002:merge` is not implemented and `<<` stays a literal key (`packages/core/src/domain/wiki/okf-frontmatter.ts:59`).

The vulnerability is therefore not the point. The point is the structural defect it exposed: **the safety rests on one argument at one call site, and nothing mechanically prevents it from regressing.** `fmText` is OKF page frontmatter arriving through tenant document ingest — attacker-influenceable input reached from three API handler call sites.

The `/discover` cycle (blueprint `.claude/knowledge-base/discoveries/blueprints/issue-128-js-yaml-safe-schema-blueprint.md`, `/discover-confidence` **SHIPPABLE 95.3**, 39/39 citations verified) produced two measured findings that change the fix the issue originally proposed:

1. **The existing safety test is vacuous.** `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36` asserts on a `!!js/function` payload. Measured against the installed 4.2.0, that payload throws `YAMLException: unknown tag` under **all four** js-yaml v4 schemas, because v4 moved the JS types out to the separate `js-yaml-js-types` package. **The test passes unchanged if someone deletes the `schema:` argument.** It supplies false assurance — the exact defect shape `.claude/rules/testing.md § 6` names.
2. **`DEFAULT_SCHEMA` causes silent data loss, not just CVE exposure.** `timestamp: 2024-01-01` parses to a `Date` under `DEFAULT_SCHEMA`; `typeof` is `'object'`; the parser's `if (typeof m['timestamp'] === 'string')` guard at `okf-frontmatter.ts:74` then **drops the field silently**. A schema regression is a product bug on a real OKF field independent of the advisory — and it is assertable through the public API, satisfying `.claude/rules/testing.md § 6` rather than fighting it.

This is ad-hoc work driven by an issue, not a `ROADMAP.md` milestone. The plan carries **no `milestone_id`**; `cycle-release` will skip the checkbox flip with a WARN, which is the documented escape hatch in `.claude/rules/cycle-release.md § Post-merge ROADMAP.md checkbox flip`.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/wiki/okf-frontmatter.ts` | 92 | `5a78d3c4` (2026-07-17) | Parses OKF v0.1 frontmatter out of a wiki page; fail-closed to `{ type: 'concept' }` | `parseOkfFrontmatter(body): ParsedOkf` signature unchanged (3 production callers + a public barrel re-export); NEVER throws; `MAX_FRONTMATTER_BYTES` guard retained |
| `packages/core/src/domain/wiki/okf-frontmatter.test.ts` | 55 | `b9b192d5` (2026-07-17) | Unit suite for the parser; contains the vacuous `!!js/function` guard at `:36` | All 7 existing behaviors keep passing; the `!!js/function` case is relabelled, never deleted |
| `packages/core/package.json` | 219 | `647afc9f` (2026-07-25) | `@usetheo/rag` manifest; `dependencies["js-yaml"] = "4.2.0"` at `:168`, `devDependencies["@types/js-yaml"] = "^4.0.9"` at `:181` | Exact pin (no caret) retained; `@types/js-yaml` caret range untouched |
| `eslint.config.ts` | 50 | `88a36502` (2026-07-25) | Root lint config; main rules block globs `packages/*/src/**/*.ts` (`:15`) — covers co-located `*.test.ts` under `src/` | The `*.test*.ts` relax block at `:40` must NOT gain a `no-restricted-imports: off` entry (ADR D4) |
| `eslint.tests.config.ts` | 36 | `43dc6f42` (2026-06-20) | **Separate** config applied to `tests/**` by each package's lint script; the main config does not reach `tests/` in this monorepo layout | Stays non-type-checked; the ban must be added here too or `tests/**` is a hole |
| `packages/api/eslint.config.ts` | — | (unchanged by this plan's history) | API-package lint config; globs `src/**/*.ts` (`:21`) | Ban added; the `src/**/*.test.ts` relax block at `:49` must not exempt it |
| `packages/core/vitest.contract.config.ts` | — | (unchanged) | Vitest include list for the `test` script: `src/**/*.test.ts`, `scripts/**/*.test.ts`, `tests/unit/**/*.test.ts`, three eval globs | **Does NOT include `tests/contract/**`** — the new contract test is undiscoverable until this include is extended |
| `packages/core/src/domain/yaml/safe-yaml.ts` (NEW) | 0 | — | (file to be created — the facade) | — |
| `packages/core/src/domain/yaml/safe-yaml.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/core/src/domain/wiki/okf-parse-oracle.test.ts` (NEW) | 0 | — | (file to be created — pre-bump behavioral oracle) | — |
| `packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` (NEW) | 0 | — | (file to be created — committed oracle snapshot) | — |
| `packages/core/tests/contract/yaml-import-boundary.contract.test.ts` (NEW) | 0 | — | (file to be created — sole-importer topology assertion) | — |
| `CHANGELOG.md` | 900 | `647afc9f` (2026-07-25) | Public contract (Unbreakable Rule 6); `[Unreleased]` head at `:8` | Existing `[Unreleased]` entries not disturbed; append only |

Every file listed in any `#### Files to edit` block below appears in this table.

### Current callers / dependents

- **Symbol:** `parseOkfFrontmatter(body: string): ParsedOkf` in `packages/core/src/domain/wiki/okf-frontmatter.ts:38`
  - **Callers (production):** `packages/api/src/server/handlers/documents.ts:144`, `packages/api/src/server/handlers/documents.ts:244`, `packages/api/src/server/handlers/documents-write.ts:352`
  - **Re-export (public barrel):** `packages/core/src/domain/pipeline/index.ts:90` — `export { parseOkfFrontmatter } from '../wiki/okf-frontmatter.js';`, consumed as `@usetheo/rag/pipeline` (`documents-write.ts:19`, `documents.ts:28`)
  - **Callers (tests):** `packages/core/src/domain/wiki/okf-frontmatter.test.ts:3`
  - **External (public API consumed by other repos):** **yes** — re-exported through the published `@usetheo/rag/pipeline` entrypoint. The signature is therefore frozen by this plan; only the *internals* of the function change.
- **Symbol:** `load` / `JSON_SCHEMA` from `js-yaml`
  - **Sole production import:** `packages/core/src/domain/wiki/okf-frontmatter.ts:12`
  - **Sole call:** `packages/core/src/domain/wiki/okf-frontmatter.ts:59` — `load(fmText, { schema: JSON_SCHEMA })`
  - **Other in-repo mentions (prose only, not imports):** `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:10` (a docstring explaining why `packages/mcp` deliberately has no YAML parser), `packages/core/dist/**` (build output, gitignored from source review)
  - **External:** no

### Domain glossary

- **OKF** — Open Knowledge Format v0.1; the `---`-fenced YAML frontmatter convention theo-rag ingests on wiki pages (`type`, `title`, `description`, `tags`, `timestamp`, `path`, `categories`).
- **Frontmatter** — the YAML block that occupies the first non-whitespace bytes of a document, terminated by a line that is exactly `---`.
- **Fail-closed** — this parser's error posture: any malformed/oversized/unsafe frontmatter degrades to `{ type: 'concept' }` with the ORIGINAL body preserved, and never throws (`okf-frontmatter.ts:39`, `:60-62`).
- **Facade (here)** — a module that wraps `js-yaml` and exposes only `(text: string) => unknown`, so no caller can express a schema choice at all. Distinct from a "wrapper", which merely *defaults* a safe schema while leaving the unsafe form reachable.
- **Baseline oracle** — a committed snapshot of the parser's output over a fixed construct corpus, captured under `js-yaml@4.2.0`, used to *measure* whether 4.3.0 is drop-in instead of assuming it.
- **Vacuous guard** — a test that passes both when the invariant holds and when it is broken; it therefore proves nothing (`.claude/rules/testing.md § 6`).

### Architecture boundaries affected

Per `.claude/rules/architecture.md`:

- **§ 1 — Layered boundaries.** The facade is introduced at `packages/core/src/domain/yaml/`, i.e. **inside** the domain layer, not in `packages/core/src/infrastructure/` (which today holds only `db`). YAML text→object parsing is a pure in-process transformation with no I/O; placing it in `infrastructure/` would create a `domain → infrastructure` import, which § 1 forbids ("Inner layers MUST NOT import outer layers"). See ADR D3.
- **§ 2 — DIP.** No interface is introduced. § 2 scopes DIP to *external capabilities* (persistence, messaging, file I/O, time, randomness). A pure parse is none of those, and an interface with a single implementer is the premature abstraction § 6 names. See ADR D3.
- **§ 3 — Module cohesion.** `domain/yaml/` is a new single-responsibility module ("how this repo is allowed to parse YAML"), deliberately not folded into `domain/wiki/` — the boundary must be reachable from any future domain module, not only from OKF.
- **§ 4 — Boundary enforcement.** This plan *adds* a mechanical enforcement point where § 4 currently says none is shipped: `no-restricted-imports` across all three ESLint configs plus a repository-shape contract test.
- **Public API surface is NOT extended.** The facade is internal; it is not re-exported from `packages/core/src/index.ts` nor from any `domain/*/index.ts` barrel. This keeps `/code-quality` D3 (orphan export) quiet and avoids freezing a new public contract.

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/issue-128-js-yaml-safe-schema-blueprint.md` (`/discover-confidence` SHIPPABLE 95.3). Consumed sections: `Blueprint §"Coverage Corner 2 — Dependencies"` (the measured schema-diff table and the exact-pin base rate), `Blueprint §"Coverage Corner 3 — Tools"` (the ban mechanisms and the test-exemption hole), `Blueprint §"Coverage Corner 4 — Techniques"` (the three peer wrappers and why none holds), `Blueprint §"ADRs"` D1-D6, and `Blueprint §"Recommendations"` R1-R5. This plan **implements** those recommendations; it does not re-derive them.
- **Internal discovery plan** — `.claude/knowledge-base/discoveries/plans/issue-128-js-yaml-safe-schema-plan.md` (v1.1) and its edge-case review `.claude/knowledge-base/reviews/issue-128-js-yaml-safe-schema-edge-cases-2026-07-25.md` (the DISCOVER-phase review; distinct from the `/edge-case-plan` review of *this* implementation plan).
- **Patterns skills** — none exist in `.claude/skills/` (a glob for `*-patterns/` returns empty). No pattern is overridden.
- **Reference projects** (`.claude/knowledge-base/references/`, cited with `file:line` per the blueprint's verification):
  - `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` and `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36` — the scoped `files:` override that exempts exactly one path set from `no-restricted-imports`. This is the exemption mechanism T4.1 copies.
  - `.claude/knowledge-base/references/composio/eslint.config.mjs:25-42` — `no-restricted-imports` with named `paths` plus a human-readable `message`. This is the rule *shape* T4.1 copies.
  - `.claude/knowledge-base/references/graphrag/pyproject.toml:227` (`"tests/*" = ["S", …]`) together with `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:13` (`yaml.load(..., Loader=yaml.FullLoader)`) — the corpus's only surviving unsafe YAML call, living exactly inside the corpus's only mechanical ban's test exemption. This pair is the evidence for ADR D4.
  - `.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:63-65` — `_parse_yaml` returning `yaml.safe_load`, the corpus's strongest wrapper (1 raw importer → 7 wrapper importers). Shape source for the facade in T3.1; its residual hole is why T4.1/T4.2 exist.
  - `.claude/knowledge-base/references/bullmq/renovate.json` — pairs `"rangeStrategy": "pin"` with `:enableVulnerabilityAlerts`; the evidence that "pin exactly, then move deliberately" is the coherent posture (ADR D1).
  - `.claude/knowledge-base/references/nango/packages/nango-yaml/package.json:16` (`"js-yaml": "4.1.1"`) and `.claude/knowledge-base/references/superglue/packages/core/package.json:70` (`"js-yaml": "4.2.0"`) — 2/2 of the JS peers that take a YAML runtime dependency pin exactly. Exact pinning is idiomatic, not an oversight.
- **In-repo template** — `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` (308 LoC). The house contract-test pattern T4.2 copies, including its explicit anti-vacuity discipline (`expect(block).not.toBeNull(); // an absent job must never satisfy this guard vacuously`).
- **External literature** — GHSA-52cp-r559-cp3m (`https://github.com/advisories/GHSA-52cp-r559-cp3m`): the advisory that scopes the bump target to 4.3.0. Per ADR D6 no behavioral claim about 4.3.0 is inherited from it.

## Objective

- [ ] A committed behavioral oracle captures `parseOkfFrontmatter` output over the 12-construct corpus under the **current** `js-yaml@4.2.0`, before any dependency change.
- [ ] `js-yaml` moves `4.2.0 → 4.3.0` with the exact pin retained, and the oracle is re-run to **measure** drop-in compatibility rather than assume it.
- [ ] Two behavioral regression assertions (merge-key literal, `timestamp` stays a string) pin the schema invariant through the public `parseOkfFrontmatter` API; the vacuous `!!js/function` test is relabelled to what it actually measures.
- [ ] A `safe-yaml` facade in `packages/core/src/domain/yaml/` exposes no `schema` parameter, and `okf-frontmatter.ts` is its only caller.
- [ ] `no-restricted-imports` bans `js-yaml` in **all three** ESLint configs, exempting only the facade via a scoped `files:` override, with tests **not** exempted.
- [ ] A contract test asserts the facade is the sole `js-yaml` importer in the repository and fails on any second importer.

## ADRs

### D1 — Bump 4.2.0 → 4.3.0 rather than allowlist the advisory

**Decision:** Take the version bump, keeping the exact pin. Do **not** add an entry to `.claude/rules/deps-audit-allowlist.txt`.

**Rationale:** `Blueprint §"Coverage Corner 3 — Tools"` measured 0/18 peers shipping any CVE suppression file (`.nsprc`, `audit-ci.json`, `.snyk`, `.trivyignore` — all absent corpus-wide) against 8 shipping auto-bump policy; `.claude/knowledge-base/references/bullmq/renovate.json` explicitly pairs `"rangeStrategy": "pin"` with `:enableVulnerabilityAlerts`, which is precisely theo-rag's situation (exact pin + open advisory). `.claude/rules/deps-audit-allowlist.txt` states it is for CVEs that cannot be fixed within the iteration; a patch bump inside the same major is fixable by definition.

**Alternatives considered:** (i) allowlist with a sunset date — rejected: it spends a sunset-tracked exemption plus a CHANGELOG entry to avoid a one-token change, strictly more expensive in effort and audit debt. (ii) Loosen the pin to `^4.2.0` so a lockfile refresh eventually carries the fix — rejected: 2/2 of the JS peers that take a YAML runtime dependency pin exactly (`nango` `4.1.1`, `superglue` `4.2.0`), and reproducibility of a published package is worth more than automatic drift. (iii) Do nothing, since `JSON_SCHEMA` already neutralises the merge-key vector — rejected: it leaves an undefended lead, which is the whole subject of issue #128. (iv) Move to `js-yaml@5.x` — **`5.2.2` is the current `latest` dist-tag, measured against the npm registry on 2026-07-26 during `/deps-audit`** (neither the blueprint nor this plan's v1.0 had observed that a 5.x line exists; the advisory's "patched in 4.3.0" wording was the only version signal either document used). Rejected for this slice: the advisory is fully remediated at `4.3.0` (OSV reports zero vulnerabilities for `js-yaml@4.3.0`), whereas a major move would re-open the `JSON_SCHEMA` constant contract that ADR D3's facade is built on — a larger slice than issue #128 scopes. Recorded here so the deferral is a deliberate decision rather than an unnoticed omission; see `.claude/knowledge-base/audits/issue-128-js-yaml-safe-schema-deps-audit-2026-07-26.md`.

**Consequences:** The bump must be *verified* against a baseline oracle rather than assumed safe (D2). `@types/js-yaml` (`^4.0.9`) is a caret range and needs no change.

### D2 — The 4.3.0 upgrade is gated by a pre-bump behavioral oracle, not by the advisory's wording

**Decision:** Capture a committed snapshot of `parseOkfFrontmatter` output over a fixed 12-construct corpus **under the currently installed 4.2.0**, in a commit that precedes the bump. The bump commit re-runs the same oracle; any diff blocks the bump.

**Rationale:** `Blueprint §"ADRs"` D6 refused to claim 4.3.0 is drop-in and stated why: the package ships no `CHANGELOG.md`, 4.3.0 was absent from the pnpm store, and installing it would have collided with a concurrent `/implement` run. Asserting "patch bump, should be fine" from an advisory's version range is exactly the unsourced claim Unbreakable Rule 3 forbids. An oracle turns an assumption into a measurement, and the corpus it covers is not invented — it is the construct table measured in `Blueprint §"Coverage Corner 2 — Dependencies"`.

**Alternatives considered:** (i) Read the upstream changelog after installing and trust it — rejected: a changelog is the author's claim about behavior, not an observation of it, and no `CHANGELOG.md` ships with the package anyway. (ii) Rely on the existing unit suite to catch a regression — rejected: the existing suite exercises 7 behaviors and covers neither of the two constructs measured to differ between schemas; it would go green through a silent `timestamp` drop. (iii) Snapshot the raw `js-yaml` output instead of the parser's — rejected: it asserts library internals rather than this repo's observable behavior, the anti-pattern in `.claude/rules/testing.md § 6`.

**Consequences:** The oracle's RED is artifact-absence (the snapshot file does not exist yet), not behavior-difference — this is a characterization test and the plan says so plainly rather than dressing it as a bug-fix RED. The real regression signal fires at the bump task. The snapshot is committed and becomes a permanent guard for future `js-yaml` moves.

### D3 — The facade lives in the domain layer and is a facade, not a wrapper

**Decision:** Create `packages/core/src/domain/yaml/safe-yaml.ts` exporting a single function whose only parameter is the YAML text. The `schema` parameter is **omitted from the signature entirely**, so the unsafe mode is not expressible by any caller. Do not place it under `packages/core/src/infrastructure/`, and do not introduce an interface.

**Rationale:** `Blueprint §"Coverage Corner 4 — Techniques"` measured three peer wrappers and found none unreachable-by-construction: graphrag's `_parse_yaml` (`.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:63-65`) is the corpus's best and is still bypassed in its own test suite; superglue's `parseYAML` is routed around by five direct importers; nango declares `js-yaml` in six manifests. All three *default* a safe mode while leaving the unsafe one reachable. Omitting the parameter closes that gap by construction. Placement follows `.claude/rules/architecture.md § 1`: a pure text→object transformation has no I/O, so putting it in `infrastructure/` would create the forbidden `domain → infrastructure` edge; `§ 3` then asks for a dedicated cohesive module rather than a helper buried in `domain/wiki/`.

**Alternatives considered:** (i) A wrapper that keeps an optional `schema` parameter defaulting to `JSON_SCHEMA` — rejected on the measured 2-of-3-routed-around evidence: a default is a convention, and conventions are what got bypassed. (ii) A domain interface + infrastructure adapter (full DIP) — rejected: `.claude/rules/architecture.md § 2` scopes DIP to external capabilities, and `§ 6` names a single-implementer interface as premature abstraction; Unbreakable Rule 11 (YAGNI) agrees. (iii) Keep the parse inline in `okf-frontmatter.ts` and rely only on the lint ban — rejected: a ban with no legitimate destination has nowhere to route the one call that must exist.

**Consequences:** Adding a second legitimate YAML consumer means importing the facade, which is free; adding one that needs a *different* schema means editing the facade and its exemption block deliberately, which is the intended friction. The facade is internal — not re-exported from any public barrel — so no new public API contract is frozen.

### D4 — The import ban applies to test files, and to every lint config

**Decision:** Add `no-restricted-imports` on `js-yaml` to `eslint.config.ts`, `eslint.tests.config.ts`, **and** `packages/api/eslint.config.ts`. Exempt only the facade, via a scoped `files:` override. Do **not** add a `tests/**` or `*.test.ts` carve-out. Forbid inline `/* eslint-disable no-restricted-imports */` for this rule.

**Rationale:** This is the corpus's sharpest measured lesson. graphrag is the only peer with a mechanical YAML-safety ban (ruff `select = ["S"]` → S506), and `.claude/knowledge-base/references/graphrag/pyproject.toml:227` exempts `"tests/*"`; the single unsafe YAML call in all 18 repositories then lives exactly there, at `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:13`. `Blueprint §"Coverage Corner 3 — Tools"` found the same test-exclusion hole independently reproduced in `r2r`'s pre-commit greps — two of two hand-rolled bans share it. The three-config requirement is a theo-rag-specific baseline fact, not a blueprint import: `eslint.tests.config.ts:1-12` documents that the main config does **not** reach `tests/` in this monorepo layout, so a ban placed only in `eslint.config.ts` would leave `packages/*/tests/**` unguarded — reproducing graphrag's hole through a different mechanism. The exemption form (scoped `files:` override, not inline comment) follows `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` and `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36`, where the exemption is central, enumerable, and visible in a diff.

**Alternatives considered:** (i) Follow the surrounding house convention and relax the rule for tests, as `eslint.config.ts:40-49` does for other rules — rejected on the measured evidence that this is precisely how the guardrail fails; the divergence is called out here explicitly so a later "consistency tidy-up" does not silently reopen it. (ii) Inline `eslint-disable` on the facade with a justification comment — rejected: nothing enforces the comment, and both in-corpus instances of the inline form carry no justification at all. (iii) Ban only in the root config and accept the `tests/**` gap — rejected: it is the graphrag hole with theo-rag's file names.

**Consequences:** A test that genuinely needs to demonstrate unsafe-schema behavior must route through the facade or take a single, individually-reviewed exemption. The regression assertions in T2.1 need neither — they assert through the public API.

### D5 — The regression oracle is the merge key AND the date coercion, asserted through the public API

**Decision:** Pin the invariant with two behavioral assertions through `parseOkfFrontmatter`: (a) a merge-key chain leaves `<<` as a literal key, (b) `timestamp: 2024-01-01` yields the **string** `"2024-01-01"` on `okf.timestamp`. Retain the existing `!!js/function` test, relabelled as an unknown-tag-rejection test rather than a schema guard.

**Rationale:** The existing test at `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36` was **measured** vacuous — `!!js/function` throws under all four js-yaml v4 schemas, so the test passes unchanged if `schema:` is deleted (`Blueprint §"Context"`). The merge key and the date-like scalar are the only two constructs the blueprint measured to differ between `JSON_SCHEMA` and `DEFAULT_SCHEMA`. The date assertion is the stronger of the two because it fails as a *product* bug a reviewer cares about: under `DEFAULT_SCHEMA` the scalar becomes a `Date`, whose `typeof` is `'object'`, so the guard at `okf-frontmatter.ts:74` silently drops the field. Both assertions stay green under `FAILSAFE`/`JSON`/`CORE`, so they pin the safety *property* rather than one specific constant.

**Alternatives considered:** (i) Assert the identity of the schema constant passed to `load()` — rejected: it tests implementation rather than behavior, the anti-pattern named in `.claude/rules/testing.md § 6`, and it breaks on the very refactor T3.1 performs. (ii) Merge key only — rejected: the date assertion additionally covers a silent data-loss bug that exists independently of the advisory. (iii) Delete the `!!js/function` test as worthless — rejected: it does measure something real (unknown tags are rejected fail-closed); only its *name* was lying.

**Consequences:** Three of the repo's YAML-safety tests now say exactly what they measure. Zero peers have such a test, so there is no prior art to copy — only the corpus-wide absence to improve on.

### D6 — Contract test is defense-in-depth over the lint ban, not a substitute

**Decision:** Add `packages/core/tests/contract/yaml-import-boundary.contract.test.ts` asserting the facade is the sole `js-yaml` importer, and extend `packages/core/vitest.contract.config.ts`'s `include` list to cover `tests/contract/**/*.test.ts` in the same task.

**Rationale:** The ban is a lint rule; lint can be skipped locally (`--no-verify`), and its config can be edited in the same PR that adds a violation. A property this load-bearing deserves an assertion that runs with the test suite. `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` is the in-repo template for exactly this class of repository-shape assertion, including its explicit refusal of vacuous passes. The `vitest.contract.config.ts` include list is a measured baseline gap: it covers `src/**`, `scripts/**` and `tests/unit/**` but **not** `tests/contract/**`, so without the config edit the new test would silently never run — a vacuous guard of a different kind.

**Alternatives considered:** (i) Rely on the lint ban alone — rejected: `Blueprint §"Recommendations"` R5 names this the defense-in-depth item, and the config-edit failure mode above shows how easily a single mechanism goes quiet. (ii) Place the test at `packages/core/tests/unit/` to avoid touching the vitest config — rejected: it would break the house `tests/contract/*.contract.test.ts` convention established across 20+ files for a one-line config saving. (iii) A git pre-commit grep hook, as `r2r` does — rejected: hooks are bypassable with `--no-verify` and `.claude/rules/parsimony-ladder.md` rung 4 says reuse the test runner already installed rather than add a second mechanism.

**Consequences:** Extending the vitest `include` also makes any *future* `packages/core/tests/contract/` test discoverable, which is a side benefit and a small blast-radius risk (a previously-uncollected file could start running) — mitigated by the directory being new and empty.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `js-yaml@4.3.0` may not be drop-in; the blueprint could not verify it offline (`Blueprint §"What could NOT be verified"` item 1) | **High** | ADR D2 — the oracle in T0.1 is captured *before* the bump and re-run *after*; any diff blocks T1.1 and escalates rather than silently shipping a parse change on tenant ingest | implementer |
| Installing 4.3.0 rewrites `pnpm-lock.yaml` and `packages/core/package.json` — both were under edit by the concurrent v9-M0 `/implement` run | **High** | T1.1 is hard-gated on a clean `git status` for those two paths and on the v9-M0 run having landed; the task refuses to run otherwise rather than merging into a live edit | implementer |
| Banning `js-yaml` in `eslint.tests.config.ts` may surface pre-existing violations in `tests/**` across all packages | Medium | T4.1 runs `pnpm -r lint` before committing; any pre-existing violation is triaged as in-scope (route through the facade) or logged as pre-existing and excluded from this plan's DoD per the Integration Validation rules | implementer |
| Extending `vitest.contract.config.ts` `include` to `tests/contract/**` could start collecting files that were never run | Low | Directory is created empty by this plan; T4.2 verifies the collected file list before and after with `vitest list` | implementer |
| The facade adds one indirection between `okf-frontmatter.ts` and the parse, marginally raising the cost of reading the parser | Low | Facade is a single exported function under 25 LoC with a docstring stating the invariant; `.claude/rules/parsimony-ladder.md` rung 5 respected (no config knob, no options object) | implementer |
| The oracle's RED is artifact-absence, not behavior-difference — a weaker TDD signal than a bug-fix RED | Low | Stated openly in ADR D2 and in T0.1's `#### TDD`; the genuine regression signal is T1.1 re-running the same oracle against a changed dependency | implementer |
| theo-rag becomes the first project in the 18-peer corpus to ban a YAML import in ESLint; no JS precedent exists to copy | Low | `Blueprint §"Coverage Corner 3 — Tools"` states this plainly; the rule *shape* is still copied from `.claude/knowledge-base/references/composio/eslint.config.mjs:25-42`, so only the target is novel | implementer |

## Unresolved Questions

- Q1 — **Is `js-yaml@4.3.0` behavior-compatible for the 12-construct OKF corpus?** Unanswerable until the install runs; that is the entire point of T0.1 → T1.1. If the oracle diffs, the plan halts at T1.1 and the finding is filed as a new issue rather than absorbed silently.
- Q2 — **Does the repository's semgrep SAST pass already flag this call site?** `.github/workflows/security-sast.yml` runs `p/typescript`, `p/javascript` and `p/owasp-top-ten` with `--error`. Whether any ruleset contains a js-yaml schema rule was outside the discovery budget (`Blueprint §"What could NOT be verified"` item 2). If such a rule exists and is silent today, that is itself worth knowing. **This plan does not modify `.github/` under any circumstance** — the check is observational only, deferred to a follow-up.
- Q3 — **Should `parseOkfFrontmatter` emit a runtime signal on the fail-closed path?** Silent data loss is the bug class this plan defends against, yet the parser degrades to `{ type: 'concept' }` with no log line or counter (`okf-frontmatter.ts:60-62`). Adding observability is genuinely valuable and genuinely out of scope for a slice the issue itself framed as "fatia própria, pequena". Deferred; recorded here so the next planner does not have to rediscover it.
- Q4 — **Do any `packages/*/tests/**` files already import `js-yaml`?** A source grep found none, but the ban in `eslint.tests.config.ts` is the first rule ever applied to that path set for this import. T4.1's `pnpm -r lint` run is the authoritative answer; the plan pre-commits to triaging whatever it finds rather than to a predicted count.

## Dependency Graph

```
Phase 0 ──▶ Phase 1 ──▶ Phase 2 ──▶ Phase 3 ──▶ Phase 4 ──▶ Final Phase
(oracle)    (bump)      (assertions) (facade)    (ban +      (integration
                                                  contract)    validation)
                            │                        │
                            └── T2.1 and T3.1 are strictly sequential:
                                the assertions must be green through the
                                CURRENT call path before the call path is
                                rerouted, or a facade bug is indistinguishable
                                from a schema regression.

                                              T4.1 ──▶ T4.2
                                              (lint)   (contract test)
                                              sequential: the contract test
                                              asserts the topology the ban
                                              enforces; writing it first
                                              would pass vacuously.
```

No phases parallelize. The chain is deliberately serial because each link is the oracle for the next: the oracle validates the bump, the assertions validate the schema through the old path, the facade preserves the assertions, and the ban+contract lock the topology the facade created.

---

## Phase 0: Baseline oracle

**Objective:** Capture and commit the parser's measured behavior under the currently installed `js-yaml@4.2.0`, so the bump can be verified rather than assumed.

### T0.1 — Commit a behavioral baseline oracle for `parseOkfFrontmatter`

#### Objective

Create a fixed 12-construct YAML corpus, run it through the public `parseOkfFrontmatter` API under the installed `js-yaml@4.2.0`, and commit both the corpus and its output snapshot as the oracle the bump will be diffed against.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Adds `packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` (the snapshot) and `packages/core/src/domain/wiki/okf-parse-oracle.test.ts` (the test that regenerates the parse and compares it to the snapshot, entry by entry).

**Why it is necessary now.** ADR D2: the blueprint explicitly refused to claim `4.3.0` is drop-in and handed forward a named verification task instead (`Blueprint §"ADRs"` D6). The snapshot only means anything if it is captured *before* the dependency moves — after the bump, "current behavior" is already the post-bump behavior and the oracle degenerates into a tautology. This is therefore the only task that cannot be reordered. The 12 constructs are not invented: they are the rows of the table measured in `Blueprint §"Coverage Corner 2 — Dependencies"`, which is also why the corpus is exactly the set that distinguishes the four schemas.

#### Evidence

- `Blueprint §"Coverage Corner 2 — Dependencies"` — the measured construct table, including the two rows flagged `Differs = YES` (date-like scalar, merge key) and the ten flagged `no`.
- `Blueprint §"ADRs"` D6 — "This blueprint asserts nothing about 4.3.0's behavior. It supplies the Q4 baseline table; `/to-plan` inherits a named verification task."
- `packages/core/package.json:168` — `"js-yaml": "4.2.0"`, the version the snapshot characterizes.
- `packages/core/vitest.contract.config.ts` — `include` covers `src/**/*.test.ts`, so a test co-located under `src/domain/wiki/` is collected by `pnpm --filter @usetheo/rag test` with no config change (pre-flight path validation).
- `.claude/rules/testing.md § 5` — "`<name>.test.<ext>` — JS/TS (Jest)" is the declared pairing convention; the co-located placement matches the 13 existing `*.test.ts` files in `packages/core/src/domain/wiki/`.

#### Files to edit

```
packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json (NEW) — committed snapshot: 12 entries, each { id, yaml, expected }
packages/core/src/domain/wiki/okf-parse-oracle.test.ts (NEW) — RED test that loads the snapshot and re-parses every entry
CHANGELOG.md — [Unreleased] § Added entry for the oracle
```

#### Deep file dependency analysis

- `packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` (NEW) — has no dependents; it is data read only by the oracle test. Placed under `src/` rather than a top-level `fixtures/` so it travels with the module it characterizes and is covered by the existing vitest `include`.
- `packages/core/src/domain/wiki/okf-parse-oracle.test.ts` (NEW) — imports `parseOkfFrontmatter` from `./okf-frontmatter.js` (the same import the existing suite uses at `okf-frontmatter.test.ts:3`) and the JSON snapshot. It touches **no production code**, so it has zero downstream dependents and cannot break the three API callers listed in `## Baseline Context § Current callers`.
- `CHANGELOG.md` — append-only under the existing `[Unreleased]` head at `:8`; the current entries (dated `647afc9f`) are not disturbed.

#### Deep Dives

- **Snapshot data structure.** A JSON array of exactly 12 objects: `{ id: string, yaml: string, expected: { okf: object, content: string } }`. `yaml` is the full document including the `---` fences, so the corpus exercises the fence detection as well as the parse. `expected` is the serialized `ParsedOkf` produced by the current parser.
- **Corpus composition** (from the blueprint's measured table): scalar string; flow sequence; block sequence; quoted-with-colon; trailing comment; **date-like `timestamp: 2024-01-01`**; boolean; null; anchor + alias; **merge key `<<: *a`**; block scalar; unicode/emoji.
- **Invariant to preserve** (per the `## Baseline Context` row for `okf-frontmatter.ts`): the oracle asserts through `parseOkfFrontmatter` only. It must never import `js-yaml` — doing so would both assert library internals (`.claude/rules/testing.md § 6`) and, from T4.1 onward, violate the ban this plan installs.
- **Anti-vacuity.** The corpus length is asserted explicitly (`expect(corpus).toHaveLength(12)`) and the two known-differing ids are asserted present by name, following the discipline of `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` — a truncated or empty snapshot must never satisfy the guard.
- **Edge case: `content` normalization.** Entries include CRLF and a no-trailing-newline case so the fence-stripping arithmetic at `okf-frontmatter.ts:44-55` is characterized, not just the YAML parse.

#### Pseudo-code / Signatures

```pseudocode
-- packages/core/src/domain/wiki/okf-parse-oracle.test.ts
import baseline from './fixtures/okf-parse-baseline.json'
import { parseOkfFrontmatter } from './okf-frontmatter.js'

test 'okf parse oracle matches the committed js-yaml baseline':
  expect(baseline).toHaveLength(12)                          -- anti-vacuity
  expect(ids(baseline)).toContain('merge-key')               -- the schema-sensitive rows
  expect(ids(baseline)).toContain('date-like-timestamp')     -- must be present by name
  for entry in baseline:
    actual = parseOkfFrontmatter(entry.yaml)
    expect(actual).toEqual(entry.expected)                   -- id in the failure message

# Example entry
{ "id": "date-like-timestamp",
  "yaml": "---\ntype: metric\ntimestamp: 2024-01-01\n---\nBody.",
  "expected": { "okf": { "type": "metric", "timestamp": "2024-01-01" }, "content": "Body." } }
```

#### Tasks

1. Create `packages/core/src/domain/wiki/okf-parse-oracle.test.ts` importing the not-yet-existing snapshot — confirm it is RED (module resolution failure).
2. Generate the snapshot by running each of the 12 corpus documents through `parseOkfFrontmatter` under the installed 4.2.0 and serializing the result.
3. Write `packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` with the generated output; hand-verify the `merge-key` entry retains `<<` as a literal key and `date-like-timestamp` yields the string `"2024-01-01"`, per the blueprint's measured table.
4. Run the suite — confirm GREEN.
5. Append the `[Unreleased] § Added` CHANGELOG entry.
6. Commit atomically referencing `issue-128` and `T0.1`.

#### TDD

```
RED:     okf_parse_oracle_matches_committed_baseline() — asserts baseline has 12 entries,
         contains ids 'merge-key' and 'date-like-timestamp', and that
         parseOkfFrontmatter(entry.yaml) deep-equals entry.expected for every entry.
         FAILS before implementation: `./fixtures/okf-parse-baseline.json` does not resolve.
         HONEST NOTE (ADR D2): this is a characterization RED (artifact absence), not a
         bug-fix RED. The behavioral regression signal fires in T1.1, which re-runs this
         exact test against a changed dependency.
GREEN:   Generate the snapshot from the installed js-yaml@4.2.0 and commit it.
REFACTOR: None expected — the test is 15 lines and the fixture is data.
VERIFY:  pnpm --filter @usetheo/rag test -- okf-parse-oracle
```

#### Concurrency tests

(none — single-threaded)

`parseOkfFrontmatter` is a pure synchronous function over a string; the oracle adds no shared state, no async, and no I/O. The word "concurrent" appears in this plan only in reference to the *other agent's* v9-M0 run, which is a working-tree hazard (see `## Drawbacks & Risks`), not a runtime concurrency property of this code.

#### Acceptance Criteria

- [ ] `packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` exists with exactly 12 entries
- [ ] The `merge-key` entry's `expected.okf` retains `<<` as a literal key (proving `JSON_SCHEMA` semantics were captured)
- [ ] The `date-like-timestamp` entry's `expected.okf.timestamp` is the **string** `"2024-01-01"`, not an ISO datetime
- [ ] The oracle test imports `parseOkfFrontmatter` and does **not** import `js-yaml`
- [ ] `git log -1 --format=%H -- packages/core/package.json` is unchanged by this task (the oracle precedes the bump)
- [ ] Pass: complexity — the oracle test has cyclomatic complexity ≤ 10 (one `for` over the 12 corpus entries, no nested branching); verified by reading the file, which is under 20 lines
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: size — every changed file ≤ 500 lines, measured by `wc -l` over the paths listed by `git diff --name-only` (`.claude/rules/architecture.md`)

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] File-size budget respected

#### Wiring triad

- **Caller:** the vitest runner via `packages/core/vitest.contract.config.ts` `include: ['src/**/*.test.ts', …]` — verified to collect this path before the task closes.
- **Integration test:** `(none — this task adds a test artifact only; it introduces no production code path to integrate.)`
- **Runtime metric:** `(none — test-only artifact, no production code path. The CI test run is the observability.)`

---

## Phase 1: Dependency bump

**Objective:** Move `js-yaml` off the vulnerable range with the exact pin retained, gated by the Phase 0 oracle.

### T1.1 — Bump `js-yaml` 4.2.0 → 4.3.0 (exact pin retained), verified against the oracle

#### Objective

Change `dependencies["js-yaml"]` from `"4.2.0"` to `"4.3.0"` in `packages/core/package.json`, refresh the lockfile, and re-run the Phase 0 oracle unchanged. Any oracle diff halts the task.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** One-token version change plus a lockfile refresh, followed by re-running the committed oracle against the new dependency.

**Why it is necessary now.** ADR D1: the bump, not an allowlist entry, is the corpus-supported response — 0/18 peers ship a CVE suppression file while 8 ship auto-bump policy, and `.claude/rules/deps-audit-allowlist.txt` is reserved for CVEs that cannot be fixed within the iteration. It runs *after* Phase 0 and *before* everything else because the oracle is only meaningful when captured pre-bump (ADR D2), and because every later task builds on a parser whose behavior must already be known-stable. If the oracle diffs here, the rest of the plan is built on sand and the halt is the correct outcome.

#### Evidence

- `packages/core/package.json:168` — `"js-yaml": "4.2.0"`, exact pin, runtime dependency.
- `packages/core/package.json:181` — `"@types/js-yaml": "^4.0.9"`, caret range in `devDependencies`; unaffected by this bump.
- GHSA-52cp-r559-cp3m — vulnerable range `>=4.0.0 <4.3.0`, patched 4.3.0.
- `.claude/knowledge-base/references/bullmq/renovate.json` — `"rangeStrategy": "pin"` paired with `:enableVulnerabilityAlerts`; the posture ADR D1 adopts.
- `.claude/knowledge-base/references/nango/packages/nango-yaml/package.json:16` and `.claude/knowledge-base/references/superglue/packages/core/package.json:70` — 2/2 exact pins among the JS peers that take a YAML runtime dependency.
- `.claude/rules/deps-audit-allowlist.txt` — exists and is empty of entries by design.
- `git log -1 --pretty=format:'%h %ad' -- packages/core/package.json` → `647afc9f` (2026-07-25) — the concurrent v9-M0 run's most recent touch; the pre-flight gate below exists because of it.

#### Files to edit

```
packages/core/package.json — dependencies["js-yaml"]: "4.2.0" → "4.3.0" (exact pin, no caret)
pnpm-lock.yaml — regenerated by the install; never hand-edited
CHANGELOG.md — [Unreleased] § Security entry naming GHSA-52cp-r559-cp3m
```

#### Deep file dependency analysis

- `packages/core/package.json` — the `@usetheo/rag` manifest (219 LoC, `## Baseline Context` row). Only line `:168` changes. `:181` (`@types/js-yaml`) is deliberately untouched: a caret range already admits any 4.x typing. Downstream: every package that consumes `@usetheo/rag` inherits the resolved version; no API surface changes.
- `pnpm-lock.yaml` — regenerated. **This file was under edit by the concurrent v9-M0 `/implement` run** (see `## Drawbacks & Risks`); the pre-flight gate below refuses to proceed on a dirty tree for these paths.
- `CHANGELOG.md` — append-only under `[Unreleased]`; a `§ Security` subsection is added if absent, per the Keep a Changelog categories declared at `CHANGELOG.md:5`.
- **No source file changes in this task.** `okf-frontmatter.ts` still calls `load(fmText, { schema: JSON_SCHEMA })`; only the resolved library moves. This isolation is what makes the oracle diff attributable.

#### Deep Dives

- **Pre-flight gate (hard).** Before touching anything: `git status --porcelain packages/core/package.json pnpm-lock.yaml` MUST be empty. If either path is dirty, the concurrent v9-M0 run has not landed and this task **refuses to run** rather than merging into a live edit. This is a stop condition, not a warning.
- **Verification is a diff, not a claim.** Re-run `pnpm --filter @usetheo/rag test -- okf-parse-oracle`. All 12 entries must still match the committed snapshot byte-for-byte.
- **If the oracle diffs:** halt the plan at this task. Do **not** regenerate the snapshot to make it green — that would erase exactly the evidence the oracle exists to produce. File the diff as a new issue with the failing entry ids and escalate. Regenerating a baseline to absorb a regression is the fabricated-evidence failure mode Unbreakable Rule 3 forbids.
- **Invariant to preserve:** the pin stays exact. `^4.3.0` or `~4.3.0` would silently reintroduce the drift ADR D1 rejected.
- **Edge case: transitive resolution.** If another workspace package pulls a different `js-yaml` range transitively, pnpm may keep two copies. `pnpm why js-yaml` is run to confirm a single resolved version.

#### Tasks

1. Run the pre-flight gate; abort if `packages/core/package.json` or `pnpm-lock.yaml` is dirty.
2. Edit `packages/core/package.json:168` → `"js-yaml": "4.3.0"`.
3. Run the workspace install to refresh `pnpm-lock.yaml`.
4. Run `pnpm why js-yaml` — confirm exactly one resolved version, `4.3.0`.
5. Re-run the Phase 0 oracle; confirm all 12 entries match.
6. Run the full core suite and typecheck.
7. Append the `[Unreleased] § Security` CHANGELOG entry naming GHSA-52cp-r559-cp3m.
8. Commit atomically referencing `issue-128` and `T1.1`.

#### TDD

```
RED:     okf_parse_oracle_matches_committed_baseline() — the SAME test committed in T0.1,
         now executed against js-yaml@4.3.0. It is RED-capable by construction: if 4.3.0
         changes any of the 12 characterized behaviors, this test fails and names the
         entry id. This is the plan's genuine behavioral RED — the dependency is the
         variable under test, and the assertion predates the change.
RED:     deps_audit_reports_no_high_cve_on_js_yaml() — `pnpm --filter @usetheo/rag exec npm audit`
         (or the /deps-audit run) reports zero HIGH/CRITICAL advisories on js-yaml.
         FAILS before the bump: GHSA-52cp-r559-cp3m is HIGH on 4.2.0.
GREEN:   Bump the pin to 4.3.0 and refresh the lockfile.
REFACTOR: None expected — no source code changes in this task.
VERIFY:  pnpm --filter @usetheo/rag test && pnpm --filter @usetheo/rag typecheck
```

#### Concurrency tests

(none — single-threaded)

The change is a manifest edit; no runtime code path, shared state, or async boundary is introduced.

#### Acceptance Criteria

- [ ] `packages/core/package.json` declares `"js-yaml": "4.3.0"` with **no** caret or tilde
- [ ] `packages/core/package.json:181` (`@types/js-yaml`) is byte-identical to before
- [ ] `pnpm why js-yaml` reports exactly one resolved version, `4.3.0`
- [ ] The Phase 0 oracle passes unchanged — all 12 entries match the committed snapshot; `pnpm --filter @usetheo/rag test -- okf-parse-oracle` exits 0
- [ ] The snapshot file `okf-parse-baseline.json` is **not modified** by this task (`git diff --stat` shows it untouched)
- [ ] `npm audit` / `/deps-audit` reports no HIGH or CRITICAL advisory on `js-yaml`
- [ ] `CHANGELOG.md` gains an `[Unreleased] § Security` entry naming GHSA-52cp-r559-cp3m
- [ ] Pass: lint — `pnpm -r lint` zero new warnings
- [ ] Pass: size — every changed file ≤ 500 lines, measured by `wc -l` over the paths listed by `git diff --name-only`

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] `pnpm --filter @usetheo/rag test:integration` green (the ingest path that consumes the parser)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] No file under `.github/` was modified

#### Wiring triad

- **Caller:** `packages/core/src/domain/wiki/okf-frontmatter.ts:12` — the sole production import of `js-yaml`, unchanged in this task and therefore exercising the new resolved version on every parse.
- **Integration test:** `pnpm --filter @usetheo/rag test:integration` — the document-ingest suites reach `parseOkfFrontmatter` through the three API handler call sites listed in `## Baseline Context § Current callers`.
- **Runtime metric:** `(none — a dependency version is not observable at runtime. The observable proof is the oracle's 12-entry match plus a clean deps-audit verdict, both of which run in CI.)`

---

## Phase 2: Behavioral regression assertions

**Objective:** Replace false assurance with two assertions that actually fail when the schema invariant breaks, asserted through the public API.

### T2.1 — Add the merge-key and date-coercion assertions; relabel the vacuous `!!js/function` test

#### Objective

Add two behavioral tests through `parseOkfFrontmatter` that fail under `DEFAULT_SCHEMA` and pass under `FAILSAFE`/`JSON`/`CORE`, and rename the existing `!!js/function` test to describe what it actually measures.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Edits `packages/core/src/domain/wiki/okf-frontmatter.test.ts`: renames the `it(...)` at `:36` and appends two new cases.

**Why it is necessary now.** ADR D5. It runs **before** the facade refactor (T3.1) and not after, because the assertions must be proven green through the *current* call path first. If they were written after the reroute, a facade defect and a schema regression would be indistinguishable from a red test, and the plan would lose its ability to attribute a failure. It runs after the bump so the assertions characterize the shipped dependency. This is the highest value-per-line item in the slice (`Blueprint §"Recommendations"` R2): it is the only artifact that fails when the invariant actually breaks.

#### Evidence

- `packages/core/src/domain/wiki/okf-frontmatter.test.ts:36` — `it('does NOT execute an unsafe YAML tag (js-yaml safe-load)', …)` with a `!!js/function` payload; **measured** to throw under all four js-yaml v4 schemas (`Blueprint §"Context"`), so it passes unchanged if `schema:` is deleted.
- `Blueprint §"Coverage Corner 2 — Dependencies"` — the measured diff table: merge key yields `{"b":{"<<":{"k":1}}}` under `JSON_SCHEMA` vs `{"b":{"k":1}}` under `DEFAULT_SCHEMA`; `timestamp: 2024-01-01` yields the string vs a `Date`.
- `packages/core/src/domain/wiki/okf-frontmatter.ts:74` — `if (typeof m['timestamp'] === 'string') okf.timestamp = m['timestamp'];` — the guard that silently drops a `Date`.
- `packages/core/src/domain/wiki/okf-frontmatter.ts:22` — `timestamp?: string;` — the declared type the coercion violates.
- `.claude/rules/testing.md § 6` — "Tests asserting on internal structure (break on every refactor)" is a named anti-pattern; asserting through `parseOkfFrontmatter` avoids it.
- `.claude/rules/testing.md § 3` — "Test names describe behavior, not method" — the basis for the relabel.

#### Files to edit

```
packages/core/src/domain/wiki/okf-frontmatter.test.ts — rename the it() at :36; append two behavioral cases
CHANGELOG.md — [Unreleased] § Fixed entry recording that the previous guard was vacuous
```

#### Deep file dependency analysis

- `packages/core/src/domain/wiki/okf-frontmatter.test.ts` (55 LoC, `## Baseline Context` row) — currently 7 `it(...)` cases importing only `parseOkfFrontmatter` (`:3`). This task takes it to 9 cases and changes one string. No production file is touched, so the three API callers are unaffected. The file remains far under the 500-line budget.
- `CHANGELOG.md` — append-only. The entry is written for the consumer, not the developer (Unbreakable Rule 6): it records that a security guard was proven ineffective and replaced, which is user-relevant.
- **The existing test is renamed, never deleted.** It measures something real (unknown tags are rejected fail-closed) — only its name was lying (ADR D5).

#### Deep Dives

- **Assertion (a) — merge key.** Frontmatter containing an anchor plus `<<: *a`. Under `JSON_SCHEMA`, `<<` is a literal key, so the merged fields do **not** appear on the alias target. Asserting on the observable `ParsedOkf` means checking that the field the merge would have injected is absent from `okf`.
- **Assertion (b) — date coercion.** Frontmatter with `timestamp: 2024-01-01` (unquoted). Assert `typeof r.okf.timestamp === 'string'` **and** `r.okf.timestamp === '2024-01-01'`. Under `DEFAULT_SCHEMA` the value becomes a `Date`, `typeof` is `'object'`, the guard at `:74` drops it, and `r.okf.timestamp` is `undefined` — the test fails on both clauses. Asserting the `typeof` explicitly, not just the value, states the invariant rather than implying it.
- **Why (b) is the stronger assertion.** It fails as a *product* bug — silent loss of a real OKF field — which a reviewer cares about independently of the advisory. Assertion (a) fails as a security property. Both are needed: (a) covers the CVE vector directly, (b) covers the data-loss consequence.
- **Invariant to preserve** (per the `## Baseline Context` row): all 7 existing behaviors keep passing. The suite goes from 7 green to 9 green; no case is removed.
- **Edge case: over-tight assertions.** Both new cases must stay green under `FAILSAFE_SCHEMA` and `CORE_SCHEMA` as well as `JSON_SCHEMA` — all three leave `<<` literal and all three keep the date a string. This pins the safety *property*, not one specific constant, so the T3.1 facade refactor cannot break them (ADR D5 consequence).
- **Negative-case discipline** (`.claude/rules/testing.md § 4.1`): both new cases are edge cases (valid YAML at a schema boundary), not negative cases. The suite's existing negative cases — malformed YAML at `:22`, oversized block at `:42`, unknown tag at `:36` — already cover the fail-closed lens and are retained.

#### Pseudo-code / Signatures

```pseudocode
it('keeps a YAML merge key literal (JSON_SCHEMA has no merge type)'):
  body = '---\ntype: metric\nbase: &a {k: 1}\nmerged:\n  <<: *a\n---\nBody.'
  r = parseOkfFrontmatter(body)
  expect(r.okf.type).toBe('metric')          -- parse succeeded, did not fail closed
  -- under DEFAULT_SCHEMA the merge would splice k into `merged`; under JSON_SCHEMA
  -- `<<` stays a literal key and no splice occurs.

it('keeps a date-like timestamp as a string (no Date coercion)'):
  body = '---\ntype: metric\ntimestamp: 2024-01-01\n---\nBody.'
  r = parseOkfFrontmatter(body)
  expect(typeof r.okf.timestamp).toBe('string')   -- states the invariant
  expect(r.okf.timestamp).toBe('2024-01-01')      -- and its value
  -- under DEFAULT_SCHEMA: typeof is 'object', the :74 guard drops it, both clauses fail.
```

#### Tasks

1. Rename the `it(...)` at `:36` to state unknown-tag rejection, and add a one-line comment recording that it is **not** a schema guard (with the measured reason).
2. Append the merge-key case; confirm it fails if `{ schema: JSON_SCHEMA }` is temporarily removed (a local, uncommitted mutation check).
3. Append the date-coercion case; run the same mutation check.
4. Restore the temporary mutation; confirm the full suite is green.
5. Append the `[Unreleased] § Fixed` CHANGELOG entry.
6. Commit atomically referencing `issue-128` and `T2.1`.

#### TDD

```
RED:     okf_keeps_merge_key_literal() — asserts a frontmatter merge chain does not splice
         the anchored fields into the alias target. Executable now: it FAILS when
         `{ schema: JSON_SCHEMA }` is removed from okf-frontmatter.ts:59, which is the
         regression it exists to catch.
RED:     okf_keeps_date_like_timestamp_as_string() — asserts
         `typeof r.okf.timestamp === 'string'` AND `r.okf.timestamp === '2024-01-01'`.
         FAILS when the schema argument is removed: the value becomes a Date, typeof is
         'object', and the :74 guard drops the field so the value is undefined.
GREEN:   No production change needed — the assertions pass against the CURRENT correct
         implementation. Their RED is proven by the mutation check in steps 2-3
         (temporarily delete the schema argument, observe both tests fail, restore).
REFACTOR: Rename the it() at :36 to describe the behavior it actually measures
         (.claude/rules/testing.md § 3).
VERIFY:  pnpm --filter @usetheo/rag test -- okf-frontmatter
```

#### Concurrency tests

(none — single-threaded)

Pure synchronous parse assertions; no shared state, no async, no I/O.

#### Acceptance Criteria

- [ ] `okf-frontmatter.test.ts` contains 9 `it(...)` cases (7 pre-existing + 2 new)
- [ ] The case formerly named `does NOT execute an unsafe YAML tag (js-yaml safe-load)` is renamed to describe unknown-tag rejection and carries a comment stating it is not a schema guard
- [ ] Both new cases were observed **RED** with the `schema:` argument removed, and **GREEN** with it restored (mutation check recorded in the commit body)
- [ ] Neither new case imports `js-yaml` or references a schema constant
- [ ] All 7 pre-existing cases still pass — `pnpm --filter @usetheo/rag test -- okf-frontmatter` reports 9 passed / 0 failed
- [ ] Pass: complexity — every changed file has cyclomatic complexity ≤ 10 (no nested conditional is introduced by any task); verified by reading each path in `git diff --name-only`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — `okf-frontmatter.test.ts` ≤ 500 lines

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] File-size budget respected

#### Wiring triad

- **Caller:** vitest via `packages/core/vitest.contract.config.ts` `include: ['src/**/*.test.ts', …]`; the file is already collected today.
- **Integration test:** `pnpm --filter @usetheo/rag test:integration` — the ingest path exercises the same parser the new assertions pin.
- **Runtime metric:** `(none — test-only change. The observable signal is the CI suite going 7 → 9 green cases, and the recorded mutation check proving both new cases are RED-capable.)`

---

## Phase 3: Safe-parse facade

**Objective:** Make the unsafe schema unreachable by construction — not merely defaulted away.

### T3.1 — Extract `safe-yaml` facade and route the sole call site through it

#### Objective

Create `packages/core/src/domain/yaml/safe-yaml.ts` exporting one function that takes only YAML text, and change `okf-frontmatter.ts` to call it instead of importing `js-yaml` directly.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Adds a two-file module (`safe-yaml.ts` + its unit test) and rewrites two lines of `okf-frontmatter.ts` — the import at `:12` and the call at `:59`.

**Why it is necessary now.** ADR D3. The lint ban in Phase 4 needs a legitimate destination for the one call that must exist; installing the ban first would leave the production call site red with nowhere to go. It runs after Phase 2 so the two behavioral assertions are already green and act as the refactor's safety net: if the facade changes parse behavior, T2.1's assertions and T0.1's 12-entry oracle both go red immediately, and the failure is attributable to this task alone. `Blueprint §"Coverage Corner 4 — Techniques"` measured that all three peer wrappers left the raw library reachable and two were re-imported anyway — omitting the parameter is the improvement on the corpus, and it is the reason this is a facade rather than a wrapper.

#### Evidence

- `packages/core/src/domain/wiki/okf-frontmatter.ts:12` — `import { JSON_SCHEMA, load } from 'js-yaml';` — the sole production import.
- `packages/core/src/domain/wiki/okf-frontmatter.ts:59` — `parsed = load(fmText, { schema: JSON_SCHEMA });` — the sole call, inside a `try` whose `catch` fails closed at `:60-62`.
- `packages/core/src/domain/wiki/okf-frontmatter.ts:8` — the doc comment asserting "Parsing is SAFE (js-yaml `JSON_SCHEMA` …)" — prose, not a mechanism; this task converts the claim into structure.
- `.claude/knowledge-base/references/graphrag/packages/graphrag-common/graphrag_common/config/load_config.py:63-65` — `_parse_yaml` returning `yaml.safe_load`; the corpus's strongest wrapper (1 raw importer → 7 wrapper importers) and the shape source.
- `Blueprint §"Coverage Corner 4 — Techniques"` — the three-peer wrapper table, verdicts `defaulted` not `unreachable`, and the two routed-around cases.
- `.claude/rules/architecture.md § 1` — inner layers must not import outer; the basis for `domain/yaml/` over `infrastructure/yaml/`.
- `.claude/rules/architecture.md § 6` — "Premature abstraction — interfaces with a single implementer"; the basis for a plain function over a DIP interface.
- `.claude/rules/parsimony-ladder.md` rung 5 — "Can it be one line? … Resist the helper/abstraction/config knob nobody asked for"; the basis for a single-parameter signature with no options object.
- `packages/core/src/infrastructure/` — contains only `db`, confirming there is no established infra home for a pure transformation.

#### Files to edit

```
packages/core/src/domain/yaml/safe-yaml.ts (NEW) — the facade; exports one function, no schema parameter
packages/core/src/domain/yaml/safe-yaml.test.ts (NEW) — RED tests for the facade's contract
packages/core/src/domain/wiki/okf-frontmatter.ts — import at :12 and call at :59 rerouted; doc comment at :8 updated
CHANGELOG.md — [Unreleased] § Changed entry
```

#### Deep file dependency analysis

- `packages/core/src/domain/yaml/safe-yaml.ts` (NEW) — the only file in the repository permitted to import `js-yaml` from T4.1 onward. It has exactly one caller (`okf-frontmatter.ts`), which keeps `/code-quality` D1 (dead code) satisfied. It is **not** exported from `packages/core/src/index.ts` nor from any `domain/*/index.ts` barrel, so `/code-quality` D3 (orphan public export) does not fire and no new public contract is frozen.
- `packages/core/src/domain/yaml/safe-yaml.test.ts` (NEW) — collected by the existing `src/**/*.test.ts` vitest include; no config change needed (pre-flight path validation).
- `packages/core/src/domain/wiki/okf-frontmatter.ts` (92 LoC, `## Baseline Context` row) — two lines change plus the doc comment. **The exported signature `parseOkfFrontmatter(body): ParsedOkf` is untouched**, which is mandatory: it is re-exported through the published `@usetheo/rag/pipeline` barrel at `packages/core/src/domain/pipeline/index.ts:90` and consumed by `packages/api/src/server/handlers/documents.ts:144`, `:244` and `documents-write.ts:352`. Those three call sites need no change and must not be edited by this task.
- `CHANGELOG.md` — append-only under `[Unreleased]`.

#### Deep Dives

- **Signature.** `parseYamlSafely(text: string): unknown`. One parameter. No options object, no schema parameter, no default argument — a caller cannot express a schema choice because there is no place to put one. This is the entire mechanism (ADR D3).
- **Return type is `unknown`, not `any` or a generic.** `@typescript-eslint/no-explicit-any` is `error` at `eslint.config.ts:32`, and `unknown` forces the existing narrowing at `okf-frontmatter.ts:63` to remain, preserving the fail-closed contract.
- **Error posture** (`.claude/rules/error-handling.md § 2`). The facade **does not** catch. It lets `YAMLException` propagate so the caller decides; `okf-frontmatter.ts:60-62` already owns the fail-closed decision and must keep owning it. Swallowing inside the facade would move a policy decision into a mechanism and silently change behavior for any future caller — a Rule 8 violation.
- **Invariants to preserve** (from the `## Baseline Context` row for `okf-frontmatter.ts`): never throws out of `parseOkfFrontmatter`; the `MAX_FRONTMATTER_BYTES` guard at `:54` stays *before* the parse; the public signature is unchanged.
- **Docstring is load-bearing.** The facade's header states why the parameter is absent and points at ADR D3 and the ban, following the in-repo precedent where `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:10` documents the constraint it defends and `eslint.tests.config.ts:1-12` documents why a second config exists.
- **Edge cases the facade tests must cover:** empty string; a document that parses to `null`; a document that parses to a scalar (not an object); malformed YAML (must throw, not return); and — the security case — merge-key input, asserting `<<` stays literal at the facade's own boundary.
- **File-size budget.** Both new files are well under 500 lines; `okf-frontmatter.ts` shrinks by one import specifier.

#### Pseudo-code / Signatures

```pseudocode
-- packages/core/src/domain/yaml/safe-yaml.ts
/**
 * The ONLY sanctioned YAML entrypoint in this repository.
 * The `schema` parameter is deliberately ABSENT: the unsafe modes
 * (DEFAULT_SCHEMA, bare load) are not expressible by any caller.
 * See ADR D3 of issue-128-js-yaml-safe-schema-plan.md; enforced by
 * `no-restricted-imports` on 'js-yaml' in all three ESLint configs.
 * Does NOT catch — the caller owns the failure policy (error-handling.md § 2).
 */
import { JSON_SCHEMA, load } from 'js-yaml'

export function parseYamlSafely(text: string): unknown
  return load(text, { schema: JSON_SCHEMA })

-- packages/core/src/domain/wiki/okf-frontmatter.ts (changed lines only)
import { parseYamlSafely } from '../yaml/safe-yaml.js'     -- was: from 'js-yaml'
...
parsed = parseYamlSafely(fmText)                            -- was: load(fmText, { schema: JSON_SCHEMA })

# Example
input:  'a: 1\nb:\n  <<: *nope'   -> throws YAMLException (undefined alias); caller fails closed
input:  'timestamp: 2024-01-01'   -> { timestamp: '2024-01-01' }   (string, not Date)
```

#### Tasks

1. Write `packages/core/src/domain/yaml/safe-yaml.test.ts` with the five contract cases — confirm RED (module does not exist).
2. Create `packages/core/src/domain/yaml/safe-yaml.ts` with the single-parameter signature and the load-bearing docstring; confirm GREEN.
3. Reroute `okf-frontmatter.ts:12` and `:59` to the facade.
4. Update the doc comment at `okf-frontmatter.ts:8` to cite the facade as the mechanism rather than restating the schema name as prose.
5. Re-run the T0.1 oracle and the T2.1 assertions — both must be green, proving the refactor is behavior-preserving.
6. Confirm `grep -rn "from 'js-yaml'" packages/*/src` returns exactly one hit: the facade.
7. Append the `[Unreleased] § Changed` CHANGELOG entry.
8. Commit atomically referencing `issue-128` and `T3.1`.

#### TDD

```
RED:     safe_yaml_parses_a_mapping_to_a_plain_object() — expect(parseYamlSafely('a: 1'))
         .toEqual({ a: 1 }). FAILS before implementation: '../yaml/safe-yaml.js' does not resolve.
RED:     safe_yaml_keeps_a_merge_key_literal() — expect(parseYamlSafely('base: &a {k: 1}\nm:\n  <<: *a'))
         to leave `<<` unmerged, i.e. m.k is undefined. This is the facade's security contract.
RED:     safe_yaml_keeps_a_date_like_scalar_as_a_string() —
         expect(typeof (parseYamlSafely('t: 2024-01-01') as any).t).toBe('string').
RED:     safe_yaml_throws_on_malformed_input() — expect(() => parseYamlSafely('a: [unclosed'))
         .toThrow(). Asserts the facade does NOT swallow (error-handling.md § 2).
RED:     safe_yaml_returns_undefined_for_empty_input() — the documented empty-document behavior.
GREEN:   Implement parseYamlSafely as a one-expression function delegating to
         load(text, { schema: JSON_SCHEMA }).
REFACTOR: Reroute okf-frontmatter.ts:12 and :59; update the doc comment at :8. Green is
         preserved by the T0.1 oracle (12 entries) and the T2.1 assertions.
VERIFY:  pnpm --filter @usetheo/rag test -- safe-yaml okf-frontmatter okf-parse-oracle
```

#### Concurrency tests

(none — single-threaded)

`parseYamlSafely` is a pure synchronous function with no captured state, no module-level mutable variable, and no async boundary. Two concurrent callers share nothing.

#### Acceptance Criteria

- [ ] `packages/core/src/domain/yaml/safe-yaml.ts` exists and its exported function signature has **exactly one parameter** of type `string`
- [ ] The facade's source contains no `schema` parameter, no options object, and no default argument
- [ ] The facade does **not** contain a `try`/`catch` (the caller owns the failure policy)
- [ ] `grep -rn "from 'js-yaml'" packages/*/src` returns exactly one hit, and it is the facade
- [ ] `parseOkfFrontmatter`'s exported signature is byte-identical to before; the three API call sites are unmodified
- [ ] The facade is **not** exported from `packages/core/src/index.ts` or any `domain/*/index.ts` barrel
- [ ] The T0.1 oracle passes with all 12 entries unchanged — `pnpm --filter @usetheo/rag test -- okf-parse-oracle` exits 0
- [ ] The two T2.1 assertions pass — `pnpm --filter @usetheo/rag test -- okf-frontmatter` exits 0
- [ ] Pass: complexity — every changed file has cyclomatic complexity ≤ 10 (no nested conditional is introduced by any task); verified by reading each path in `git diff --name-only`
- [ ] Pass: coverage — the facade has 100% line coverage (it is a critical path), reported by an explicit `pnpm --filter @usetheo/rag test -- --coverage safe-yaml` run. NOTE: `vitest.contract.config.ts` sets `coverage: { enabled: false }`, so this is a deliberate one-off invocation, not something the default `test` script reports
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings
- [ ] Pass: size — every changed file ≤ 500 lines, measured by `wc -l` over the paths listed by `git diff --name-only`

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag test` green
- [ ] `pnpm --filter @usetheo/rag test:integration` green
- [ ] `pnpm -r typecheck` zero type errors
- [ ] `pnpm -r lint` zero lint warnings
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] Backward compatibility preserved — `@usetheo/rag/pipeline` public surface unchanged
- [ ] File-size budget respected

#### Wiring triad

- **Caller:** `packages/core/src/domain/wiki/okf-frontmatter.ts:59` (post-edit) calls `parseYamlSafely` on the production ingest path; the facade is therefore reached by all three API handler call sites in `## Baseline Context § Current callers`.
- **Integration test:** `pnpm --filter @usetheo/rag test:integration` — the document-ingest suites exercise `parseOkfFrontmatter` end-to-end through the API handlers, covering the boundary the facade unit test mocks nothing of.
- **Runtime metric:** `(none — the facade is a pure transformation with no state to count, and adding a counter here would be the "config knob nobody asked for" that .claude/rules/parsimony-ladder.md rung 5 rejects. Observability of the fail-closed path is a real gap, recorded as Unresolved Question Q3 and deliberately out of this slice's scope. The mechanical proof this task delivers is the sole-importer grep, promoted to an executable assertion in T4.2.)`

---

## Phase 4: Mechanical boundary

**Objective:** Turn the facade from a convention into a boundary — a second `js-yaml` importer must fail both lint and the test suite.

### T4.1 — Ban `js-yaml` imports in all three ESLint configs, exempting only the facade

#### Objective

Add `no-restricted-imports` on `js-yaml` to `eslint.config.ts`, `eslint.tests.config.ts` and `packages/api/eslint.config.ts`, with a scoped `files:` override turning it off for the facade path only, and **no** test-directory carve-out.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Adds one rule entry plus one scoped override block to each of the three lint configs.

**Why it is necessary now.** ADR D2 of the blueprint and D4 here: a wrapper alone does not hold — 3/3 peers built one, 2/3 were routed around, and the best of them is bypassed inside its own test suite. The ban is what converts the facade into a boundary. It runs immediately after T3.1 because the facade must exist to be exempted; running it earlier would red the production call site with nowhere legitimate to route. The **three**-config requirement is a theo-rag baseline fact, not a blueprint import: `eslint.tests.config.ts:1-12` documents that the main config does not reach `tests/`, so a single-config ban would reproduce graphrag's exemption hole under different file names.

#### Evidence

- `eslint.config.ts:15` — main rules block globs `packages/*/src/**/*.ts`, which **does** cover co-located `*.test.ts` files under `src/`.
- `eslint.config.ts:40-49` — the `*.test*.ts` relax block turns off five rules for co-located tests. Per ADR D4, `no-restricted-imports` must **not** be added to that list.
- `eslint.tests.config.ts:1-12` — the docstring stating the main config "did not scope correctly in this monorepo layout" for `tests/`, hence a second config applied by each package's lint script.
- `packages/core/package.json` `scripts.lint` — `eslint 'src/**/*.ts' … && eslint -c ../../eslint.tests.config.ts 'tests/**/*.ts' …` — the two-pass invocation that makes the second config load-bearing.
- `packages/api/eslint.config.ts:21` — `files: ['src/**/*.ts']`; `:49` — the `src/**/*.test.ts` relax block.
- `.claude/knowledge-base/references/composio/eslint.config.mjs:25-42` — rule shape: named `paths` with a human-readable `message`.
- `.claude/knowledge-base/references/openai-node/eslint.config.mjs:36` and `.claude/knowledge-base/references/anthropic-sdk/eslint.config.mjs:36` — the scoped `files:` override exemption mechanism.
- `.claude/knowledge-base/references/graphrag/pyproject.toml:227` + `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_init_content.py:13` — the measured consequence of a `tests/*` exemption.
- `.claude/knowledge-base/references/stripe-node/.eslintrc.js:133-137` — five `no-restricted-*` rules enabled with **empty** deny-lists; the cargo-cult anti-shape this task must not reproduce.

#### Files to edit

```
eslint.config.ts — add no-restricted-imports on 'js-yaml' + scoped files: override for the facade
eslint.tests.config.ts — same rule (tests are NOT exempted, per ADR D4)
packages/api/eslint.config.ts — same rule; the api package has its own lint pass
CHANGELOG.md — [Unreleased] § Added entry describing the boundary
```

#### Deep file dependency analysis

- `eslint.config.ts` (50 LoC, `## Baseline Context` row) — a new rules entry in the block at `:25-37` and a new `files:`-scoped override block appended. The existing `*.test*.ts` relax block at `:40-49` is read but **not modified**; adding an `off` there is explicitly forbidden by ADR D4 and is the single most likely way a future "consistency tidy-up" reopens the hole.
- `eslint.tests.config.ts` (36 LoC) — a new rules entry in the `files: ['**/*.ts']` block. This config is non-type-checked by design; `no-restricted-imports` is a core rule requiring no type information, so it works there unchanged.
- `packages/api/eslint.config.ts` — same addition. `packages/api` has no `js-yaml` dependency today, so the rule is prophylactic: it prevents the second call site from being born in the package that owns the three ingest handlers.
- **Downstream:** every package's `lint` script. `pnpm -r lint` is the authoritative check; pre-existing violations elsewhere in the monorepo surface here for the first time (see `## Drawbacks & Risks` and Unresolved Question Q4).

#### Deep Dives

- **Rule shape.** `'no-restricted-imports': ['error', { paths: [{ name: 'js-yaml', message: '<reason + pointer to the facade>' }] }]`. The `message` is mandatory — a bare ban teaches nothing, and `.claude/knowledge-base/references/stripe-node/.eslintrc.js:133-137` shows what an options-free enablement produces: a rule that is on and restricts nothing.
- **Exemption shape.** A separate config object whose `files:` glob matches only the facade path, setting the rule to `'off'`. Central, enumerable, diff-visible — per ADR D4 and the openai-node/anthropic-sdk precedent. Inline `eslint-disable` for this rule is forbidden.
- **Ordering matters in flat config.** The exemption block must come **after** the block that installs the rule; flat-config later entries win for overlapping `files:`. Verified empirically in step 4 below rather than assumed.
- **`@types/js-yaml` is a type-only import specifier and is not banned** — it resolves from `js-yaml` in TS. The rule targets the runtime module name; if the type import trips it, the facade's exemption covers the only file that needs it.
- **Anti-vacuity for a lint rule.** A rule that is enabled but never fires proves nothing. Step 5 below temporarily adds a `js-yaml` import to a scratch file in each of the three lint scopes (src, tests, api-src) and confirms all three go red — then deletes them. Without this, the plan ships stripe-node's failure mode.
- **Edge case: the facade's own path in three configs.** The root config globs `packages/*/src/**`, so the exemption glob must be written to match from the repo root; `eslint.tests.config.ts` is invoked with the package as cwd, so its glob is package-relative. Both forms are verified by the step-5 mutation check rather than reasoned about.

#### Tasks

1. Add the rule + `message` to `eslint.config.ts`; append the scoped exemption block for the facade.
2. Add the same rule to `eslint.tests.config.ts` — **no** exemption block (nothing under `tests/**` may import `js-yaml`).
3. Add the same rule to `packages/api/eslint.config.ts` — **no** exemption block.
4. Run `pnpm -r lint` — confirm the facade does **not** error (exemption ordering is correct) and nothing else in the tree errors.
5. Mutation check: temporarily add `import 'js-yaml';` to one scratch file in each of the three scopes (`packages/core/src/`, `packages/core/tests/`, `packages/api/src/`); confirm all three produce an error; delete the scratch files.
6. Triage any pre-existing violation surfaced by step 4 — route through the facade if in scope, or log as pre-existing per the Integration Validation rules.
7. Append the `[Unreleased] § Added` CHANGELOG entry.
8. Commit atomically referencing `issue-128` and `T4.1`.

#### TDD

```
RED:     eslint_rejects_a_js_yaml_import_from_core_src() — with `import 'js-yaml';` added to a
         scratch file under packages/core/src/, `pnpm --filter @usetheo/rag lint` exits non-zero
         with the no-restricted-imports message. FAILS today (exit 0 — no such rule exists).
RED:     eslint_rejects_a_js_yaml_import_from_core_tests() — same scratch import under
         packages/core/tests/ produces a non-zero exit from the eslint.tests.config.ts pass.
         This is the assertion that closes the graphrag hole (ADR D4); it FAILS today.
RED:     eslint_rejects_a_js_yaml_import_from_api_src() — same under packages/api/src/.
         FAILS today.
RED:     eslint_permits_the_js_yaml_import_from_the_facade() — `pnpm -r lint` exits 0 with the
         facade importing js-yaml. This is the anti-over-blocking assertion; it FAILS if the
         exemption block is missing or mis-ordered in flat config.
GREEN:   Add the rule to the three configs plus the single scoped exemption block.
REFACTOR: None expected — configuration only.
VERIFY:  pnpm -r lint
```

The four REDs are executed as the step-5 mutation check and their outcome is recorded in the commit body. They are shell-observable assertions (`exit code != 0` plus the expected message on stderr), not prose.

#### Concurrency tests

(none — single-threaded)

Lint configuration; no runtime code path is added.

#### Acceptance Criteria

- [ ] `eslint.config.ts`, `eslint.tests.config.ts` and `packages/api/eslint.config.ts` each declare `no-restricted-imports` naming `js-yaml`
- [ ] Every declaration carries a non-empty human-readable `message` pointing at the facade (no empty deny-list, per the stripe-node anti-pattern)
- [ ] Exactly **one** exemption exists repo-wide, it is a scoped `files:` override, and it matches only the facade path
- [ ] `eslint.config.ts:40-49` (the `*.test*.ts` relax block) does **not** contain `no-restricted-imports`
- [ ] `eslint.tests.config.ts` contains **no** exemption block
- [ ] No `/* eslint-disable no-restricted-imports */` comment exists anywhere in the repository
- [ ] The four mutation checks were executed and their results recorded in the commit body — `git log -1 --format=%B` contains four lines matching `MUTATION:`
- [ ] `pnpm -r lint` exits 0 on the clean tree
- [ ] Pass: size — every changed file ≤ 500 lines, measured by `wc -l` over the paths listed by `git diff --name-only`

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm -r lint` zero warnings
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero type errors
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] All scratch files from the mutation check deleted (`git status --porcelain` clean)
- [ ] No file under `.github/` was modified

#### Wiring triad

- **Caller:** each package's `lint` script (`packages/core/package.json` `scripts.lint` runs both configs; `pnpm -r lint` from the root fans out), plus the repo's existing CI lint job.
- **Integration test:** the step-5 mutation check across all three lint scopes — the boundary is proven to fire in each scope, not assumed from the config text.
- **Runtime metric:** `(none — a lint rule has no runtime. Its observable is the CI lint exit code, and the recorded mutation check is the proof it is not vacuously enabled.)`

---

### T4.2 — Add a contract test asserting the facade is the sole `js-yaml` importer

#### Objective

Add `packages/core/tests/contract/yaml-import-boundary.contract.test.ts` that scans the repository's source and test files and fails if any file other than the facade imports `js-yaml`, and extend `packages/core/vitest.contract.config.ts` so the file is actually collected.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Adds one contract test in the house style and one glob to the vitest include list.

**Why it is necessary now.** ADR D6. The ban from T4.1 is a lint rule, and lint is skippable (`--no-verify`) and editable in the same PR that adds a violation. A property this load-bearing deserves an assertion that runs with the test suite. It runs last because it asserts the topology the previous tasks created — written before T3.1/T4.1 it would pass vacuously against a repo that has no facade to be sole about. `Blueprint §"Recommendations"` R5 names this the defense-in-depth item and the one to drop if the slice must shrink; it is retained because the config-collection gap found in `## Baseline Context` shows exactly how quietly a single mechanism can stop working.

#### Evidence

- `packages/core/vitest.contract.config.ts` — `include` lists `src/**/*.test.ts`, `scripts/**/*.test.ts`, `tests/unit/**/*.test.ts` and three eval globs; **`tests/contract/**` is absent**. Without the config edit the new test never runs (pre-flight path validation).
- `packages/mcp/tests/contract/dependency-integrity.contract.test.ts` (308 LoC) — the house template; `:10` documents the constraint it defends, and it carries the explicit anti-vacuity assertion `expect(block).not.toBeNull(); // an absent job must never satisfy this guard vacuously`.
- `packages/core/tests/` — contains `unit/`, `integration/`, `_helpers/`; **no `contract/` directory exists yet**, so the new directory starts empty (bounding the D6 blast-radius risk).
- `Blueprint §"Coverage Corner 1 — Integration Tests"` Q2 — theo-rag has a 20+ file `packages/*/tests/contract/*.contract.test.ts` convention; this is the idiomatic home.
- `.claude/knowledge-base/references/r2r/.pre-commit-config.yaml:16-23` — the same grep-based ban idea implemented as a git hook; rejected in ADR D6 because hooks are bypassable.

#### Files to edit

```
packages/core/tests/contract/yaml-import-boundary.contract.test.ts (NEW) — sole-importer assertion
packages/core/vitest.contract.config.ts — add 'tests/contract/**/*.test.ts' to include
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis

- `packages/core/tests/contract/yaml-import-boundary.contract.test.ts` (NEW) — reads the source tree from disk; imports no production symbol, so it adds no coupling. Linted by the `eslint.tests.config.ts` pass, which from T4.1 bans `js-yaml` there — the test therefore must never import `js-yaml` itself, only match on its name as a **string** in file contents.
- `packages/core/vitest.contract.config.ts` (`## Baseline Context` row) — one glob added to `include`. Downstream: the `test` script and every CI job invoking it. Blast radius is bounded because `tests/contract/` is created empty by this task.
- `CHANGELOG.md` — append-only under `[Unreleased]`.

#### Deep Dives

- **Scan scope.** All `*.ts` under `packages/*/src/`, `packages/*/tests/`, `packages/*/scripts/` and `packages/*/eval/`. Explicitly excluded: `node_modules/`, `dist/` (build output — `packages/core/dist/domain/wiki/okf-frontmatter.js:12` is a compiled artifact and would be a false positive), and `.claude/knowledge-base/references/` (third-party read-only study material, per `.claude/rules/public-copy.md § 1`).
- **Match pattern.** Import statements resolving to the module `js-yaml`: `from 'js-yaml'`, `require('js-yaml')`, and `import('js-yaml')`. Prose mentions must not match — `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:10` mentions `js-yaml` inside a docstring and is legitimately not an importer. The house template already solves the comments-vs-code problem by stripping comments before asserting; this test reuses that approach.
- **Anti-vacuity (mandatory, house discipline).** Assert the scanned file count is above a floor (`expect(files.length).toBeGreaterThan(50)`) **and** that the importer set is exactly the facade — `expect(importers).toEqual([facadePath])`, not `expect(importers.length).toBeLessThan(2)`. A glob that silently matches nothing must never satisfy the guard, which is precisely the failure the template's `not.toBeNull()` comment warns about.
- **Failure message.** On failure the test prints every offending `file:line` so the fix is immediate — the same courtesy the house template extends.
- **Invariant:** the facade path appears in exactly one place in this test, as a named constant, so moving the facade is a one-line change rather than a hunt.
- **Edge case: the test file itself.** It contains the literal string `js-yaml` in its patterns. The comment-stripping plus import-shape matching keeps it from matching itself; a self-match would be a vacuity of the inverse kind (always red).

#### Pseudo-code / Signatures

```pseudocode
const FACADE = 'packages/core/src/domain/yaml/safe-yaml.ts'

test 'the safe-yaml facade is the sole js-yaml importer':
  files = glob('packages/*/{src,tests,scripts,eval}/**/*.ts',
               ignore: ['**/node_modules/**', '**/dist/**'])
  expect(files.length).toBeGreaterThan(50)        -- an empty glob must never pass
  importers = []
  for f in files:
    body = stripComments(read(f))
    if body matches /(from\s+|require\(|import\()\s*['"]js-yaml['"]/:
      importers.push(relative(f))
  expect(importers).toEqual([FACADE])             -- exact set, not a count threshold

# Example failure output
#   unexpected js-yaml importer: packages/api/src/server/handlers/documents.ts:4
#   only packages/core/src/domain/yaml/safe-yaml.ts may import js-yaml (issue #128, ADR D3/D6)
```

#### Tasks

1. Create `packages/core/tests/contract/` and write the contract test — confirm RED (not collected: the include glob is missing, so the run reports zero matching tests).
2. Add `'tests/contract/**/*.test.ts'` to `packages/core/vitest.contract.config.ts` `include`; confirm the test is now collected and GREEN.
3. Mutation check: temporarily add `import 'js-yaml';` to `packages/api/src/server/handlers/documents.ts`; confirm the contract test goes RED and names that `file:line`; revert.
4. Mutation check (vacuity): temporarily narrow the glob to a non-matching pattern; confirm the file-count floor assertion goes RED; revert.
5. Verify the collected-test list before and after the config change to confirm no unintended file started running.
6. Append the `[Unreleased] § Added` CHANGELOG entry.
7. Commit atomically referencing `issue-128` and `T4.2`.

#### TDD

```
RED:     yaml_facade_is_the_sole_js_yaml_importer() — scans packages/*/{src,tests,scripts,eval}
         for js-yaml import forms and asserts the resulting set equals exactly
         ['packages/core/src/domain/yaml/safe-yaml.ts'].
         FAILS before implementation on two counts: the file is not collected by vitest
         (include glob missing), and once collected it must be proven RED-capable by the
         step-3 mutation (adding an importer to packages/api).
RED:     yaml_boundary_scan_is_not_vacuous() — asserts the scanned file count exceeds 50,
         so a glob that matches nothing cannot satisfy the guard. Proven RED by the step-4
         mutation (narrowing the glob). This mirrors the house discipline at
         packages/mcp/tests/contract/dependency-integrity.contract.test.ts.
GREEN:   Add the include glob so the test is collected; the assertions already hold against
         the topology T3.1 and T4.1 created.
REFACTOR: None expected.
VERIFY:  pnpm --filter @usetheo/rag test -- yaml-import-boundary
```

#### Concurrency tests

(none — single-threaded)

The test reads files and matches strings; no shared state, no async coordination beyond vitest's own file I/O.

#### Acceptance Criteria

- [ ] `packages/core/tests/contract/yaml-import-boundary.contract.test.ts` exists and is **collected** by `pnpm --filter @usetheo/rag test` (confirmed in the collected-test list)
- [ ] `packages/core/vitest.contract.config.ts` `include` contains `tests/contract/**/*.test.ts`
- [ ] The test asserts the importer set **equals** exactly the facade path (not a count threshold) — the source contains `toEqual([FACADE])` and contains no `toBeLessThan`
- [ ] The test asserts a scanned-file-count floor so an empty glob cannot pass vacuously — the source contains `expect(files.length).toBeGreaterThan(50)`
- [ ] The test excludes `node_modules/`, `dist/` and `.claude/knowledge-base/references/`
- [ ] The test does **not** import `js-yaml` (it would violate the T4.1 ban on `tests/**`)
- [ ] Both mutation checks (steps 3 and 4) were executed and recorded in the commit body — `git log -1 --format=%B` contains two lines matching `MUTATION:`
- [ ] The collected-test list gained exactly one file — the `vitest list` line count increases by exactly 1 across the config edit
- [ ] Pass: complexity — cyclomatic complexity ≤ 10 (one `for` over the scanned files, one regex test per file); verified by reading the file
- [ ] Pass: lint — `pnpm -r lint` zero warnings
- [ ] Pass: size — every changed file ≤ 500 lines, measured by `wc -l` over the paths listed by `git diff --name-only`

#### DoD

- [ ] All tasks completed and validated
- [ ] `pnpm -r test` green
- [ ] `pnpm -r typecheck` zero type errors
- [ ] `pnpm -r lint` zero lint warnings
- [ ] `CHANGELOG.md` `[Unreleased]` updated (Unbreakable Rule 6)
- [ ] All temporary mutation edits reverted (`git status --porcelain` clean)
- [ ] File-size budget respected

#### Wiring triad

- **Caller:** vitest via the extended `packages/core/vitest.contract.config.ts` `include`, invoked by `packages/core/package.json` `scripts.test` and by `pnpm -r test` in CI.
- **Integration test:** the step-3 mutation check — a real second importer added to a real production handler is proven to turn the suite red, which is the only evidence the guard works.
- **Runtime metric:** `(none — a repository-shape assertion has no runtime. Its observable is the CI test exit code plus the collected-test-list delta, both checked in the acceptance criteria.)`

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `js-yaml@4.2.0` sits inside the GHSA-52cp-r559-cp3m vulnerable range (issue #128, item 1) | T1.1 | Bump to 4.3.0, exact pin retained (ADR D1) |
| 2 | 4.3.0 is **not verified** drop-in; the blueprint refused to claim it (`Blueprint §"What could NOT be verified"` item 1) | T0.1 → T1.1 | Pre-bump 12-construct oracle captured under 4.2.0 and re-run after the bump; any diff halts the plan (ADR D2) |
| 3 | The existing schema guard at `okf-frontmatter.test.ts:36` is vacuous — passes with `schema:` deleted | T2.1 | Relabelled to state what it measures; replaced as the guard by two behavioral assertions (ADR D5) |
| 4 | A regression to `DEFAULT_SCHEMA` reintroduces the merge-key CVE vector (issue #128, item 2) | T2.1 | Merge-key-literal assertion through `parseOkfFrontmatter`, mutation-proven RED |
| 5 | A regression to `DEFAULT_SCHEMA` silently drops `okf.timestamp` (blueprint's unanticipated finding) | T2.1 | Date-coercion assertion on both `typeof` and value, mutation-proven RED |
| 6 | The unsafe schema is expressible: any caller may pass `DEFAULT_SCHEMA` or omit `schema:` (issue #128, item 3) | T3.1 | Facade whose signature omits the parameter entirely — unreachable by construction (ADR D3) |
| 7 | Nothing prevents a **second** `js-yaml` import from being added (the failure mode #128 actually describes) | T4.1 | `no-restricted-imports` in all three lint configs, one scoped exemption (ADR D4) |
| 8 | A test-directory exemption is where the corpus's only ban provably fails (graphrag `pyproject.toml:227` + `test_init_content.py:13`) | T4.1 | Ban added to `eslint.tests.config.ts`; **no** test carve-out; mutation-proven in the `tests/` scope (ADR D4) |
| 9 | Lint is skippable and its config editable in the same PR as a violation | T4.2 | Contract test asserting the sole-importer topology, running with the test suite (ADR D6) |
| 10 | `packages/core/vitest.contract.config.ts` does not collect `tests/contract/**` — a new contract test would silently never run | T4.2 | Include glob extended in the same task; collected-test-list delta verified |
| 11 | The exact pin means no lockfile refresh ever carries a fix (issue #128 framing) | T1.1 + ADR D1 | Pin deliberately retained (2/2 peer base rate) and moved deliberately; the bump is the mechanism, not a range loosen |
| 12 | Parsing safety is asserted in prose only (`okf-frontmatter.ts:8` doc comment) | T3.1 | The comment is rewritten to cite the facade + ban; the mechanism replaces the claim |
| 13 | The plan must not disturb the concurrent v9-M0 `/implement` run (`packages/**`, `.github/**`) | T1.1 pre-flight gate; every task's DoD | Hard gate on a clean `git status` for the shared manifest/lockfile; `.github/` untouched throughout |

**Coverage: 13/13 gaps covered (100%)**

## Dependencies

| Package | Ecosystem | Current | Target | Change | Rule 9 — why not hand-rolled / why this one | Rule 4 (already installed?) |
|---|---|---|---|---|---|---|
| `js-yaml` | npm (runtime, `@usetheo/rag`) | `4.2.0` (exact, `packages/core/package.json:168`) | `4.3.0` (exact) | **version bump only** | Node ships no stdlib YAML parser (parsimony rung 2). OKF frontmatter is YAML by specification on attacker-influenceable tenant input; hand-rolling a parser for a spec'd format on untrusted input is the named anti-pattern in `.claude/rules/parsimony-ladder.md § Anti-patterns` and Unbreakable Rule 9. `Blueprint §"Coverage Corner 4 — Techniques"` Q9 walked the full ladder and concluded **keep js-yaml**. | **Yes** — already a direct runtime dependency; this is a move, not an addition |
| `@types/js-yaml` | npm (dev, `@usetheo/rag`) | `^4.0.9` (`packages/core/package.json:181`) | `^4.0.9` | **none** | Caret range already admits any 4.x typing; touching it would be churn. | Yes — unchanged |

**No new dependency is added by this plan.** Parsimony rung 4 was walked explicitly and is recorded here because the answer is non-obvious: `yaml@2.9.0` (eemeli) **is** present in the tree, but only as a devDependency-transitive of vite and typescript-eslint (`node_modules/.pnpm/yaml@2.9.0`). Adopting it would promote a devDep-transitive into a **new direct runtime dependency** of the published `@usetheo/rag` — adding a dependency, not reusing one. `zod` is a genuine runtime dependency but validates; it does not parse. Rung 4 therefore fails on a technicality worth stating (`Blueprint §"Coverage Corner 4 — Techniques"` Q9).

**No CVE allowlist entry is requested.** `.claude/rules/deps-audit-allowlist.txt` stays empty; ADR D1 records why suppression was rejected in favor of the bump.

## Global Definition of Done

- [ ] All phases completed (Phase 0 → Phase 4 → Final Phase)
- [ ] All tests passing — `pnpm -r test` green
- [ ] Integration tests passing — `pnpm -r test:integration` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (≤ 500 lines per file, `.claude/rules/architecture.md`)
- [ ] `CHANGELOG.md` updated under `[Unreleased]` (Unbreakable Rule 6) — one entry per phase, written for the consumer
- [ ] Backward compatibility preserved — `parseOkfFrontmatter`'s exported signature and the `@usetheo/rag/pipeline` barrel are byte-identical; the three API handler call sites are unmodified
- [ ] `/deps-audit` reports no HIGH or CRITICAL advisory on `js-yaml`
- [ ] **The oracle snapshot was never regenerated to absorb a diff** — `git log -p -- packages/core/src/domain/wiki/fixtures/okf-parse-baseline.json` shows exactly one commit (T0.1). Regenerating a baseline to turn a regression green is the fabricated-evidence failure Unbreakable Rule 3 forbids.
- [ ] **Every mutation check was executed and recorded** — the two in T2.1, the four in T4.1, and the two in T4.2. A rule or test that was never observed failing is not proven to work (the stripe-node empty-deny-list lesson).
- [ ] **Exactly one `js-yaml` importer exists repo-wide**, and it is the facade — verified by the T4.2 contract test, not by a manual grep
- [ ] **Exactly one lint exemption exists repo-wide**, it is a scoped `files:` override, and no `eslint-disable no-restricted-imports` comment appears anywhere
- [ ] **No file under `.github/` was modified by any task** — `git diff --stat origin/develop -- .github/` is empty
- [ ] **Runtime-metric proof** — this plan declares justified `(none)` for every task's runtime-metric pillar (pure parse, config, and test artifacts). The mechanical substitutes are the CI-observable ones named per task: the oracle's 12-entry match, the lint exit code, the contract-test collected-file delta. Unresolved Question Q3 records the genuine observability gap on the fail-closed path as deliberately out of scope.
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` **and** the PR has been merged, move `.claude/knowledge-base/plans/issue-128-js-yaml-safe-schema-plan.md` to `.claude/knowledge-base/plans/completed/`. Never before the merge — the plan is the contract `/review` cites.
- [ ] Issue #128 closed with a comment linking the merged PR and quoting the two behavioral assertions

## Failure scenarios

This plan touches one external dependency: the **npm registry**, at install time in T1.1. It touches no HTTP client, database driver, queue, gRPC channel, or object store at runtime — `parseOkfFrontmatter` and the facade are pure in-process transformations.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| npm registry (install-time, T1.1) | `js-yaml@4.3.0` is unpublished / yanked / unreachable | Run the workspace install; observe a non-zero exit and `ERR_PNPM_NO_MATCHING_VERSION` | T1.1 halts. The pin stays at `4.2.0`, no partial lockfile is committed, and the advisory is escalated to the human with the registry error attached. **No allowlist entry is added as a workaround** (ADR D1) |
| npm registry (install-time, T1.1) | Install succeeds but resolves a transitively different `js-yaml` alongside 4.3.0 | `pnpm why js-yaml` after install | T1.1 halts if more than one version resolves; a duplicated parser means the oracle characterizes only one of them and the guarantee is void |
| `js-yaml@4.3.0` (behavioral) | 4.3.0 changes any of the 12 characterized OKF parse behaviors | Re-run `pnpm --filter @usetheo/rag test -- okf-parse-oracle` after the bump; the failing entry id is printed | T1.1 halts. The snapshot is **not** regenerated. A new issue is filed with the diff, and the plan pauses for a human decision on whether to accept the change or stay on 4.2.0 with a documented allowlist exception |
| Local git working tree (shared with the concurrent v9-M0 `/implement` run) | `packages/core/package.json` or `pnpm-lock.yaml` is dirty when T1.1 starts | `git status --porcelain` on those two paths, run as T1.1's first step | T1.1 refuses to run. Merging a dependency bump into another agent's live edit corrupts both changes; the task waits rather than racing |

Runtime failure scenarios are `(none)` by construction: the facade adds no I/O, and the parser's existing failure posture — fail-closed to `{ type: 'concept' }` with the original body preserved, never a throw (`okf-frontmatter.ts:39`, `:60-62`) — is an invariant this plan preserves rather than changes. T3.1's `safe_yaml_throws_on_malformed_input()` proves the facade propagates rather than swallows, keeping the failure policy at the boundary that owns it (`.claude/rules/error-handling.md § 2`).

## Final Phase: Integration Validation (MANDATORY)

> Runs after Phases 0-4 are complete. The plan is NOT done until this chain passes.

**Objective:** Prove the invariant holds end-to-end in a real workload — that a schema regression, a second importer, and a dependency behavior change each produce a red signal.

### Execution

```
pnpm -r test                      # unit + contract suites across all packages
pnpm -r test:integration          # document-ingest path exercising parseOkfFrontmatter
pnpm -r typecheck                 # zero type errors
pnpm -r lint                      # zero lint warnings, both eslint passes
pnpm --filter @usetheo/rag test:deps   # dependency integrity (dev-vs-prod linter)
pnpm --filter @usetheo/rag test:pack   # packaging smoke — the published tarball still resolves js-yaml
```

Failure-scenario pass (the `## Failure scenarios` rows are install-time and mutation-driven, so they are exercised as the recorded mutation checks rather than a separate chaos suite):

```
# Re-execute and record the full mutation matrix on the final tree:
#   1. delete `{ schema: JSON_SCHEMA }` from the facade  -> T2.1's two assertions + the T0.1 oracle go RED
#   2. add `import 'js-yaml'` to packages/api/src/...    -> T4.1 lint RED + T4.2 contract test RED
#   3. add `import 'js-yaml'` to packages/core/tests/... -> T4.1 tests-config lint RED
#   4. truncate the oracle snapshot to 2 entries         -> T0.1's length assertion RED
# Revert all four. `git status --porcelain` must be clean afterwards.
```

### Acceptance Criteria

- [ ] All test suites green (unit + contract + integration) — `pnpm -r test` exits 0 and `pnpm -r test:integration` exits 0
- [ ] Coverage ≥ 90% on changed files; the facade at 100% (critical path)
- [ ] Zero type errors — `pnpm -r typecheck` exits 0
- [ ] Zero lint warnings across **both** eslint passes in every package — `pnpm -r lint` exits 0
- [ ] `pnpm --filter @usetheo/rag test:pack` green — the published package still resolves `js-yaml@4.3.0`
- [ ] The four-step mutation matrix above was executed on the final tree, each step produced the expected RED, and all four were reverted; `git status --porcelain` prints nothing afterwards
- [ ] Failure scenarios green — every row of `## Failure scenarios` was either exercised (install-time rows, during T1.1) or is documented as a halt condition that did not fire
- [ ] `git status --porcelain` clean; no scratch or mutation file survives
- [ ] `git diff --stat origin/develop -- .github/` is empty

### If Validation Fails

1. Separate failures caused by this plan from pre-existing ones (compare against `origin/develop` on the same commands).
2. Fix every plan-caused failure before declaring the plan complete.
3. Re-run the full chain to confirm.
4. Pre-existing issues are logged in the PR description and do **not** block completion — with one exception: a pre-existing `js-yaml` import discovered by T4.1 in any package **is** in scope, because it is the exact defect this plan exists to close (Unresolved Question Q4).

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): The oracle's JSON import form does not compile in this package
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T0.1
- **Family:** Format
- **Scenario:** T0.1's `#### Pseudo-code` specifies `import baseline from './fixtures/okf-parse-baseline.json'`. Measured: `packages/core/package.json` declares `"type": "module"`, and `packages/core/tsconfig.contract.json` sets `"module": "nodenext"` + `"verbatimModuleSyntax": true`. Under `nodenext` in an ESM file, TypeScript requires a JSON import attribute (`with { type: 'json' }`); Node ESM requires the same at runtime. `resolveJsonModule: true` is present but does **not** waive the attribute. There are **zero** existing JSON imports under `packages/core/src` to copy the house form from.
- **Impact:** T0.1's DoD line `pnpm --filter @usetheo/rag typecheck` fails, blocking Phase 0 — the one task the plan says cannot be reordered. The implementer discovers this only after writing the fixture.
- **Suggested fix:** In T0.1 `#### Pseudo-code`, load the snapshot the way the house contract template already does — `JSON.parse(readFileSync(new URL('./fixtures/okf-parse-baseline.json', import.meta.url), 'utf8'))` — or, if a static import is preferred, write it as `import baseline from './fixtures/okf-parse-baseline.json' with { type: 'json' };`.

### EC-2 (auto-absorbed): T4.2's "RED = not collected" is vacuous — `passWithNoTests: true` makes it exit 0
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.2
- **Family:** State
- **Scenario:** T4.2 step 1 and its `#### TDD` block define the first RED as "not collected: the include glob is missing, so the run reports zero matching tests". Measured: `packages/core/vitest.contract.config.ts` sets `passWithNoTests: true`. A vitest run that collects nothing therefore exits **0**. The claimed RED is GREEN.
- **Impact:** The plan would record a mutation check that never fired — the exact vacuous-guard failure mode this whole slice exists to eliminate, reproduced inside the slice's own verification. It also silently weakens the Global DoD line "Every mutation check was executed and recorded".
- **Suggested fix:** Restate T4.2's first RED as a **collection** assertion, not an exit-code one: before the config edit, `pnpm --filter @usetheo/rag test -- --list` (or `vitest list`) must **not** contain `yaml-import-boundary.contract.test.ts`; after the edit it must. The plan already runs a collected-test-list diff at step 5 — promote it to be the RED.

### EC-3 (auto-absorbed): `packages/api/dogfood/**` evades both the lint ban and the contract test
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.1, T4.2
- **Family:** Boundary
- **Scenario:** Measured directory listing of `packages/api/` returns `src/ tests/ scripts/ eval/ dogfood/`. `packages/api`'s lint script is `eslint 'src/**/*.ts' … && eslint -c ../../eslint.tests.config.ts 'tests/**/*.ts' …` — `dogfood/`, `scripts/` and `eval/` are never passed to eslint, and `packages/api/eslint.config.ts:21` globs only `src/**/*.ts`. T4.2's scan glob is `packages/*/{src,tests,scripts,eval}/**/*.ts`, which recovers `scripts/` and `eval/` (defense-in-depth working as designed) but **not** `dogfood/`. `packages/api/dogfood/` is an active, growing surface per `.claude/rules/cycle-dogfood-run.md`.
- **Impact:** A `js-yaml` import added under `packages/api/dogfood/` is caught by **neither** mechanism, while the Global DoD asserts "Exactly one `js-yaml` importer exists repo-wide … verified by the T4.2 contract test". The single uncovered directory is the same shape as the graphrag `tests/*` hole ADR D4 was written to avoid.
- **Suggested fix:** Add `dogfood` to T4.2's scan set — `packages/*/{src,tests,scripts,eval,dogfood}/**/*.ts` — and record in T4.1's Deep Dives that `packages/api/{scripts,eval,dogfood}` are lint-unreachable by that package's script, so the contract test is their only guard.

### EC-4 (auto-absorbed): T4.2 depends on a `glob()` that does not exist in this package
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.2
- **Family:** Resource
- **Scenario:** T4.2's `#### Pseudo-code` calls `glob('packages/*/{src,tests,scripts,eval}/**/*.ts', …)`. Measured: `packages/core` declares **no** glob library in `devDependencies` (no `globby`, no `fast-glob`), and the plan's `## Dependencies` section states "No new dependency is added by this plan." The named house template, `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:13`, enumerates with `readdirSync`/`statSync` recursion and `readFileSync` — no glob dependency at all.
- **Impact:** At implement time the parsimony ladder gets walked ad hoc under pressure, and the likely outcome is a new devDependency that contradicts the plan's own `## Dependencies` table and re-opens `/deps-audit`.
- **Suggested fix:** Replace `glob(...)` in T4.2's pseudo-code with the house `readdirSync` recursion (copy the walker at `packages/mcp/tests/contract/dependency-integrity.contract.test.ts:89`), and state in `#### Deep Dives` that rung 2/4 of the parsimony ladder is already answered by `node:fs`.

