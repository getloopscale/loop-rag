# Deps Audit: crag-web-fallback

**Date:** 2026-07-02
**Mode:** plan-bound:crag-web-fallback
**Verdict:** PASS
**Hard caps triggered:** [] (none)

## Summary
- Ecosystems detected: npm (theo-rag monorepo — pnpm)
- New runtime dependencies introduced by this plan: **0** (native `fetch`, D2 — Unbreakable Rule 9)
- Existing deps referenced: `zod ^3.25.0`, `@paralleldrive/cuid2 ^2.3.1` (both declared in `packages/core/package.json:135,125`)
- Vulnerabilities found (npm audit): 0 critical, 0 high, 0 moderate, 0 low
- Auditor coverage: { npm-audit: ran (0 vulns); osv-scanner: not installed (no new dep to cross-check anyway) }

## Vulnerabilities (sorted by severity)

(none)

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `zod` | Existing | yes (`^3.25.0`) | yes (0 vulns) | n/a | OK |
| `@paralleldrive/cuid2` | Existing | yes (`^2.3.1`) | yes (0 vulns) | n/a | OK |
| (none) | New | n/a — plan adds NO new dep | n/a | yes (native `fetch`; `@tavily/core`/`axios` evaluated + rejected) | OK |

## Rule-9 assessment of the deferred dep decision

The blueprint deferred the `@tavily/core` vs `fetch` choice to this audit. The plan resolves it (D2):
the Tavily **search** API is a single POST endpoint consuming two response fields; native `fetch`
(Node ≥20 per `packages/core/package.json` engines) covers it with **zero new runtime dependency**.
This is the strongest possible `/deps-audit` outcome — no new package, no CVE surface, no supply-chain
addition. The M3 DoD "`/deps-audit` PASS — no critical CVE" is satisfied trivially.

## Recommended next steps

1. No manifest change required (native `fetch`).
2. Proceed to `/plan-confidence`.
