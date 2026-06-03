# Deps Audit: r1-4-x-2-hnsw-test-hardening

**Date:** 2026-06-03
**Mode:** plan-bound (`r1-4-x-2-hnsw-test-hardening`)
**Verdict:** **PASS**
**Plan-confidence cap:** none
**Hard caps triggered:** (none)

## Summary

- **Ecosystems detected:** npm (only)
- **Total deps audited:** 462 (mesmo set de R1.4.x.1 — nada mudou)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 4 MODERATE (carry-over drizzle-kit chain), 0 LOW
- **Outdated:** 5 MAJOR (same as R1.4.x.1) + 1 PATCH (`openai` 6.41.0 → 6.42.0 within `^6` range; auto-resolves on next install)
- **Allowlist hits:** 0
- **Auditor coverage:**
  - `npm audit`: ran
  - `npm outdated`: ran
  - `osv-scanner`: NOT installed (gap reported; sem deps novas para auditar via osv)

## Plan declared dependencies

Per `.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-plan.md § Dependencies`:

- **Existing**: "Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x + R1.4.x.1 subpaths + deps consumed as-is."
- **New**: (none)
- **Removed**: (none)

R1.4.x.2 é hardening slice puro: refactor de test harness HNSW + helper `buildRetrieveSql` interno + dogfood gate evolution. Zero new deps, zero removed deps, zero version bumps. Toda evidência (T1.1, T2.1, T3.1, T4.1, T5.1, T6.1, T7.1) opera sobre deps já travadas em commits anteriores.

## Vulnerabilities (carry-over de R1.4.x.1 — não introduzidas aqui)

### 4 MODERATE — `drizzle-kit@0.31.10` chain

- GHSA-67mh-4wv8-2f99 — `esbuild` <=0.24.2 (CVSS 5.3) via `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild@0.18.20`
- Dev-only; não em production runtime
- Carry-over de R1.4.x; aguarda upstream drizzle-kit fix
- **Plan reference:** N/A — não declarado por R1.4.x.2

## Outdated (carry-over)

5 MAJOR direct deps idênticas a R1.4.x.1 audit: `@paralleldrive/cuid2 2→3`, `@types/node 20→25`, `eslint 9→10`, `typescript 5→6`, `zod 3→4`. Cada bump requer ADR + slice próprio. Out of scope para R1.4.x.2 (hardening de testes HNSW).

1 PATCH detectado: `openai 6.41.0 → 6.42.0` (dentro do range `^6.41.0` declarado em R1.3). Resolve automaticamente em próximo `npm install`; não afeta produção. Sem ação requerida.

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| (none — slice declares zero new/bumped/removed deps) | — | n/a | n/a | n/a | **OK** |

## Stable identifiers triggered

(empty) — no caps fired.

## Recommended next steps

1. **PROCEED** com `/plan-confidence r1-4-x-2-hnsw-test-hardening`
2. Out of scope para R1.4.x.2 (mantidos como deferred):
   - drizzle-kit MODERATE chain — wait upstream
   - 5 MAJOR outdated bumps — cada um próprio slice
   - `osv-scanner` install — pre-req para próximo slice com dep mudanças

## Audit trail

- `npm@11.12.1` (Node v20.19.2)
- Run timestamp: 2026-06-03 UTC
- Source manifest: `package.json` @ commit `8064e94`
- Plan source: `.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-plan.md` v1.1
