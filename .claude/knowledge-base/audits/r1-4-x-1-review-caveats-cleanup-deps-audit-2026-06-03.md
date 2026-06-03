# Deps Audit: r1-4-x-1-review-caveats-cleanup

**Date:** 2026-06-03
**Mode:** plan-bound (`r1-4-x-1-review-caveats-cleanup`)
**Verdict:** **PASS**
**Plan-confidence cap:** none
**Hard caps triggered:** (none)

## Summary

- **Ecosystems detected:** npm (only)
- **Total deps audited:** 462 (mesmo set de R1.4.x — nada mudou)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 4 MEDIUM (carry-over drizzle-kit chain), 0 LOW
- **Outdated:** 5 MAJOR (same as R1.4.x — não introduzidas por este slice)
- **Allowlist hits:** 0
- **Auditor coverage:**
  - `npm audit`: ran
  - `npm outdated`: ran
  - `osv-scanner`: NOT installed (gap reported; sem deps novas para auditar via osv)

## Plan declared dependencies

Per `.claude/knowledge-base/plans/r1-4-x-1-review-caveats-cleanup-plan.md § Dependencies`:

- **Existing**: "Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x subpaths consumidos as-is."
- **New**: (none)
- **Removed**: (none — F-5 deleta funções internas em test helpers; não afeta package.json#exports)

R1.4.x.1 é cleanup slice. Zero new deps, zero removed deps, zero version bumps.

**T2.1 introduz breaking change em `composeFilter` signature interna + promove `ParamBuilder` ao barrel público** — mas isso é mudança de SURFACE pública (`package.json#exports`), NÃO de dependency. Tratado em "NEW public contracts EXTENDED" do plano (EC-1 absorbed); fora do escopo deps-audit.

## Vulnerabilities (carry-over de R1.4.x — não introduzidas aqui)

### 4 MODERATE — `drizzle-kit@0.31.10` chain

- GHSA-67mh-4wv8-2f99 — `esbuild` <=0.24.2 (CVSS 5.3) via `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild@0.18.20`
- Dev-only; não em production runtime
- Carry-over; aguarda upstream drizzle-kit fix
- **Plan reference:** N/A — não declarado por R1.4.x.1

## Outdated (carry-over)

5 MAJOR direct deps idênticas a R1.4.x audit: `@paralleldrive/cuid2 2→3`, `@types/node 20→25`, `eslint 9→10`, `typescript 5→6`, `zod 3→4`. Cada bump requer ADR + slice próprio. Out of scope para R1.4.x.1 (cleanup polish).

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| (none — slice declares zero new/bumped/removed deps) | — | n/a | n/a | n/a | **OK** |

## Stable identifiers triggered

(empty) — no caps fired.

## Recommended next steps

1. **PROCEED** com `/plan-confidence r1-4-x-1-review-caveats-cleanup`
2. Out of scope para R1.4.x.1 (mantidos como deferred):
   - drizzle-kit MODERATE chain — wait upstream
   - 5 MAJOR outdated bumps — cada um próprio slice
   - `osv-scanner` install — pre-req para próximo slice com dep mudanças

## Audit trail

- `npm@11.12.1` (Node v20.19.2)
- Run timestamp: 2026-06-03 UTC
- Source manifest: `package.json` @ commit `8d7394f`
- Plan source: `.claude/knowledge-base/plans/r1-4-x-1-review-caveats-cleanup-plan.md` v1.1
