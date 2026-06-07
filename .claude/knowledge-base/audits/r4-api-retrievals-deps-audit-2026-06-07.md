# Deps Audit: r4-api-retrievals

**Date:** 2026-06-07
**Mode:** plan-bound (r4-api-retrievals)
**Verdict:** PASS_WITH_CAVEATS
**Hard caps triggered:** [] (none; transitive moderate findings cap at 89 per golden rule § Severity rubric)

## Summary

- Ecosystems detected: npm (pnpm workspace; monorepo with `packages/api/` + `packages/rag/`)
- Total deps audited: 496 (per `pnpm audit` metadata)
- Vulnerabilities found: 0 critical / 0 high / **1 moderate** / 0 low
- Outdated: not exhaustively audited (osv-scanner not installed; skipped per Rule 9 — never fabricate clean output)
- Allowlist hits: 0 active, 0 expired
- Auditor coverage:
  - `pnpm audit`: ran (replaces `npm audit` in pnpm workspace; same advisory DB)
  - `osv-scanner`: SKIPPED — binary not installed; report this gap honestly per anti-pattern #5
  - `npm outdated`: not run (workspace `outdated` reporting requires `pnpm outdated -r`; deferred — not required to gate the slice when current versions are sane)

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — MODERATE (npm: esbuild ≤0.24.2)

- **CVSS:** 5.3 (CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:N/A:N)
- **CWE:** CWE-346 (Origin Validation Error)
- **Title:** esbuild enables any website to send any requests to the development server and read the response
- **Affected versions in lockfile:** `esbuild@0.18.20` (transitive)
- **Unaffected versions in lockfile:** `esbuild@0.25.12`, `esbuild@0.28.0` (patched; used by current vite/vitest 4.1.8)
- **Fixed in:** ≥0.25.0
- **Threat surface:** affects the esbuild DEV SERVER ONLY (no runtime impact in production builds). Exploitation requires the developer to visit a malicious website while their local dev server is running. We do NOT use esbuild for our HTTP runtime (the api/rag packages use tsx via vitest; production runtime is plain Node.js).
- **Plan reference:** esbuild is NOT a declared dep in plan's `## Dependencies` section (transitive only, no direct entry). Per `deps-audit-golden-rule.md § Transitive deps`, this surfaces as a SOFT WARNING (cap 89) rather than a hard cap.
- **Diff suggestion:** No `package.json` change required at plan time. `0.18.20` is a transitive pulled by an old dep chain (likely a legacy vite/rollup ancestor); the active vite version already uses `0.28.0`. If a future `pnpm dedupe` succeeds, the legacy `0.18.20` will be evicted naturally. NO manual edit at plan time.
- **Recommended follow-up (post-slice):** open backlog `r4-deps-dedupe-esbuild` to run `pnpm dedupe + pnpm audit fix --force` once R4.1.4 is merged. Not gating this slice.

## Outdated (non-vulnerable)

- Not exhaustively audited this run. `pnpm outdated -r` deferred to a periodic `/loop 7d /deps-audit` standalone run per skill anti-pattern #11.

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `@usetheo/rag` (workspace) | Existing | yes (workspace pointer) | yes (in-tree, no external CVE) | n/a (workspace, not external) | OK |
| `hono ^4.x` | Existing | yes | yes (no CVE at ^4) | n/a (existing baseline) | OK |
| `@hono/zod-openapi ^0.x` | Existing | yes | yes | n/a (existing baseline) | OK |
| `zod ^3.25.x` | Existing | yes | yes | n/a (existing baseline) | OK |
| `drizzle-orm ^0.45.0` | Existing | yes (R4.1.2 baseline) | yes | n/a | OK |
| `pg ^8.13.0` | Existing | yes (R4.1.2 baseline) | yes | n/a | OK |
| `openai ^6.41.0` | Existing | yes (R1.3 baseline) | yes | n/a | OK |
| `vitest ^4.x` | Existing | yes | yes (vulnerable `esbuild@0.18.20` is transitive; current vite ships patched 0.28.0) | n/a | OK with soft caveat (see GHSA above) |
| (none) | NEW | n/a | n/a | n/a | OK — plan declares ZERO net new deps per D5 |

**No plan-declared dep has a CRITICAL/HIGH CVE.** The single MODERATE finding is transitive and dev-server-only. Plan can proceed to `/plan-confidence`.

## Recommended next steps

1. Proceed to `/plan-confidence r4-api-retrievals` — this verdict (PASS_WITH_CAVEATS) does not block; it caps plan-confidence at 89 if `/plan-confidence` cross-references this audit (M2 does not auto-cross-reference per its own docs; advisory only).
2. Track follow-up backlog `r4-deps-dedupe-esbuild` for evicting the legacy transitive `0.18.20`. Not required for this slice.
3. Install `osv-scanner` for future audits (provides cross-ecosystem coverage; missing today honestly reported).
