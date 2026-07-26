# Deps Audit: v9-m0-published-package-integrity

**Date:** 2026-07-25
**Mode:** plan-bound:`v9-m0-published-package-integrity`
**Plan:** `.claude/knowledge-base/plans/v9-m0-published-package-integrity-plan.md` (v1.1)
**Verdict:** **PASS_WITH_CAVEATS** (plan-confidence cap 89)
**Hard caps triggered:** _(none)_
**Soft findings (stable identifiers):** `plan_dep_major_outdated_unpinned` (typescript), transitive-HIGH-under-declared-dep (postcss ← vitest)

## Summary

- Ecosystems detected: **npm** only (`package.json` + `pnpm-lock.yaml`). No `pyproject.toml`, `Cargo.toml` or `go.mod`.
- Total packages audited: **751 direct+transitive** (osv-scanner reported 753 lockfile entries).
- Vulnerabilities repo-wide: **0 CRITICAL, 11 HIGH, 6 MODERATE, 0 LOW** — both scanners agree on the count and the set.
- Plan-declared deps with a **direct** CVE: **0**.
- Plan-declared deps with a **transitive** CVE: **1** (`vitest → vite → postcss`).
- Outdated among plan-declared deps: **1 MAJOR** (`typescript`), 4 patch/minor.
- Allowlist: `.claude/rules/deps-audit-allowlist.txt` is **empty** — 0 active, 0 expired. No finding below is downgraded.
- Auditor coverage: `osv-scanner@1.9.2` **ran**; `pnpm audit` (GitHub Advisory data) **ran**; both cross-checked. `pip-audit` / `cargo audit` / `govulncheck` **N/A** — no manifests for those ecosystems.

## Plan validation

The plan introduces **no new package**. Every row of its `## Dependencies` table is either a reuse of an already-installed tool or a **relocation** of an existing declaration between manifest blocks — the deliberate outcome of `.claude/rules/parsimony-ladder.md` rung 4, recorded in ADR D7.

| Plan dep | Declared version | Section | Manifest match | Audit clean? | Rule 9 column? | Verdict |
|---|---|---|---|---|---|---|
| `typescript` | `^5.4.0` | Existing (reused) | yes — installed 5.9.3 in `packages/core` devDeps | yes (no CVE) | yes — "parser required; hand-rolling is the canonical Rule 9 violation" | **CAVEAT** — outdated MAJOR (see below) |
| `tsx` | `^4.19.0` | Existing (reused) | yes — installed 4.22.4 | yes | yes — "already installed; a second runner would be a redundant dep" | OK |
| `vitest` | `^4.0.0` | Existing (reused) | yes — installed 4.1.8 | **transitive HIGH** (postcss) | yes — "project standard test runner" | **CAVEAT** |
| `@usetheo/rag` | `workspace:*` | Moved devDeps → deps of `packages/sdk` | yes — workspace package | n/a (first-party) | yes — "value/type-imported sibling belongs in dependencies per corpus" | OK |
| `@usetheo/rag` | `workspace:*` | Removed from `packages/mcp` devDeps | yes | n/a | yes | OK |
| `openai` | `^6.41.0` | Moved optionalDeps → peerDeps + `peerDependenciesMeta.optional` in `packages/core` | yes — installed 6.42.0 | **yes — zero CVEs** | yes — "relocation to the block the 238-manifest census shows the ecosystem uses" | OK |
| `@types/hast` | `^3.0.4` | Moved devDeps → deps of `packages/core` (EC-2) | yes — installed 3.0.4 | yes | yes — "hand-writing the types would be a Rule 9 violation" | OK |
| `@types/mdast` | `^4.0.4` | Moved devDeps → deps of `packages/core` (EC-2) | yes — installed | yes | yes | OK |
| `@types/papaparse` | `^5.3.0` | Moved devDeps → deps of `packages/core` (EC-2) | yes — installed | yes | yes | OK |
| `pnpm` | `10.34.4` | Existing (tooling, pinned in root `packageManager`) | yes | yes | yes — "hand-rolling the workspace→semver rewrite is rejected in D6" | OK |

Structural checks against `deps-audit-golden-rule.md § 3` hard caps:

| # | Check | Result |
|---|---|---|
| 1 | `deps-audit-golden-rule.md` exists and parses | **PASS** |
| 2 | `deps-audit-allowlist.txt` parses without syntax errors | **PASS** (empty, header-only) |
| 3 | No plan-declared dep has an unallowlisted CRITICAL or HIGH CVE | **PASS** — 0 direct hits |
| 4 | Plan `## Dependencies` section present and complete | **PASS** — section present, every version pinned, Rule 9 column populated on every row |

`plan_missing_dependencies_section`, `plan_dep_version_unset` and `plan_new_dep_no_rule9_evaluation` do **not** fire.

## Findings that affect this plan

### CAVEAT-1 — `typescript` outdated by a MAJOR, no ADR pinning the 5.x line

- **Declared:** `^5.4.0` · **Installed:** `5.9.3` · **Latest:** `7.0.2`
- **Severity:** no CVE — this is an *outdated MAJOR without ADR* finding.
- **Cap:** `PASS_WITH_CAVEATS` (89) · identifier `plan_dep_major_outdated_unpinned`
- **Assessment:** the `^5.4.0` range deliberately keeps the repo on TypeScript 5.x, but nothing in `.claude/knowledge-base/adrs/` records that as a decision, so the golden rule treats it as drift rather than intent. It does **not** block this plan: T0.1's linter uses the compiler API's import-walk surface, which is stable across 5.x.
- **Diff suggestion:** OMITTED — a TypeScript 5 → 7 bump is a repo-wide breaking change and is far outside M0's mandate (`ROADMAP-v9.md § Restrições rígidas` — one milestone, one risk dimension). The honest resolution is an ADR pinning the 5.x line, not a bump inside this milestone.

### CAVEAT-2 — transitive HIGH in the test-runner chain: `postcss` under `vitest`

- **Path:** `packages__api > vitest > vite > postcss@8.5.15`
- **Advisory:** `GHSA-r28c-9q8g-f849` — PostCSS: Path Traversal in previous-source-map auto-loading. CVSS **7.5 (HIGH)**. Fixed in **>= 8.5.18**.
- **Cap:** soft warning, `PASS_WITH_CAVEATS` (89) per this skill's Step 4.4 (transitive CVE rooted at a declared dep).
- **Assessment:** reachable only through the dev-time test runner; it is not in any published package's runtime graph, and this plan's changes neither introduce nor deepen the path. Resolvable by a lockfile refresh rather than a manifest edit.
- **Diff suggestion:** no manifest change needed — `vitest` already permits a patched `vite`/`postcss`. Refresh with `pnpm update postcss --recursive` (or a plain `pnpm install` against a refreshed lockfile) and re-run this audit.

## Findings NOT attributable to this plan (repo-wide, pre-existing)

Reported in full per anti-pattern 3 (never silently ignore) and Unbreakable Rule 3. **None** of these packages is declared by the plan, and none is introduced, upgraded or made more reachable by it. They are recorded here as a carry-forward, not as an M0 blocker.

| Severity | Package | Installed | Advisory | Fixed in | Path root |
|---|---|---|---|---|---|
| HIGH (7.5) | `js-yaml` | 4.2.0 | `GHSA-52cp-r559-cp3m` | >= 4.3.0 | `packages/core > js-yaml` — **a direct runtime dependency** |
| HIGH (7.0) | `sharp` | 0.34.5 | `GHSA-f88m-g3jw-g9cj` | >= 0.35.0 | `packages/core > @huggingface/transformers > sharp` |
| HIGH (7.5) | `fast-uri` | 3.1.2 | `GHSA-4c8g-83qw-93j6`, `GHSA-v2hh-gcrm-f6hx` | >= 3.1.4 | `packages/mcp,api > @modelcontextprotocol/sdk > ajv > fast-uri` |
| HIGH (7.7 / 7.5) | `brace-expansion` | 1.1.15, 2.1.1, 5.0.6 | `GHSA-3jxr-9vmj-r5cp`, `GHSA-mh99-v99m-4gvg` | >= 1.1.16 / >= 2.1.2 / >= 5.0.8 | via `eslint`, `googleapis` |
| MODERATE (6.5 / 6.1 / 4.8) | `hono` | 4.12.25 | `GHSA-hvrm-45r6-mjfj`, `GHSA-w62v-xxxg-mg59`, `GHSA-xgm2-5f3f-mvvc` | >= 4.12.27 | `packages/api > hono` — **a direct runtime dependency** |
| MODERATE (5.9) | `@hono/node-server` | 1.19.14 | `GHSA-frvp-7c67-39w9` | >= 2.0.5 (MAJOR) | `packages/api > @hono/node-server` |
| MODERATE (5.3) | `protobufjs` | 7.6.3 | `GHSA-j3f2-48v5-ccww` | >= 7.6.5 | `packages/core > @huggingface/transformers > onnxruntime-web` |
| MODERATE (5.3) | `tar` | 7.5.20 | `GHSA-r292-9mhp-454m` | >= 7.5.21 | `packages/api > tar` |

Two of these deserve escalation independently of M0 and are surfaced to the human rather than filed autonomously (mass action, > 5 findings):

1. **`js-yaml@4.2.0` (HIGH, direct runtime dep of `packages/core`)** — the version is **exactly pinned** (`"js-yaml": "4.2.0"`, not a caret range), so no lockfile refresh will move it; it needs a deliberate bump to `>= 4.3.0`. It is used by the OKF frontmatter parser, i.e. it parses attacker-influenceable document content.
2. **`hono` + `@hono/node-server` (MODERATE, direct runtime deps of the public API)** — `@hono/node-server`'s fix is a MAJOR (1.x → 2.x), so it carries migration cost and should be scoped as its own slice.

Neither belongs in M0: `ROADMAP-v9.md § Restrições rígidas` forbids a milestone from carrying two unrelated risk dimensions, and both are orthogonal to packaging integrity.

## Recommended next steps

1. **Proceed to `/plan-confidence`** — no hard cap fired; the plan's declared dependency surface is clean.
2. Refresh the lockfile for CAVEAT-2 (`pnpm update postcss --recursive`) — no manifest edit required.
3. Open a separate slice for the two escalations above (`js-yaml` bump; `hono`/`@hono/node-server` upgrade). **Not** M0 scope.
4. Consider an ADR pinning the TypeScript 5.x line so CAVEAT-1 stops re-firing as unexplained drift on every audit.

## Reproduction

```bash
osv-scanner --lockfile=pnpm-lock.yaml --format=json     # 753 packages, 17 vulnerability rows
pnpm audit --json                                        # 15 advisories: 11 high, 6 moderate, 0 critical
pnpm -r outdated --format json                           # 24 outdated entries, 5 among plan-declared deps
```

Every advisory ID, version and fixed-version above is quoted verbatim from those three JSON outputs — no memory-based citation (anti-patterns 4 and 8).
