# Deps Audit: r1-2-chunkers

**Date:** 2026-06-03
**Mode:** plan-bound:r1-2-chunkers
**Verdict:** **FAIL_MEDIUM** (cap 70 on `/plan-confidence`)
**Hard caps triggered:** `plan_dep_medium_cve` (pre-existing, inherited from R0.x/R1.1 — NOT introduced by R1.2)

## Summary

- **Ecosystems detected:** npm (1)
- **Total deps audited:** 503 (prod 113, dev 368, optional 130, peer 0)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, **4 MEDIUM**, 0 LOW
- **Outdated:** 6 MAJOR (no introduction by R1.2; pre-existing dev/optional tooling)
- **Allowlist hits:** 0 active, 0 expired
- **Auditor coverage:** `npm audit` ran clean, `npm outdated` ran clean, **`osv-scanner` SKIPPED — binary not installed** (informational only; no HIGH/CRIT untestable since npm audit covers the npm ecosystem authoritatively for GHSA data)

## R1.2 plan-introduced changes (focus of this audit)

| Action | Package | Version | Audit status | Rule 9? | Verdict |
|---|---|---|---|---|---|
| **NEW** | `tiktoken` | `^1.0.22` | ✅ Clean — verified on registry; MIT; zero npm deps (WASM bundled inline); latest version matches declared | ✅ 4 alternatives evaluated + snapshots: js-tiktoken (DEFER edge fallback), @chonkiejs/core (DEFER pre-1.0), llamaindex (REJECT framework-scale), langchain via @langchain/textsplitters (REJECT 24 transitive). Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/{56cb6a49bcb9407c,c8466afcd752b348,d920178f3a20cddf,daf5a89069532a58}.md` | **PASS** |
| **REMOVED** | `remark` | `^15.0.1` (R1.1 added) | n/a — removal action | n/a | **PASS** |
| **REMOVED** | `rehype` | `^13.0.2` (R1.1 added) | n/a — removal action | n/a | **PASS** |

**R1.2-specific verdict (changes only): PASS** — no new CVEs introduced; Rule 9 honored.

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — MEDIUM (npm: esbuild ≤ 0.24.2)

- **Title:** esbuild enables any website to send any requests to the development server and read the response (CWE-346)
- **CVSS:** 5.3 (AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:N/A:N)
- **Affected range:** `esbuild <= 0.24.2`
- **Path:** `esbuild` → `@esbuild-kit/core-utils` → `@esbuild-kit/esm-loader` → `drizzle-kit` (devDependency `^0.31.0`)
- **Fix available:** npm reports `drizzle-kit@0.18.1` (npm metadata anomaly — current local is 0.31.0; the genuine remediation is bumping `drizzle-kit` to a version that ditched `@esbuild-kit/esm-loader` in favor of `tsx`. Verify on drizzle-kit's recent changelog before applying.)
- **Plan reference (Mode 2):** `drizzle-kit` is in **Existing — unchanged by R1.2**. R1.1 plan also carried this debt. Not introduced by R1.2.

The same source CVE manifests as 4 separate npm-audit rows:

| # | Package (audit row) | Direct? | Source via |
|---|---|---|---|
| 1 | `esbuild` | false | (root advisory) |
| 2 | `@esbuild-kit/core-utils` | false | → esbuild |
| 3 | `@esbuild-kit/esm-loader` | false | → @esbuild-kit/core-utils |
| 4 | `drizzle-kit` | **true (devDep)** | → @esbuild-kit/esm-loader |

All 4 trace to the same upstream esbuild dev-server CWE-346. Severity stays at MEDIUM (CVSS 5.3) — the impact surface is the dev server during local migrations, not production runtime. drizzle-kit is `devDependencies`, not `dependencies` — production install does NOT pull the affected esbuild path. Operational risk is low in CI/prod, real in local dev when running drizzle migrations behind a network proxy.

## Outdated (non-vulnerable)

All 6 outdated entries are PRE-EXISTING and NOT introduced by R1.2:

| Package | Current | Latest | Delta | Classification | R1.2 impact |
|---|---|---|---|---|---|
| `zod` | 3.25.76 | 4.4.3 | MAJOR | ADR-pinned in R0.1 D10 (`~3.25`) | none |
| `@types/node` | 20.x | 25.x | MAJOR | dev type-only; Node 20 LTS still supported | none |
| `eslint` | 9.x | 10.x | MAJOR | dev tooling | none |
| `typescript` | 5.9.3 | 6.0.3 | MAJOR | dev tooling | none |
| `openai` | 4.104.0 | 6.41.0 | MAJOR | `optionalDependencies` | none |
| `@paralleldrive/cuid2` | 2.3.1 | 3.3.0 | MAJOR | R0.1 D2 + D10 pin | none |

**Diff suggestions for MAJOR bumps OMITTED** per skill anti-pattern #7 — review breaking changes first. R1.2 should NOT attempt MAJOR bumps; out-of-scope. Separate `/to-plan dep-upgrade-zod-4` (or similar) when undertaken.

## Plan validation (Mode 2)

Cross-reference of every declared dep in R1.2 plan's `## Dependencies` section against manifest + audit + Rule 9:

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `unified` | Existing | ^11.0.0 ✅ | ✅ | n/a | OK |
| `remark-parse` | Existing | ^11.0.0 ✅ | ✅ | n/a | OK |
| `rehype-parse` | Existing | ^9.0.0 ✅ | ✅ | n/a | OK |
| `unpdf` | Existing | ~1.6.2 ✅ | ✅ | n/a | OK |
| `zod` | Existing | ~3.25 ✅ (3.25.76) | ✅ (outdated MAJOR but ADR-pinned R0.1 D10) | n/a | OK |
| `pg` / `drizzle-orm` / `pgvector` | Existing | varies ✅ | ✅ (`drizzle-orm` clean; `drizzle-kit` devDep carries 4 MEDIUM) | n/a | **CAVEAT (devDep-only impact)** |
| `tiktoken` | NEW | n/a (to add at ^1.0.22) | ✅ — registry-confirmed; zero CVE | ✅ — 4 alternatives evaluated + snapshots | OK |
| `remark` | REMOVED | ^15.0.1 currently → drop | n/a | n/a | OK |
| `rehype` | REMOVED | ^13.0.2 currently → drop | n/a | n/a | OK |

## Verdict rationale

**FAIL_MEDIUM** per `deps-audit-golden-rule.md § Severity rubric` because GHSA-67mh-4wv8-2f99 is a MEDIUM CVE present in a declared dep (`drizzle-kit` devDependency) at the audited version. The golden rule does not distinguish "introduced by current plan" from "pre-existing inherited" — the audit posture of the merged plan is what counts.

**Inheritance honesty:** R1.2 itself introduces no new CVE. The 4 MEDIUM rows are upstream debt that R1.1 also carried. Refusing R1.2 plan-confidence over inherited debt would be over-strict; admitting it without addressing would dodge accountability. Recommended path: **allowlist with sunset ≤ 90 days**, with explicit pointer to remediation track (drizzle-kit version bump in separate plan).

## Recommended next steps

1. **Option A (Recommended) — Add allowlist entry** for the inherited debt, with sunset ≤ 90 days (golden rule maximum for MEDIUM):

   Append to `.claude/rules/deps-audit-allowlist.txt`:
   ```
   npm|drizzle-kit|^0.31.0|GHSA-67mh-4wv8-2f99|esbuild dev-server CWE-346 in devDep transitive chain (@esbuild-kit/esm-loader); affects local migration dev only, not prod runtime; remediation tracked in separate slice "drizzle-kit-upgrade" deferred to post-R1.2|2026-09-01
   ```

   The allowlist downgrades MEDIUM → LOW per golden rule, bumping verdict to PASS_WITH_CAVEATS (cap 89). Then `/plan-confidence` is unblocked.

2. **Option B — Address now via separate drizzle-kit upgrade** (out-of-scope for R1.2; would expand R1.2 PR scope beyond chunkers contract).

3. **Option C — Install `osv-scanner`** locally for redundancy with npm audit (not load-bearing here since npm audit covered npm authoritatively).

4. **Re-run `/deps-audit r1-2-chunkers`** after applying Option A or B to confirm verdict ≥ PASS_WITH_CAVEATS.

5. **Proceed with `/plan-confidence r1-2-chunkers`** — with current FAIL_MEDIUM verdict, plan-confidence will cap at 70 (SHIPPABLE_WITH_CAVEATS). With Option A applied, plan-confidence cap rises to 89 (still SHIPPABLE_WITH_CAVEATS band).

## Auditor coverage gaps

- **`osv-scanner` not installed** — Skipped. Stable identifier `auditor_unavailable_osv-scanner` reported but does NOT cap because:
  - npm ecosystem already covered authoritatively by `npm audit` (GHSA data)
  - No HIGH/CRITICAL findings exist that osv-scanner could uniquely surface (npm-audit baseline shows 0 HIGH, 0 CRIT)
  - Per golden rule §"Auditor unavailable, ecosystem present" the cap kicks in WHEN HIGH/CRIT untestable; not applicable here

## Audit trail

- npm audit JSON snapshot: extracted to `/tmp/r1-2-npm-audit.json` (ephemeral; reproducible via `npm audit --json`)
- npm outdated JSON: reproducible via `npm outdated --json`
- tiktoken registry verification: `npm view tiktoken@1.0.22` → MIT, zero deps, version 1.0.22 confirmed
- All 5 R1.2 Rule 9 candidate snapshots commit-tracked: `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/*.md`
