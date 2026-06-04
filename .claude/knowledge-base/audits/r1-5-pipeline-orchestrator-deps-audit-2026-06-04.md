# Deps Audit: r1-5-pipeline-orchestrator

**Date:** 2026-06-04
**Mode:** plan-bound (`r1-5-pipeline-orchestrator`)
**Verdict:** **PASS**
**Plan-confidence cap:** none
**Hard caps triggered:** (none)

## Summary

- **Ecosystems detected:** npm (only)
- **Total deps audited:** 462 (mesmo set de R1.4.x.2 — nada mudou)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 4 MODERATE (carry-over drizzle-kit chain), 0 LOW
- **Outdated:** 5 MAJOR (carry-over R1.4.x.2 status) + 1 PATCH (`openai 6.41.0 → 6.42.0` within `^6` range)
- **Allowlist hits:** 0
- **Auditor coverage:**
  - `npm audit`: ran
  - `npm outdated`: ran
  - `osv-scanner`: NOT installed (gap reported; sem deps novas para auditar via osv)

## Plan declared dependencies

Per `.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md § Dependencies`:

- **Existing**: "Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x + R1.4.x.1 + R1.4.x.2 subpaths + deps consumed as-is. `openai ^6.41.0` (already in `optionalDependencies` per R1.3 ADR D5 — reused by `createOpenAILlmProvider`). `zod ^3.25` (already prod — `Answer` schema parse at orchestrator boundary)."
- **New**: (none — zero new deps per ADR D4)
- **Removed**: (none)

R1.5 plan ADR D4 lock-in: `openai` stays in `optionalDependencies` (no version bump, no promotion to REQUIRED). `createStubLlmProvider` runs zero-dep; only `createOpenAILlmProvider` requires `openai` (consumers already have it for R1.3 embedders). NEW symbols (`LlmProvider`, `createAnswerPipeline`, etc.) are CODE additions, not deps. Zero new npm packages.

## Vulnerabilities (carry-over de R1.4.x.2 — não introduzidas aqui)

### 4 MODERATE — `drizzle-kit@0.31.10` chain

- GHSA-67mh-4wv8-2f99 — `esbuild` <=0.24.2 (CVSS 5.3) via `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild@0.18.20`
- Dev-only; não em production runtime
- Carry-over R1.4.x → R1.4.x.1 → R1.4.x.2 → R1.5; aguarda upstream drizzle-kit fix
- **Plan reference:** N/A — não declarado por R1.5

## Outdated (carry-over)

5 MAJOR direct deps idênticas a R1.4.x.2 audit: `@paralleldrive/cuid2 2→3`, `@types/node 20→25`, `eslint 9→10`, `typescript 5→6`, `zod 3→4`. Cada bump requer ADR + slice próprio. Out of scope para R1.5 (lib pure pipeline orchestrator).

1 PATCH carry-over: `openai 6.41.0 → 6.42.0` (within `^6.41.0` range declared in R1.3). Resolve automatically on next `npm install`; does not affect production behavior. No action required.

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `openai` ^6.41.0 | Existing (optionalDep) | yes (^6.41.0 — already installed at 6.41.0) | yes (0 CVEs) | n/a (R1.3 ADR D5 evaluated; reused here) | **OK** |
| `zod` ^3.25 | Existing (prod) | yes (3.25.76 installed; ^3.25 range honored) | yes (0 CVEs) | n/a (R0.1 evaluated; reused) | **OK** |
| (NEW deps) | — | — | — | — | — (none declared) |

## Stable identifiers triggered

(empty) — no caps fired.

## Recommended next steps

1. **PROCEED** com `/plan-confidence r1-5-pipeline-orchestrator`
2. Out of scope para R1.5 (mantidos como deferred):
   - drizzle-kit MODERATE chain — wait upstream
   - 5 MAJOR outdated bumps — cada um próprio slice
   - `osv-scanner` install — pre-req para próximo slice com dep mudanças
   - R1.5.x will introduce `@anthropic-ai/sdk` in optionalDependencies (per ADR D4 + Rule 11 YAGNI gates triggered by 2nd consumer)

## Audit trail

- `npm@11.12.1` (Node v20.19.2)
- Run timestamp: 2026-06-04 UTC
- Source manifest: `package.json` @ commit `7249524`
- Plan source: `.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md` v1.1
