# Deps Audit: r5-api-server-structure-reorg

**Date:** 2026-06-19
**Mode:** plan-bound:r5-api-server-structure-reorg
**Verdict:** PASS
**Hard caps triggered:** [] (none)

## Summary
- Ecosystems detected: npm (pnpm workspace)
- Total deps audited: full prod dependency tree via pnpm-lock.yaml
- Vulnerabilities found: 0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW
- Outdated: not assessed (plan adds/removes no deps — out of scope)
- Allowlist hits: 0 active, 0 expired
- Auditor coverage: { pnpm-audit --prod: ran (0 vulns), osv-scanner --lockfile=pnpm-lock.yaml: ran (0 vulns) }

## Vulnerabilities (sorted by severity)
None. Both `pnpm audit --prod` and `osv-scanner` report a clean tree.

## Plan validation (Mode 2)

The plan's `## Dependencies` section declares **no new and no removed dependencies** — this is a
pure file-relocation + import-rewrite slice. The manifest (`packages/api/package.json`) is NOT
modified by this plan. Every dep the plan relies on (hono, @hono/node-server, @hono/zod-openapi,
drizzle-orm, pg, pg-boss, zod, @paralleldrive/cuid2, @usetheo/rag workspace) already exists at its
pinned range and is CVE-clean.

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| (none added) | Dependencies | n/a — manifest untouched | yes (tree clean) | n/a | OK |

## Recommended next steps
1. No diffs to apply (read-only, no manifest change).
2. Proceed to `/plan-confidence r5-api-server-structure-reorg`.
