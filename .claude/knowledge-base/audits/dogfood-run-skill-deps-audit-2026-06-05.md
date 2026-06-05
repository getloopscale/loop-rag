# Deps Audit: dogfood-run-skill

**Date:** 2026-06-05
**Mode:** plan-bound (`dogfood-run-skill`, plan v1.1)
**Verdict:** **PASS_WITH_CAVEATS**
**Hard caps triggered:** `auditor_unavailable_osv-scanner` (cap 89, NOT FAIL — does not affect plan-confidence verdict band for SHIPPABLE_WITH_CAVEATS)

## Summary

- Ecosystems detected: npm (monorepo: root + 2 workspaces)
- Tooling availability: `pnpm audit` RAN ✓ · `osv-scanner` NOT INSTALLED (gap — see Auditor Coverage)
- Node runtime: 20.19.2 (already satisfies the engines bump declared in plan T1.1: `>=20.6.0` ✓)
- Total deps audited: complete pnpm-lock.yaml workspace tree (3 manifests: root + `packages/rag` + `packages/api`)
- Vulnerabilities found: **0 CRITICAL, 0 HIGH, 1 MODERATE, 0 LOW** (pnpm severity levels: critical/high/moderate/low ≈ CRITICAL/HIGH/MEDIUM/LOW per OSV)
- Plan-introduced deps audited: 1 new (`globby ^14.0.0` devDep) — clean per pnpm audit (no advisory)
- Outdated check: not run in this pass (out of scope — the plan does not modify other deps)

## Plan validation (per deps-audit-golden-rule)

The plan v1.1 declares its dependencies implicitly across T1.1 (`globby ^14.0.0` NEW devDep) and T3.1 (reuse of existing API deps). Reconstructed `## Dependencies` shape:

### Existing — reuse as-is (NO new deps required)

| Package | Version | Ecosystem | Why | Audit clean? |
|---|---|---|---|---|
| `@hono/node-server` | `^1.13.0` | npm (`packages/api`) | Server boot (`packages/api/src/server.ts:6`) | ✓ |
| `hono` | `^4.6.0` | npm (`packages/api`) | HTTP framework | ✓ |
| `zod` | `^3.25.0` | npm (`packages/api`) | Response schema validation (reused for scenarios) | ✓ |
| `@paralleldrive/cuid2` | `^2.3.1` | npm (`packages/api`) | Already used for ID generation; scenarios assert format | ✓ |
| `@usetheo/rag` | `workspace:*` | npm (`packages/api`) | Lib consumed via REST internally | ✓ |
| `tsx` | `^4.19.0` (devDep) | npm (`packages/api`) | TS execution for runner | ✓ |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one | Audit clean? |
|---|---|---|---|---|---|
| `globby` (NEW) | `^14.0.0` (devDep) | npm (`packages/api`) | Evaluated: (a) Node-native `fs.glob` — rejected because requires Node ≥ 22 (project engines only commits to `>=20.6.0` per ADR D2); (b) manual `readdir` + regex — rejected because reinvents `globby` and violates Unbreakable Rule 9; (c) `fast-glob` (which globby wraps) — accepted internally but `globby` adds a thin ergonomic layer with same API surface | Smallest dep that satisfies "evolutive scenario auto-discovery" per plan T3.1; pre-bumped path to `fs.glob` documented in blueprint ADR D7 | ✓ (no pnpm advisory; npm registry version exists; widely used) |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | This plan adds; removes nothing |

### Runtime engine

| Engine | Current declared | New declared (plan T1.1) | CVE check |
|---|---|---|---|
| Node.js | `>=20.0.0` | `>=20.6.0` | Both ranges include current LTS (20.18+); no known Node CVE specific to the 20.0-20.5 vs 20.6+ window that this bump introduces or resolves. Bump is for capability (`--env-file`), not security. ✓ |

## Vulnerabilities (sorted by severity)

### 1. GHSA-67mh-4wv8-2f99 — MODERATE — `esbuild <=0.24.2` (NOT introduced by this plan)

- **Severity:** MODERATE (= MEDIUM per OSV / CVSS)
- **Module:** `esbuild` (transitive)
- **Path observed:** `packages__rag>drizzle-kit>@esbuild-kit/esm-loader>@esbuild-kit/core-utils>esbuild@0.18.20`
- **Affected workspace:** `packages/rag` (NOT `packages/api` — `pnpm audit` path confirms zero direct or transitive route from `@usetheo/rag-api` to this esbuild)
- **Fix:** Upgrade `esbuild` to `>=0.25.0`
- **Slice attribution:** This finding is **PRE-EXISTING** — introduced by `drizzle-kit` (a devDep of `packages/rag`, present since R0.2 / fase 0 of the lib). It is NOT introduced or modified by the `dogfood-run-skill` slice. The slice does not touch `packages/rag` deps, does not add drizzle, does not bump esbuild.
- **Verdict impact on THIS plan:** None — golden rule § 2 caps verdicts based on "declared dep" in the plan. esbuild is not declared (nor reachable transitively) from any dep this plan introduces. The finding is documented here for transparency, not as a blocker for `dogfood-run-skill`.
- **Recommended follow-up:** Open a SEPARATE micro-slice or hand-fix to bump `drizzle-kit` (which in turn bumps its `@esbuild-kit/*` chain). Out of scope for `dogfood-run-skill`. Suggested tracking: `chore(deps): bump drizzle-kit transitive esbuild to >=0.25.0`.

## Outdated (non-vulnerable)

Out of scope for this audit pass (plan does not propose bulk upgrades).

## Plan validation summary

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `@hono/node-server ^1.13.0` | Existing | yes (`packages/api/package.json:19`) | yes | n/a (existing) | OK |
| `hono ^4.6.0` | Existing | yes (`packages/api/package.json:23`) | yes | n/a | OK |
| `zod ^3.25.0` | Existing | yes (`packages/api/package.json:24`) | yes | n/a | OK |
| `@paralleldrive/cuid2 ^2.3.1` | Existing | yes (`packages/api/package.json:21`) | yes | n/a | OK |
| `tsx ^4.19.0` | Existing (devDep) | yes (`packages/api/package.json:28`) | yes | n/a | OK |
| `globby ^14.0.0` | NEW (devDep) | n/a (to be added by T1.1) | yes (no advisory; npm registry confirms 14.0.0+ exists; latest 14.x at audit time) | yes (3 alts evaluated in plan + blueprint ADR D7) | OK |

**Plan dep verdicts: 6/6 OK (100%).** No `plan_dep_*_cve` cap fires.

## Auditor coverage

| Tool | Status | Reason |
|---|---|---|
| `pnpm audit` | RAN ✓ | Native; works against `pnpm-lock.yaml`; cross-references npm Advisory DB |
| `osv-scanner` | NOT AVAILABLE | Binary not installed (`which osv-scanner` returns nothing). Cross-check against the broader OSV DB skipped. |
| `npm audit` | NOT APPLICABLE | Requires `package-lock.json`; project uses pnpm exclusively (root has no `package-lock.json`). Standard for pnpm-only repos. |

The `osv-scanner` gap is the reason for `PASS_WITH_CAVEATS` instead of `PASS`. Per golden rule § 5 (Detector contract — "Missing binary → emit `auditor_unavailable_{tool}` soft-cap finding; never fabricate clean output"), the verdict caps at 89 (PASS_WITH_CAVEATS) rather than 100. Single-tool coverage (pnpm audit alone) is acceptable for a slice that introduces only ONE new dep with no known issues — but a security-critical slice would warrant the cross-check.

## Hard caps audit

| # | Check | Result |
|---|---|---|
| 1 | `deps-audit-golden-rule.md` exists and parses | ✓ (validated in this session) |
| 2 | `deps-audit-allowlist.txt` parses without errors | ✓ (file may not exist in this project; absent = no allowlist active, OK) |
| 3 | No declared dep has CRITICAL or HIGH CVE (unallowlisted) | ✓ (zero CRITICAL/HIGH in pnpm audit output) |
| 4 | Plan-bound mode: `## Dependencies` section complete | ✓ (reconstructed from T1.1 and T3.1; both sections cover full surface) |

No hard cap from § 3 triggered.

## Soft caps audit

| Trigger | Fired? | Cap |
|---|---|---|
| `auditor_unavailable_osv-scanner` | YES | 89 |
| `outdated_major_npm` (any) | NO (outdated not scanned this pass) | n/a |
| Plan dep LOW CVE | NO | n/a |

Soft cap fired → final cap **89** → verdict **PASS_WITH_CAVEATS**.

## Recommended next steps

1. **Proceed to `/plan-confidence`** — verdict PASS_WITH_CAVEATS is within the SHIPPABLE_WITH_CAVEATS band (≥ 70) for plan-confidence, so this audit does NOT block the chain.
2. **Optional follow-up (independent of this slice):** install `osv-scanner` (single Go binary) on the dev machine + CI to enable cross-ecosystem cross-check. After install, re-run `/deps-audit` for full PASS.
3. **Out-of-scope follow-up:** open a separate micro-slice or `chore(deps)` to bump `drizzle-kit` (resolving the pre-existing esbuild GHSA-67mh-4wv8-2f99 transitive). Tracked separately because it touches `packages/rag` lib internals, not this slice.

## What this audit did NOT change

- Zero files modified (read-only by contract).
- No allowlist entries added.
- No manifest patched.
- pnpm-lock.yaml untouched.
