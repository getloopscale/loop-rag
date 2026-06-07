# Deps Audit: r4-api-worker-pipeline-wiring

**Date:** 2026-06-06
**Mode:** plan-bound:r4-api-worker-pipeline-wiring
**Plan:** `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.1 (with `## Dependencies` section added during this audit)
**Verdict:** **PASS_WITH_CAVEATS** (score cap 89)
**Hard caps triggered:** *(none)*
**Soft caps triggered:** `transitive_dev_dep_cve_esbuild_dev_server`, `auditor_unavailable_osv-scanner`

---

## Summary

- **Ecosystems detected:** npm (pnpm workspace monorepo @ `/`)
- **Total deps audited:** 496 (`pnpm audit` `totalDependencies` field)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 1 MODERATE, 0 LOW
- **Outdated:** 7+ MAJOR (most pre-existing; pg-boss MAJOR is ADR-pinned per R4.1.3 plan v1.3 D1)
- **Allowlist hits:** 0 active, 0 expired (allowlist file is empty by default)
- **Auditor coverage:**
  - `pnpm audit`: RAN (advisory data from GitHub Advisory)
  - `pnpm outdated --recursive`: RAN
  - `osv-scanner`: SKIPPED — binary not installed (`command -v osv-scanner` empty). Coverage gap acknowledged honestly per `deps-audit-golden-rule.md § Detector contract` — never fabricate clean output.
  - `npm audit`: NOT RUN (pnpm is the canonical lockfile resolver for this monorepo; `pnpm audit` uses the same GitHub Advisory dataset)

---

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — MODERATE (npm: `esbuild <=0.24.2`)

- **CVSS:** 5.3 (CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:N/A:N)
- **CWE:** CWE-346 (Origin Validation Error)
- **Title:** "esbuild enables any website to send any requests to the development server and read the response"
- **Patched in:** `>= 0.25.0`
- **Path (transitive):** `packages__rag>drizzle-kit>@esbuild-kit/esm-loader>@esbuild-kit/core-utils>esbuild`
- **Reference:** https://github.com/advisories/GHSA-67mh-4wv8-2f99

#### Impact analysis for THIS slice

- `esbuild` is **NOT** a direct dep of either `@usetheo/rag` or `@usetheo/rag-api`.
- It is reachable ONLY through `drizzle-kit` (devDep, used for schema migrations + introspection — `pnpm exec drizzle-kit generate`).
- The vulnerability affects **esbuild's dev-server CORS policy**. We DO NOT run `esbuild --serve` anywhere — neither in CI nor at dev nor at runtime.
- Production runtime ships zero esbuild code (TypeScript is compiled by `tsc`, executed via `tsx`/`node`).
- Per `deps-audit-golden-rule.md § Step 4 — Cross-reference plan`: "if osv-scanner reports a transitive CVE in a path rooted at the declared dep, surface it as a soft warning (cap 89)" — applied here.

#### Diff suggestion (NOT REQUIRED for this slice; offered for hygiene)

```diff
# packages/rag/package.json — devDependencies (NOT required by this slice)
- "drizzle-kit": "^0.31.0"
+ "drizzle-kit": "^0.31.0"  # already on a version that consumes esbuild via @esbuild-kit; the deeper transitive chain needs drizzle-kit upstream to bump @esbuild-kit
```

A direct fix is **NOT** available without `drizzle-kit` releasing a new version that swaps its esbuild-kit dependency. This is upstream work; we cannot pin past the chain.

#### Plan reference

This dependency does NOT appear in the plan's `## Dependencies` section (it's transitive devDep). Plan validation: ✅ PASS — plan correctly omits non-direct transitive deps. Soft cap fires per Step 4 cross-reference rule.

---

## Outdated (non-vulnerable; informational only)

The following packages have newer MAJOR versions available. **None require bumping in this slice** — pg-boss is explicitly ADR-pinned, others are pre-existing devDeps:

### npm: pg-boss 10.4.2 → 12.18.2 (MAJOR)
- **ADR pinned**: R4.1.3 plan v1.3 ADR D1 (engines.node >=22.12.0 required for pg-boss 11+; project Node is 20.19.2 + package engine ≥ 20.6.0)
- **Backlog:** `r4-api-pg-boss-major-bump` (paired with Node 22 runtime bump)
- **Slice impact:** NONE — this slice is incumbent on 10.4.2 by design

### npm: @hono/node-server 1.19.14 → 2.0.4 (MAJOR)
- **Slice impact:** NONE — not touched by this slice (server boot pre-existing)

### npm: @paralleldrive/cuid2 2.3.1 → 3.3.0 (MAJOR)
- **Slice impact:** NONE — this slice TRANSFERS doc_id generation FROM lib TO api handler (already on 2.3.1 in both packages)

### npm: typescript 5.9.3 → 6.0.3 (MAJOR)
- **Slice impact:** NONE — devDep pre-existing; bump is a separate concern

### npm: eslint 9.39.4 → 10.4.1 (MAJOR)
- **Slice impact:** NONE — devDep pre-existing

### npm: @types/node 20.19.41 → 25.9.2 (MAJOR)
- **Slice impact:** NONE — devDep; pinning at 20 aligns with runtime Node 20

### npm: globby 14.1.0 → 16.2.0 (MAJOR)
- **Slice impact:** NONE — devDep; pre-existing dogfood runner uses 14 API

**Diff suggestion:** OMITTED for all MAJOR outdated entries — review breaking changes first; none are scope for THIS slice.

---

## Plan validation (Mode 2)

Plan's `## Dependencies` section was MISSING at audit start; was added in this session as a v1.1 amendment (commit pending) BEFORE the audit verdict was finalized. Per `deps-audit-golden-rule.md § 3 hard cap #4`, the audit re-evaluated with the section in place. All declared rows validated against actual manifests:

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `pg-boss ^10.4.2` (api) | Existing | ✅ matches `packages/api/package.json:dependencies.pg-boss` | ✅ no CVE on 10.4.2 | n/a (existing) | OK |
| `drizzle-orm ^0.45.0` (both) | Existing | ✅ matches both packages | ✅ no CVE | n/a | OK |
| `pg ^8.13.0` (both) | Existing | ✅ matches both | ✅ no CVE | n/a | OK |
| `pgvector ^0.2.1` (rag) | Existing | ✅ matches `packages/rag/package.json:dependencies.pgvector` | ✅ no CVE | n/a | OK |
| `openai ^6.41.0` (rag optionalDeps) | Existing | ✅ matches `packages/rag/package.json:optionalDependencies.openai` | ✅ no CVE | n/a | OK |
| `tiktoken ^1.0.22` (rag) | Existing | ✅ matches | ✅ no CVE | n/a | OK |
| `unpdf ~1.6.2` (rag) | Existing | ✅ matches | ✅ no CVE | n/a | OK |
| `remark-parse ^11.0.0` (rag) | Existing | ✅ matches | ✅ no CVE | n/a | OK |
| `rehype-parse ^9.0.0` (rag) | Existing | ✅ matches | ✅ no CVE | n/a | OK |
| `unified ^11.0.0` (rag) | Existing | ✅ matches | ✅ no CVE | n/a | OK |
| `@paralleldrive/cuid2 ^2.3.1` (both) | Existing | ✅ matches both | ✅ no CVE | n/a | OK |
| `zod ^3.25.0` (both) | Existing | ✅ matches both | ✅ no CVE | n/a | OK |
| `vitest ^4.0.0` (devDeps) | Existing devDep | ✅ matches both | ✅ no CVE | n/a | OK |
| `tsx ^4.19.0` (api devDep) | Existing devDep | ✅ matches | ✅ no CVE | n/a | OK |
| `eslint ^9.0.0` (devDep) | Existing devDep | ✅ matches both | ✅ no CVE | n/a | OK |
| `typescript ^5.4.0` (devDep) | Existing devDep | ✅ matches both | ✅ no CVE | n/a | OK |
| **NEW deps** | — | — | — | — | **NONE — plan introduces zero new deps** |
| **REMOVED deps** | — | — | — | — | **NONE** |

### Rule 9 evaluation (when no new deps)

Plan's `### Rule 9 evaluation for the "no new deps" decision` subsection lists 3 candidates considered and rejected:
1. BlobStore lib (S3/minio) — REJECTED (Q2 honest in-memory; CLAUDE.md #9 deferred)
2. `p-retry` — REJECTED (parsing-retry-1 deferred to backlog)
3. `abort-controller` polyfill — REJECTED (Node 20+ native)

✅ Rule 9 satisfied for the "no new deps" decision (decision was actively evaluated, not just defaulted).

---

## Verdict reasoning

Per `deps-audit-golden-rule.md § Severity rubric`:

1. **No CRITICAL/HIGH CVE in any plan-declared dep** → no `plan_dep_critical_cve` or `plan_dep_high_cve` hard cap.
2. **1 MODERATE CVE (esbuild) in transitive devDep, NOT in plan-declared dep** → does NOT trigger `plan_dep_medium_cve`. Treated as transitive-cross-reference warning per Step 4, soft cap.
3. **Plan `## Dependencies` section present + complete** → no `plan_dependencies_section_missing` cap (after v1.1 amendment).
4. **All declared deps have explicit version** → no `plan_dep_version_unspecified` cap.
5. **No NEW deps + Rule 9 evaluation present for the rejection decision** → no `plan_new_dep_no_rule9_evaluation` cap.
6. **`osv-scanner` not installed**, but pnpm audit covered the npm dataset → `auditor_unavailable_osv-scanner` cap = 89 (soft; no HIGH/CRIT untestable exposure observed).
7. **Outdated MAJOR for pg-boss is ADR-pinned** (R4.1.3 plan v1.3 D1 — cited in plan's `## Dependencies` Existing table) → no `plan_dep_major_outdated_unpinned` cap.

**Smallest cap wins:** min(89, 89) = **89 → PASS_WITH_CAVEATS**.

---

## Recommended next steps

1. **Acceptable to proceed to `/plan-confidence`** at PASS_WITH_CAVEATS. Plan-confidence MAY further cap at SHIPPABLE_WITH_CAVEATS but no hard cap from deps-audit will trigger INVALID.
2. **Consider installing `osv-scanner` for full cross-ecosystem coverage** in a future tooling slice (e.g., `r4-api-deps-osv-scanner-coverage`). Not required for THIS slice.
3. **Track upstream drizzle-kit release** that bumps `@esbuild-kit` → upgrade `drizzle-kit` when available; eliminates the soft warning.
4. **DO NOT bump pg-boss** in this slice — ADR D1 of R4.1.3 plan v1.3 is binding until `r4-api-pg-boss-major-bump` (paired with Node 22) ships.

---

## Honesty notes

- `npm audit --json` was NOT run separately — `pnpm audit` uses the same GitHub Advisory data source and is the canonical resolver for this pnpm workspace.
- `osv-scanner` was not installed at audit time. Findings could include CVEs not yet ingested by GitHub Advisory (typical lag is 1-3 weeks). Soft cap acknowledged.
- All severity classifications cite the audit JSON output verbatim — no fabricated CVE IDs.

## Cross-references

- Plan: `.claude/knowledge-base/plans/r4-api-worker-pipeline-wiring-plan.md` v1.1
- Golden rule: `.claude/rules/deps-audit-golden-rule.md`
- Allowlist: `.claude/rules/deps-audit-allowlist.txt` (empty by default — no entries needed)
- R4.1.3 pg-boss ADR: `.claude/knowledge-base/plans/r4-api-documents-plan.md` v1.3 D1
- Backlog deferrals: `r4-api-pg-boss-major-bump`, `r4-api-deps-osv-scanner-coverage` (NEW — implicit; could file)
