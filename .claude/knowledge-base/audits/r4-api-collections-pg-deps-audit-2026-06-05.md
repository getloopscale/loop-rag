# Deps Audit: r4-api-collections-pg

**Date:** 2026-06-05
**Mode:** plan-bound (`r4-api-collections-pg`, plan v1.1)
**Verdict:** **PASS_WITH_CAVEATS**
**Hard caps triggered:** `auditor_unavailable_osv-scanner` (cap 89, NOT FAIL)

## Summary

- Ecosystems detected: npm (monorepo: root + 2 workspaces)
- Tooling: `pnpm audit` RAN ✓ · `osv-scanner` NOT INSTALLED (same gap as rc.9 audit)
- Total deps audited: full pnpm-lock.yaml workspace tree
- Plan introduces 3 new entries in `packages/api/package.json` (per T1.1):
  - `dependencies`: `drizzle-orm ^0.45.0`, `pg ^8.13.0`
  - `devDependencies`: `@types/pg ^8.11.0`
- All 3 versions are **identical to `packages/rag/package.json`** — pnpm workspace dedup means zero net new resolutions in `pnpm-lock.yaml`. Effectively a metadata-only change for the api package.
- Vulnerabilities: **0 CRITICAL · 0 HIGH · 1 MODERATE · 0 LOW** — same single finding as rc.9 audit (esbuild transitive via drizzle-kit in packages/rag, pre-existing, out of THIS slice's scope).

## Plan validation

### Existing — reuse as-is (already in packages/api)

| Package | Version | Why |
|---|---|---|
| `@hono/node-server`, `hono`, `@hono/zod-openapi`, `zod`, `@paralleldrive/cuid2` | (existing) | Reused per rc.9 |
| `@usetheo/rag` | `workspace:*` | Schema import via `/vectorstore` subpath (per EC-4 must verify/add) |

### New — added by T1.1 (per ADR D10)

| Package | Version | Ecosystem | Rule 9 evaluation | Audit clean? |
|---|---|---|---|---|
| `drizzle-orm` (NEW dep) | `^0.45.0` | npm | Same version as packages/rag (provado em 5+ slices R1.x); alternativas rejeitadas: (a) newer version — drift risk; (b) postgres.js — new library YAGNI; (c) workspace re-export from rag — violates lib statelessness | ✓ (no advisory) |
| `pg` (NEW dep) | `^8.13.0` | npm | Same as packages/rag; alternativas: (a) `pg-promise` — adds heavy ORM-like layer; (b) `postgres` (postgres.js) — adopts new lib | ✓ |
| `@types/pg` (NEW devDep) | `^8.11.0` | npm | Same as packages/rag (verified in this audit); zero advisories on @types/* packages historically | ✓ |

All 3 versions verified identical to packages/rag values (`jq` query confirmed).

## Vulnerabilities (sorted by severity)

### 1. GHSA-67mh-4wv8-2f99 — MODERATE — `esbuild <=0.24.2` (PRE-EXISTING, NOT introduced)

- Same finding as `r4-api-collections-pg`'s sibling rc.9 audit (`.claude/knowledge-base/audits/dogfood-run-deps-audit-2026-06-05.md`)
- Path: `packages__rag>drizzle-kit>@esbuild-kit/esm-loader>@esbuild-kit/core-utils>esbuild@0.18.20`
- Affects `packages/rag` (transitively via drizzle-kit devDep), NOT `packages/api`
- **Slice attribution: PRE-EXISTING** — this slice does NOT introduce or modify the esbuild path. Tracking in backlog for separate `chore(deps)` slice that bumps drizzle-kit.
- Verdict impact on this plan: **None** (golden rule § 2 caps verdicts based on "declared dep" in plan; esbuild is not declared).

## Auditor coverage

| Tool | Status | Reason |
|---|---|---|
| `pnpm audit` | RAN ✓ | Native against `pnpm-lock.yaml` + npm Advisory DB |
| `osv-scanner` | NOT AVAILABLE | Binary not installed (same as rc.9). Cross-check against OSV DB skipped. |
| `npm audit` | NOT APPLICABLE | pnpm-only repo (no `package-lock.json`) |

## Hard caps audit

| # | Check | Result |
|---|---|---|
| 1 | `deps-audit-golden-rule.md` exists | ✓ |
| 2 | `deps-audit-allowlist.txt` parses | ✓ (absent = no allowlist active, OK) |
| 3 | No declared dep has CRITICAL or HIGH CVE | ✓ |
| 4 | Plan `## Objective` section enumerates new deps | ✓ (lines 37 of plan list drizzle-orm + pg + @types/pg) |

## Soft caps audit

| Trigger | Fired? | Cap |
|---|---|---|
| `auditor_unavailable_osv-scanner` | YES | 89 |
| Any LOW CVE | NO | n/a |
| Outdated MAJOR | NO (not scanned) | n/a |

Soft cap fired → final cap **89** → verdict **PASS_WITH_CAVEATS** (same cap as rc.9 audit, same root cause).

## Recommended next steps

1. **Proceed to `/plan-confidence`** — verdict PASS_WITH_CAVEATS is within the SHIPPABLE_WITH_CAVEATS band (≥ 70) for plan-confidence; this audit does NOT block the chain.
2. Install `osv-scanner` in CI for cross-ecosystem cross-check (independent of this slice, tracking in backlog).
3. The pre-existing esbuild advisory remains tracked as a separate `chore(deps): bump drizzle-kit transitive esbuild to >=0.25.0` slice; **OUT OF SCOPE** for r4-api-collections-pg.

## What this audit did NOT change

- Zero files modified (read-only by contract)
- No allowlist entries added
- No manifest patched
- pnpm-lock.yaml untouched (T1.1 will update it during /implement)
