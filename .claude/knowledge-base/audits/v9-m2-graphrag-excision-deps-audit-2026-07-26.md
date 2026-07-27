# Deps Audit: v9-m2-graphrag-excision

**Date:** 2026-07-26
**Mode:** plan-bound:`v9-m2-graphrag-excision`
**Plan:** `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md` (v1.1)
**Verdict:** `PASS_WITH_CAVEATS` (cap 89)
**Hard caps triggered:** none

## Summary

- **Ecosystems detected:** npm only (`pnpm-lock.yaml`, 4 workspace packages). No `pyproject.toml`, `Cargo.toml` or `go.mod` in the audit surface.
- **Total deps audited:** 753 packages in the lockfile (751 reported by `pnpm audit`; 753 by `osv-scanner` — the two-package delta is workspace-root entries osv counts and pnpm does not).
- **Vulnerabilities found:** 0 CRITICAL, 9 HIGH, 6 MODERATE, 0 LOW (`pnpm audit` metadata); `osv-scanner` independently reports 15 unique package/advisory pairs over the same package set.
- **Outdated:** 23 packages, of which **2 MAJOR on deps this plan declares** (`zod`, `@hono/zod-openapi`).
- **Allowlist hits:** 0 active, 0 expired — `.claude/rules/deps-audit-allowlist.txt` contains no entries.
- **Auditor coverage:** `pnpm audit` **ran**; `osv-scanner` **ran** (exit 1 = findings present, not a failure); `npm audit` **SKIPPED** — `ENOLOCK`, the repo uses a pnpm lockfile and has no `package-lock.json`, which is expected and not a coverage gap because `pnpm audit` covers the same GitHub Advisory dataset for this lockfile format. Both scanners were cross-checked per anti-pattern 6 and **agree on every package**.

**The decisive fact for this plan:** it declares **no new dependency** and **removes four** (`graphology`, `graphology-communities-louvain`, `seedrandom`, `@types/seedrandom`). Its CVE surface can only shrink. Every finding below is **pre-existing and inherited**, not introduced here.

## Vulnerabilities (sorted by severity)

None of the 15 findings sits on a dependency this plan **declares**. All are transitive, and the paths root at packages the plan does not name. Reported in full per anti-pattern 3 (never silently ignore).

### HIGH — none on a declared dep

| Advisory | Package @ version | Fixed in | Path root | Relation to this plan |
|---|---|---|---|---|
| `CVE-2026-13149` / `GHSA-3jxr-9vmj-r5cp` | `brace-expansion@1.1.15`, `@5.0.6` | `>=1.1.16` / `>=5.0.7` | `eslint`, `eslint-plugin-import` (devDeps) | Untouched. Lint-time only, no runtime presence in any published artifact. |
| `CVE-2026-14257` / `GHSA-mh99-v99m-4gvg` | `brace-expansion@1.1.15`, `@2.1.2`, `@5.0.6` | `>=5.0.8` | same | Untouched. |
| `CVE-2026-16221` / `GHSA-4c8g-83qw-93j6` | `fast-uri@3.1.2` | `>=3.1.4` | `@modelcontextprotocol/sdk > ajv` | Untouched. `packages/mcp`'s tool schemas are edited by T1.1 but the SDK version is not. |
| `CVE-2026-13676` / `GHSA-v2hh-gcrm-f6hx` | `fast-uri@3.1.2` | `>=3.1.3` | same | Untouched. |
| `GHSA-r28c-9q8g-f849` | `postcss@8.5.15` | `>=8.5.18` | `vitest > vite > postcss` | **Transitive under a dep this plan declares** (`vitest`, devDependency). Soft warning per § Step 4.4 — cap 89, no runtime presence in the shipped artifact. Identical to the caveat recorded in the v9-M1 audit. |
| `GHSA-f88m-g3jw-g9cj` | `sharp@0.34.5` | `>=0.35.0` | `@huggingface/transformers > sharp` | **Worth naming explicitly:** `@huggingface/transformers` is the optional dependency behind `createLocalReranker()`. ADR **D5 deliberately keeps `domain/rerankers`**, so this HIGH is inherited by that keep-decision rather than removed. It is `optionalDependencies` and unreachable unless an operator sets `LOOPKNOWLEDGE_RERANKER=local`. Not introduced here; flagged so D5's cost is stated, not hidden. |

### MODERATE — none on a declared dep

| Advisory | Package @ version | Fixed in | Path root |
|---|---|---|---|
| `CVE-2026-59897` / `GHSA-hvrm-45r6-mjfj` | `hono@4.12.25` | `>=4.12.27` | `packages/api > hono` (direct) |
| `CVE-2026-59896` / `GHSA-w62v-xxxg-mg59` | `hono@4.12.25` | `>=4.12.27` | same |
| `CVE-2026-59895` / `GHSA-xgm2-5f3f-mvvc` | `hono@4.12.25` | `>=4.12.27` | same |
| `GHSA-frvp-7c67-39w9` | `@hono/node-server@1.19.14` | `>=2.0.5` | `packages/api` (direct) |
| `CVE-2026-59877` / `GHSA-j3f2-48v5-ccww` | `protobufjs@7.6.3` | `>=7.6.5` | `@huggingface/transformers > onnxruntime-web` |
| `GHSA-r292-9mhp-454m` | `tar@7.5.20` | `>=7.5.21` | `packages/api > tar` (direct) |

`hono` and `@hono/node-server` are the framework under `@hono/zod-openapi`, which the plan **does** declare. They are peer/sibling packages rather than rows in the plan's table, and the plan changes neither. The `@hono/node-server` fix crosses a **major** (1.x → 2.x) — the same boundary v9-M1's audit deliberately scoped out. Bumping it inside a deletion milestone would smuggle a second risk dimension into a slice that `ROADMAP-v9.md § Restrições rígidas` forbids from carrying one.

## Outdated (non-vulnerable)

Two of the plan's four declared deps are on an outdated MAJOR with no pinning ADR. Both trigger `outdated_major_npm` (cap 89).

### npm: `zod` 3.25.76 → 4.4.3 (MAJOR)

- **Diff suggestion:** OMITTED for MAJOR — zod 4 is a breaking rewrite of the error-customization API.
- **Directly relevant to this plan (EC-4).** The plan's T1.1 step 0(b) must determine which create-param key the **installed** zod honors for an invalid *enum value*. This audit confirms the installed version is **3.25.76**, not 4.x — so T1.1 resolves the question against zod 3's semantics (`errorMap` / `invalid_type_error`, where `message` support is version-dependent), and the eventual zod 4 upgrade will need to revisit `REMOVED_STRATEGY_MESSAGE`. Recording the mechanism in T1.1's Deep Dives, as the plan requires, is what makes that future migration cheap.
- **Recommendation:** do NOT bump inside this milestone. A validator major under a milestone whose headline behavior is a validation rejection would make any failure ambiguous between the excision and the upgrade.

### npm: `@hono/zod-openapi` 0.18.4 → 1.5.1 (MAJOR)

- **Diff suggestion:** OMITTED for MAJOR — the 0.x → 1.x boundary changes `createRoute` typing and pairs with the `hono` / `@hono/node-server` major.
- **Relevance:** T1.1 edits three `createRoute` definitions (`retrievals.ts:134`, `answers.ts:150`, `answers-stream.ts:93`). The edits are enum-literal narrowings inside existing defs and are unaffected by the pending major.
- **Recommendation:** do NOT bump inside this milestone; it belongs with the coordinated `hono` / `@hono/node-server` upgrade.

Other MAJOR-outdated packages (`@types/node`, `eslint`, `typescript`, `pg-boss`, `js-yaml`, `globby`, `ipaddr.js`, `@paralleldrive/cuid2`, `@huggingface/transformers`) are not declared by this plan and are inherited debt.

### Declared deps that are current or patch-only

| Package | Current | Latest | Delta |
|---|---|---|---|
| `pg` | 8.21.0 | 8.22.0 | PATCH — no action |
| `vitest` | 4.1.8 | 4.1.10 | PATCH — no action |

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `zod` `^3.25.0` | Existing | yes — `packages/core/package.json:178`, `packages/api/package.json:50` | yes (no CVE on zod at any version in the lockfile) | n/a (existing) | **OK, caveat** — outdated MAJOR, no ADR |
| `@hono/zod-openapi` `^0.18.0` | Existing | yes — `packages/api/package.json:31` | yes (no CVE on the package itself) | n/a | **OK, caveat** — outdated MAJOR, no ADR |
| `pg` `^8.13.0` | Existing | yes — `packages/core/package.json:169`, `packages/api/package.json:41` | yes | n/a | OK |
| `vitest` `^4.0.0` | Existing | yes — `packages/core/package.json:192`, `packages/api/package.json:64` | transitive HIGH (`postcss`) — soft warning | n/a | **OK, caveat** — dev-only, no runtime presence |
| `node:child_process` / stdlib | — | n/a | n/a | n/a | not applicable to this plan |
| (New deps) | New | **(none)** — the parsimony ladder stops at rung 1 | n/a | n/a | OK — no new dep to evaluate |
| `graphology` `^0.26.0` | Removed | yes — `packages/core/package.json:166` | no CVE at this version | n/a | OK to remove |
| `graphology-communities-louvain` `^2.0.2` | Removed | yes — `packages/core/package.json:167` | no CVE at this version | n/a | OK to remove |
| `seedrandom` `^3.0.5` | Removed | yes — `packages/core/package.json:174` | no CVE at this version | n/a | OK to remove |
| `@types/seedrandom` `^3.0.8` | Removed | yes — `packages/core/package.json:184` | no CVE (types-only) | n/a | OK to remove |

Every declared version resolves in the manifest at the line the plan cites. The `## Dependencies` section is present, every row carries a pinned version and a Rule 9 column, and the `### New` row correctly declares `(none)` with its ladder rationale — so none of the four `INVALID_PLAN_DEPS` triggers fires.

**Removal-specific check (the graphrag failure mode).** None of the four removed packages is a declared dependency of any *other* workspace package, and none appears as a direct dependency in any importer other than `packages/core`. Their removal therefore cannot orphan a sibling. The plan's T3.2 already asserts manifest + lockfile + import-graph independently, and EC-5 corrected its lockfile assertion so it can actually fail.

## Verdict rationale

Per `.claude/rules/deps-audit-golden-rule.md` § 2 (smallest cap wins):

- No CRITICAL or HIGH CVE on a **declared** dependency → hard cap #3 does **not** fire; `FAIL_INSECURE` is not reached.
- No MEDIUM CVE on a declared dependency → `FAIL_MEDIUM` is not reached.
- `outdated_major_npm` fires twice (`zod`, `@hono/zod-openapi`) → cap **89**.
- The transitive HIGH under the declared `vitest` (`postcss`) is a soft warning per the skill's Step 4.4 → cap **89**.
- Plan `## Dependencies` section present and complete → `INVALID_PLAN_DEPS` does **not** fire.

Smallest cap = **89** → **`PASS_WITH_CAVEATS`**. This does **not** block `/plan-confidence`.

## Recommended next steps

1. **Do not apply any bump inside this milestone.** Both MAJOR caveats (`zod`, `@hono/zod-openapi`) cross a breaking boundary, and `ROADMAP-v9.md § Restrições rígidas` forbids a milestone carrying a second, unrelated risk dimension. The excision's own DoD is unaffected by either version.
2. **Carry the zod-3 fact into T1.1.** The installed validator is `3.25.76`; T1.1 step 0(b) resolves the enum-message mechanism against **that** version and records it, per EC-4.
3. **State the `sharp` HIGH alongside ADR D5.** D5 keeps `domain/rerankers`, which keeps `@huggingface/transformers` and therefore the `sharp` advisory. It is optional, unreachable at the default `LOOPKNOWLEDGE_RERANKER` setting, and pre-existing — but a keep-decision that inherits a HIGH should say so rather than let the audit be the only place it appears.
4. **Proceed to `/plan-confidence`.** Verdict 89 clears the gate.

## Cross-references

- Golden rule: `.claude/rules/deps-audit-golden-rule.md`
- Allowlist: `.claude/rules/deps-audit-allowlist.txt` (empty — no exemption is in force)
- Plan: `.claude/knowledge-base/plans/v9-m2-graphrag-excision-plan.md` § Dependencies
- Edge-case review that shaped T3.2's assertions: `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-plan-edge-cases-2026-07-26.md` (EC-5)
- Prior audit with the same inherited findings: `.claude/knowledge-base/audits/v9-m1-fail-fast-sem-postgres-deps-audit-2026-07-26.md`
- Unbreakable Rule 9 — both scanners are external tools; no CVE detection is reimplemented here.
