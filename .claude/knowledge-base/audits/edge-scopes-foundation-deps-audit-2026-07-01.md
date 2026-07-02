# Deps Audit: edge-scopes-foundation (M10)

**Date:** 2026-07-01
**Mode:** plan-bound:edge-scopes-foundation
**Verdict:** PASS
**Hard caps triggered:** [] (none)

## Summary
- Ecosystems detected: npm (pnpm workspace)
- Total deps audited: 354 prod (pnpm audit --prod)
- Vulnerabilities found: 0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW
- Outdated: not evaluated (no new/changed dep to bump)
- Auditor coverage: { pnpm-audit: ran (0 advisories), osv-scanner: available (not required — no new dep) }

## Plan validation (Mode 2)

Plan `## Dependencies` section present + complete.

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| (none) | New | n/a — plan declares zero new runtime deps | n/a | n/a (Rule 9 rationale: scopes are strings; JSONB via existing `drizzle-orm`; `scopeSatisfies` ~7 pure lines) | OK |
| `drizzle-orm` | Existing | yes | yes (0 advisories) | n/a | OK |
| `pg` | Existing | yes | yes (0 advisories) | n/a | OK |

## Recommended next steps

1. No manifest change required — M10 introduces no new runtime dependency.
2. Proceed to `/plan-confidence`.
