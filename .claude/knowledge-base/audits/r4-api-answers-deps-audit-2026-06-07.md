# Deps Audit: r4-api-answers

**Date:** 2026-06-07
**Mode:** plan-bound (r4-api-answers)
**Verdict:** PASS_WITH_CAVEATS
**Hard caps triggered:** [] (none; pre-existing transitive moderate finding caps at 89 per golden rule § Severity rubric)

## Summary

- Ecosystems detected: npm (pnpm workspace; monorepo with `packages/api/` + `packages/rag/`)
- Total deps audited: 496 (per `pnpm audit` metadata) — identical to rc.13 (no manifest changes since)
- Vulnerabilities found: 0 critical / 0 high / **1 moderate (same as rc.13 — `esbuild <=0.24.2` GHSA-67mh-4wv8-2f99, transitive)** / 0 low
- Outdated: not exhaustively audited (osv-scanner not installed; skipped per Rule 9 — never fabricate clean output)
- Allowlist hits: 0 active, 0 expired
- Auditor coverage:
  - `pnpm audit`: ran (replaces `npm audit` in pnpm workspace; same advisory DB)
  - `osv-scanner`: SKIPPED — binary not installed; gap reported honestly per anti-pattern #5
  - `npm outdated`: not run (deferred — not required to gate the slice when current versions are sane)

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — MODERATE (transitive: `esbuild <=0.24.2`)

- **CVSS:** 5.3 (CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:N/A:N)
- **CWE:** CWE-346 (Origin Validation Error)
- **Affected (transitive):** `esbuild` versions ≤ 0.24.2 (development server allows any website to send any request)
- **Fixed in:** `esbuild >= 0.25.0`
- **Path:** transitive — likely via `vite` / `vitest` / `drizzle-kit` (dev-only)
- **Status this slice:** **PRE-EXISTING from rc.13** (same finding logged at `.claude/knowledge-base/audits/r4-api-retrievals-deps-audit-2026-06-07.md`). Not introduced by r4-api-answers.
- **Recommended action:** Track in cross-cutting backlog (likely auto-resolved by next `vitest` or `vite` upgrade); NOT scope-creeped into this slice. Per golden rule § Allowlist mechanism, an allowlist entry could be added with sunset ≤ 90 days if we want to suppress; for now, accepted as PASS_WITH_CAVEATS (89).

## Outdated (non-vulnerable)

Not audited exhaustively (osv-scanner unavailable). No major-version laggards observed in `pnpm audit` output.

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `@usetheo/rag` | Existing | workspace:* matches `packages/rag/` | yes | n/a (workspace lib) | OK |
| `hono` | Existing | matches `packages/api/package.json` | yes | n/a (already in use rc.13) | OK |
| `@hono/zod-openapi` | Existing | matches | yes | n/a | OK |
| `zod` | Existing | workspace pinning | yes | n/a | OK |
| `@paralleldrive/cuid2` | Existing | `^2.3.1` in both api + rag | yes | n/a | OK |
| **(NEW deps)** | NEW | **NONE** | n/a | **Rule 9 honored: Blueprint D5 + Rule 11 explicitly forbids net-new deps for this slice** | OK |

## Recommended next steps

1. PROCEED to `/plan-confidence r4-api-answers` — verdict PASS_WITH_CAVEATS does not block downstream (cap 89, well above plan-confidence floors).
2. The pre-existing esbuild moderate finding tracks in cross-cutting backlog; NO action this slice.
3. NEXT slice that adds a new dep MUST re-run `/deps-audit` against the new dep specifically (this slice is dep-neutral).

## Cross-references

- Golden rule: `.claude/rules/deps-audit-golden-rule.md`
- rc.13 baseline: `.claude/knowledge-base/audits/r4-api-retrievals-deps-audit-2026-06-07.md` (same finding, same verdict, same justification)
- Plan: `.claude/knowledge-base/plans/r4-api-answers-plan.md` v1.1 § Dependencies
