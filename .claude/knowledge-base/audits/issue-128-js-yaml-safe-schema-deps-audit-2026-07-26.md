# Deps Audit: issue-128-js-yaml-safe-schema

**Date:** 2026-07-26
**Mode:** plan-bound:`issue-128-js-yaml-safe-schema`
**Verdict:** `PASS_WITH_CAVEATS`
**Plan-confidence cap:** 89
**Hard caps triggered:** (none)
**Soft findings:** `outdated_major_npm` (js-yaml 4.3.0 target vs 5.2.2 latest — ADR D1 does not evaluate the major)

## Summary

- **Ecosystems detected:** npm only (pnpm workspace; `pnpm-lock.yaml` + root `package.json`). No `pyproject.toml`, `Cargo.toml`, or `go.mod` anywhere outside `node_modules/`.
- **Total packages audited:** 753 (from `pnpm-lock.yaml`)
- **Plan-declared deps audited:** 2 (`js-yaml`, `@types/js-yaml`)
- **Vulnerabilities in plan-declared deps at their TARGET versions:** 0
- **Vulnerabilities repo-wide (all packages, pre-existing):** 17 findings — 8 HIGH, 9 MODERATE
- **Allowlist hits:** 0 active, 0 expired (`.claude/rules/deps-audit-allowlist.txt` present, parses, 0 non-comment entries)
- **Auditor coverage:**
  - `osv-scanner` 1.9.2 — **ran** against `pnpm-lock.yaml` (exit 1 = findings present, not a tool failure)
  - OSV.dev query API — **ran** for per-version confirmation of `js-yaml` 4.2.0 and 4.3.0
  - npm registry (`npm view`) — **ran** for existence / deprecation / latest-major checks
  - `npm audit` — **NOT run.** Deliberate: this is a pnpm workspace with no `package-lock.json`, and generating one would mutate the working tree while a concurrent `/implement` run (v9-M0) holds `packages/`. `osv-scanner` + the OSV API cover the same GitHub-Advisory data for the two plan-declared packages; both independently returned the target advisory, so the cross-check anti-pattern (#6) is satisfied without the npm-side tool.

## Hard-cap checks (golden rule § 3)

| # | Check | Result |
|---|---|---|
| 1 | `.claude/rules/deps-audit-golden-rule.md` exists and parses | PASS |
| 2 | `.claude/rules/deps-audit-allowlist.txt` parses without syntax errors | PASS (0 entries) |
| 3 | No plan-declared dep has CRITICAL/HIGH CVE (unallowlisted) at its declared version | PASS — see § Plan validation |
| 4 | Plan `## Dependencies` section present and complete | PASS — 2 rows, both versions pinned, Rule 9 and Rule 4 columns non-empty |

## Vulnerabilities — plan-declared deps

### GHSA-52cp-r559-cp3m (CVE-2026-59869) — HIGH — npm: `js-yaml@4.2.0`

- **Summary (verbatim from OSV):** "js-yaml: YAML merge-key chains can force quadratic CPU consumption"
- **Affected:** `>=4.0.0 <4.3.0`
- **Fixed in:** `4.3.0`
- **Path:** `packages/core` (direct runtime dependency) → `js-yaml@4.2.0`
- **Status against the plan:** this is the advisory the plan exists to close. The plan's declared **target** is `4.3.0`.
- **Measured confirmation of the fix:**
  - OSV.dev query for `js-yaml@4.3.0` (npm) → **0 vulnerabilities**
  - OSV.dev query for `js-yaml@4.2.0` (npm) → exactly 1, this advisory
- **Diff suggestion** (for T1.1 — do NOT apply from this skill):
  ```diff
  - "js-yaml": "4.2.0"
  + "js-yaml": "4.3.0"
  ```

### `@types/js-yaml@4.0.9` — no findings

Resolved version `4.0.9`; `^4.0.9` is also the latest published version. Zero advisories in the osv-scanner pass. The plan leaves it unchanged — correct, and no caveat attaches.

## Registry pre-flight (resolves plan `## Failure scenarios` row 1 by measurement)

The plan's `## Failure scenarios` contemplates `js-yaml@4.3.0` being "unpublished / yanked / unreachable" as a T1.1 halt condition. Measured today:

| Check | Result |
|---|---|
| `js-yaml@4.3.0` exists on the npm registry | **YES** — published; `dist.tarball` resolves to `https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.0.tgz` |
| `js-yaml@4.3.0` is deprecated | **NO** — no `deprecated` field on the manifest |
| Published 4.x line | `4.0.0, 4.1.0, 4.1.1, 4.2.0, 4.3.0` — 4.3.0 is the newest 4.x |
| Distinct `js-yaml` versions currently in `pnpm-lock.yaml` | **exactly one** (`4.2.0`). The other lockfile hit is `@types/js-yaml@4.0.9`, a different package. |

That last row also confirms T1.1's `pnpm why js-yaml` gate ("exactly one resolved version") is realistic rather than a guaranteed false halt.

## Outdated (non-vulnerable)

### npm: `js-yaml` 4.3.0 (plan target) → 5.2.2 (latest) — MAJOR

- **Finding id:** `outdated_major_npm`
- **Cap:** `PASS_WITH_CAVEATS` (89)
- **Why it fires:** the golden rule § 2 caps an outdated MAJOR at 89 unless an ADR pins the major deliberately. The plan **has** an ADR on the version decision — D1, "Bump 4.2.0 → 4.3.0 rather than allowlist the advisory" — but its three enumerated alternatives are (i) allowlist with sunset, (ii) loosen the pin to `^4.2.0`, (iii) do nothing. **None of them is "move to js-yaml 5.x."** The major was not evaluated because neither the blueprint nor the plan observed that a 5.x line exists; the advisory's own "patched in 4.3.0" wording is the only version signal either document used.
- **Diff suggestion:** **OMITTED** for a MAJOR — review breaking changes first (anti-pattern 7). Specifically, a 5.x move would need to confirm `JSON_SCHEMA` still exists and still carries the same semantics, which is load-bearing for ADR D3's facade.
- **Recommended plan change (one sentence, no re-scoping):** add a fourth alternative to ADR D1 — "(iv) move to `js-yaml@5.x` — deferred: the advisory is fully remediated at 4.3.0, and a major move would re-open the schema-constant contract the facade in D3 depends on, which is a larger slice than issue #128 scopes." That converts a silent omission into a deliberate, recorded decision and clears the caveat.
- **Note:** this does **not** block. `PASS_WITH_CAVEATS` is above the `/plan-confidence` gate.

## Repo-wide findings NOT declared by this plan

Reported for honesty (anti-pattern 3 — never silently ignore), but they do **not** set this plan-bound verdict: none of them appears in the plan's `## Dependencies` table, and none is reachable from the code paths issue #128 touches.

| Advisory | Severity | Package | Notes |
|---|---|---|---|
| GHSA-3jxr-9vmj-r5cp (CVE-2026-13149) | HIGH | `brace-expansion@1.1.15, 2.1.1, 5.0.6` | transitive; 3 resolved copies |
| GHSA-mh99-v99m-4gvg (CVE-2026-14257) | HIGH | `brace-expansion@1.1.15, 2.1.1, 5.0.6` | transitive; 3 resolved copies |
| GHSA-4c8g-83qw-93j6 (CVE-2026-13676) | HIGH | `fast-uri@3.1.2` | transitive |
| GHSA-v2hh-gcrm-f6hx (CVE-2026-16221) | HIGH | `fast-uri@3.1.2` | transitive |
| GHSA-r28c-9q8g-f849 | HIGH | `postcss@8.5.15` | transitive |
| GHSA-f88m-g3jw-g9cj | HIGH | `sharp@0.34.5` | direct or transitive — not triaged here |
| GHSA-hvrm-45r6-mjfj / -w62v-xxxg-mg59 / -xgm2-5f3f-mvvc | MODERATE ×3 | `hono@4.12.25` | API framework — direct dep of `packages/api` |
| GHSA-frvp-7c67-39w9 | MODERATE | `@hono/node-server@1.19.14` | direct dep of `packages/api` |
| GHSA-j3f2-48v5-ccww (CVE-2026-59877) | MODERATE | `protobufjs@7.6.3` | transitive |
| GHSA-r292-9mhp-454m | MODERATE | `tar@7.5.20` | transitive |

**Recommendation:** these 6 HIGH advisories across 5 packages predate this plan and are a separate remediation slice. They should be filed as one consolidated dependency-hygiene issue rather than absorbed into issue #128 — folding them in would violate the plan's own scope discipline and would collide with the concurrent v9-M0 run that currently owns `packages/`. Filing was **not** performed automatically: it is a >5-item bulk action, which the issue-filing contract requires confirming with the human first.

## Plan validation (Mode 2)

| Plan dep | Section | Declared current | Declared target | Manifest match | Audit clean at target? | Rule 9 OK? | Rule 4 OK? | Verdict |
|---|---|---|---|---|---|---|---|---|
| `js-yaml` | Existing (bump) | `4.2.0` exact, `packages/core/package.json:168` | `4.3.0` exact | **yes** — manifest reads `"js-yaml": "4.2.0"` | **yes** — OSV reports 0 vulns for 4.3.0 | **yes** — parsimony rung 2 walked (no stdlib YAML in Node), rung 4 walked explicitly (`yaml@2.9.0` is devDep-transitive only; promoting it would add a new direct runtime dep) | **yes** — already a direct runtime dependency; this is a move, not an addition | OK (caveat: major 5.2.2 unevaluated) |
| `@types/js-yaml` | Existing (unchanged) | `^4.0.9`, `packages/core/package.json:181` | `^4.0.9` | **yes** | **yes** — 0 advisories | n/a — no change | yes | OK |

**No new dependency is introduced by this plan**, and no allowlist entry is requested. `.claude/rules/deps-audit-allowlist.txt` stays empty, which matches ADR D1's decision to remediate rather than suppress.

## Recommended next steps

1. **Optional, clears the only caveat:** add alternative (iv) to ADR D1 recording why `js-yaml@5.x` is out of scope (one sentence — see § Outdated above). Nothing else in the plan changes.
2. Proceed to `/plan-confidence` — verdict `PASS_WITH_CAVEATS` (cap 89) does not block it.
3. Apply the `4.2.0 → 4.3.0` diff during **T1.1 only**, after that task's pre-flight gate confirms `packages/core/package.json` and `pnpm-lock.yaml` are clean. This skill did not and must not apply it.
4. Separately: confirm with the human whether to file the consolidated repo-wide dependency-hygiene issue covering the 6 pre-existing HIGH advisories.
