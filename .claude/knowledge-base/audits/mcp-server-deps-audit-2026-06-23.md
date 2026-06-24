# Deps Audit: mcp-server

**Date:** 2026-06-23
**Mode:** plan-bound:mcp-server
**Verdict:** PASS
**Hard caps triggered:** (none)

## Summary
- Ecosystems detected: npm (the new dep + workspace SDK)
- Total deps audited: 92 packages (full transitive tree of `@modelcontextprotocol/sdk@1.29.0`, audited in isolation at `/tmp/mcp-audit`)
- Vulnerabilities found: 0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW
- Outdated: none — `1.29.0` is the npm `@latest`
- Allowlist hits: 0
- Auditor coverage: { osv-scanner: ran (No issues, 92 pkgs), npm-audit: ran (0 across all severities) }

## Vulnerabilities (sorted by severity)

None. Both authoritative scanners agree:
- `osv-scanner --lockfile=package-lock.json` → "Scanned ... 92 packages ... No issues found" (exit 0).
- `npm audit --json` → `{info:0, low:0, moderate:0, high:0, critical:0, total:0}`.

OSV API direct query for `@modelcontextprotocol/sdk@1.29.0` → `{}` (no advisories).

## Transitive deps of note (blueprint EC-2 context)

The blueprint flagged that the SDK declares HTTP-transport deps even though our stdio server never imports them. Confirmed clean at the installed versions:

| Package | Installed version | CVE status |
|---|---|---|
| `express` | 5.2.1 | clean |
| `hono` | 4.12.27 | clean |
| `@hono/node-server` | 1.19.14 | clean |
| `express-rate-limit` | 8.5.2 | clean |
| `jose` | 6.2.3 | clean |

Per blueprint ADR D4 + EC-2: these are installed-but-not-imported on the stdio runtime path (`references/mcp-typescript-sdk/src/server/stdio.ts` imports none of them). Even so, they currently carry **zero** CVEs, so the point is moot for this audit — re-check on each future audit.

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `@usetheo/rag-sdk` | Existing | yes (`workspace:*`) | yes (internal, zero-dep) | n/a | OK |
| `zod` | Existing | yes (monorepo `^3.x`, brackets in `^3.25 \|\| ^4.0`) | yes | n/a | OK |
| `@modelcontextprotocol/sdk` (NEW) | NEW | n/a (to add at `^1.29.0`) | yes (0 CVE, 92-pkg tree) | yes (rejected: hand-roll MCP wire protocol [Rule 9]; `fastmcp`/community wrappers) | OK |

## Recommended next steps

1. No manifest fixes needed — the new dep is clean at `^1.29.0`.
2. Proceed with `/plan-confidence mcp-server`.
