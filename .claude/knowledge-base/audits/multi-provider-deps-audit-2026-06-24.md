# Deps Audit: multi-provider

**Date:** 2026-06-24
**Mode:** plan-bound:multi-provider
**Verdict:** PASS
**Hard caps triggered:** (none)

## Summary
- Ecosystems: npm (2 new direct deps)
- Total deps audited: 43 packages (full transitive tree of `@anthropic-ai/sdk@0.105.0` + `cohere-ai@8.0.0`, isolated at `/tmp/mp-audit`)
- Vulnerabilities: 0 CRITICAL / 0 HIGH / 0 MEDIUM / 0 LOW
- Outdated: none — both are npm `@latest`
- Auditor coverage: { osv-scanner: ran (No issues, 43 pkgs), npm-audit: ran (0 all severities) }

## Vulnerabilities

None. Both authoritative scanners agree:
- `osv-scanner --lockfile=package-lock.json` → "43 packages ... No issues found" (exit 0).
- `npm audit --json` → `{info:0, low:0, moderate:0, high:0, critical:0}`.

## Plan validation (Mode 2)

| Plan dep | Section | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|
| `@anthropic-ai/sdk` `^0.105.0` | NEW | yes (0 CVE) | yes (rejected: hand-roll Messages API; LangChain wrapper) | OK |
| `cohere-ai` `^8.0.0` | NEW | yes (0 CVE) | yes (rejected: raw fetch; Voyage deferred D2) | OK |
| `openai` `^6.x` | Existing | yes | n/a | OK |

Both MIT, both `@latest`. Voyage (`voyageai@0.4.0`, MIT) documented as the alternative embedder — out of V1 scope.

## Next steps
1. No manifest fixes needed.
2. Proceed with `/plan-confidence multi-provider`.
