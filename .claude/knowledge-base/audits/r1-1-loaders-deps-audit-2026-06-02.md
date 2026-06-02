# Deps Audit: r1-1-loaders (v3 — 2026-06-02 re-run after plan v1.1)

**Date:** 2026-06-02 (re-audit #3, supersedes v1 and v2 same-day)
**Mode:** plan-bound (`r1-1-loaders`)
**Verdict:** **PASS_WITH_CAVEATS**
**Hard caps triggered:** `plan_dep_low_cve` × 1 chain (drizzle-kit/esbuild, allowlist-downgraded MEDIUM→LOW) → cap 89

> **Delta vs v2 (39 min antes):**
> - **Plan promoted v1.0 → v1.1** com `## Dependencies` section formal (`grep -c "^## Dependencies" = 1`). Sub-sections canônicas: Existing (4 rows), New (6 rows), Removed (none) + bonus "Pre-existing CVEs (audit context)".
> - `plan_dependencies_section_missing` **NÃO DISPARA MAIS** — único hard-blocker do v2 resolvido.
> - Tabelas auditadas linha-a-linha: 4/4 Existing OK + 6/6 NEW OK (registry presence + version pin + Rule 9 column populada citando alternativas REJECT/DEFER).
> - Allowlist + package.json unchanged. npm audit findings idênticos.
> - **Promoção de banda:** INVALID (49) → PASS_WITH_CAVEATS (89). Pronto para `/plan-confidence`.

## Summary

- **Ecosystems detected:** npm (apenas — `package.json`)
- **Total deps audited (declared in plan):** 10 (4 Existing + 6 NEW)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 4 MODERATE allowlisted-active (downgrade LOW), 0 LOW unallowlisted
- **Outdated:** 6 MAJOR behind (none tocados pelo plano)
- **Allowlist hits:** 4 active (formato OK, sunset 2026-08-23 válido), 0 expired
- **Auditor coverage:**
  - `npm audit` — RAN (npm 11.12.1) ✓
  - `npm outdated` — RAN ✓
  - `osv-scanner` — NOT INSTALLED → `auditor_unavailable_osv-scanner` soft (não eleva cap pois npm audit cobre)
  - pip-audit, cargo-audit, govulncheck — installed mas N/A (sem manifestos)

---

## Plan validation (Mode 2) — 10/10 deps OK

### Existing — auditado linha-a-linha

| Plan dep | Plan version | Manifest match | Registry presence | Audit clean? | Verdict |
|---|---|---|---|---|---|
| `@paralleldrive/cuid2` | `^2.3.1` | YES (`2.3.1` installed) | YES (3.3.0 disponível MAJOR, fora de escopo) | YES (0 CVE) | **OK** |
| `drizzle-orm` | `^0.45.0` | YES | YES | YES (CVE direto = 0; transitive drizzle-kit chain allowlisted) | **OK** |
| `pg` | `^8.13.0` | YES | YES | YES | **OK** |
| `zod` | `^3.25.0` | YES (`3.25.76`) | YES (4.4.3 MAJOR disponível, caveat explícito no plano) | YES | **OK** |

### New — auditado linha-a-linha

| Plan dep | Plan version | Registry presence | License | Rule 9 column populated? | Audit clean? | Verdict |
|---|---|---|---|---|---|---|
| `unpdf` | `~1.6.2` (strict) | YES (1.6.2 publicado) | MIT | YES (REJECT pdfjs-dist@6 + DEFER pdf-parse + REJECT pdf2json) | YES (0 CVE) | **OK** |
| `remark` | `^15.0.1` | YES (15.0.1 publicado) | MIT | YES (REJECT markdown-it + DEFER marked) | YES | **OK** |
| `remark-parse` | `^11.0.0` | YES (11.0.0 publicado) | MIT | YES (parte do collective unifiedjs Q7 ADOPT) | YES | **OK** |
| `unified` | `^11.0.0` | YES (11.0.5 publicado, compat `^11`) | MIT | YES (sem concorrente direto; composition primitive shared) | YES | **OK** |
| `rehype` | `^13.0.2` | YES (13.0.2 publicado) | MIT | YES (ADOPT-ALTERNATIVE cheerio + REJECT parse5 + DEFER node-html-parser) | YES | **OK** |
| `rehype-parse` | `^9.0.0` | YES (9.0.1 publicado, compat `^9`) | MIT | YES (parte do collective Q8 ADOPT) | YES | **OK** |

### Removed
| Package | Last version | Why removed |
|---|---|---|
| (none) | — | Plano não remove nenhuma dep |

**10/10 deps OK por per-row validation.** Estrutura do plano agora satisfaz `deps-audit-golden-rule.md` 100%.

---

## Vulnerabilities — todas allowlisted-active (LOW downgrade)

### GHSA-67mh-4wv8-2f99 — MODERATE → downgrade LOW (allowlist-active)

esbuild ≤ 0.24.2 dev-server allows arbitrary cross-origin requests (CWE-346, CVSS 5.3). Chain transitiva:

```
drizzle-kit ^0.31.0 (devDep, isDirect=true)
  → @esbuild-kit/esm-loader
    → @esbuild-kit/core-utils
      → esbuild ≤ 0.24.2
```

**Allowlist coverage (4/4 packages):**

| Affected package | npm audit reports | Allowlist entry sunset | Coverage |
|---|---|---|---|
| `esbuild` | ✓ | 2026-08-23 (within 90d MEDIUM) | ✓ |
| `@esbuild-kit/core-utils` | ✓ | 2026-08-23 | ✓ |
| `@esbuild-kit/esm-loader` | ✓ | 2026-08-23 | ✓ |
| `drizzle-kit` | ✓ direct | 2026-08-23 | ✓ |

Per golden rule: allowlist-active downgrades MODERATE→LOW. Stable identifier disparado: `plan_dep_low_cve` → cap **89** (PASS_WITH_CAVEATS).

**Reachability:** todos devDep; CVE não-reachable em runtime/produção. Plano R1.1 NÃO modifica essa cadeia.

---

## Outdated (non-vulnerable) — INFORMATIVO

Inalterado vs runs anteriores; nenhum tocado pelo plano R1.1:

| Package | Current | Latest | Delta | In plan's `## Dependencies`? | Touched? |
|---|---|---|---|---|---|
| `@paralleldrive/cuid2` | 2.3.1 | 3.3.0 | MAJOR | Existing row | NO |
| `@types/node` | 20.19.41 | 25.9.1 | MAJOR | NO (devDep) | NO |
| `eslint` | 9.39.4 | 10.4.1 | MAJOR | NO (devDep) | NO |
| `openai` | 4.104.0 | 6.41.0 | MAJOR | NO (optionalDep) | NO |
| `typescript` | 5.9.3 | 6.0.3 | MAJOR | NO (devDep) | NO |
| `zod` | 3.25.76 | 4.4.3 | MAJOR | Existing row (caveat declarado) | NO |

Nenhum dispara `plan_dep_major_outdated_unpinned` porque plano declara `zod ^3.25.0` + `@paralleldrive/cuid2 ^2.3.1` em Existing com caveat explícito (não é "unpinned"). Major bumps são out-of-scope R1.1 — reservar para slice `deps-major-bumps-2026-q3` futura.

---

## EC-3 do edge-case report — REVERSÃO CONFIRMADA (sem mudança vs v2)

`unpdf 1.6.2` peerDependencies = `{@napi-rs/canvas optional}` apenas. NÃO puxa `pdfjs-dist` transitivamente. Plano v1.1 NÃO adiciona `pdfjs-dist` ao manifest — caveat documentado no `## Dependencies` section explicitamente.

---

## Hard caps triggered (audit summary)

| Cap | Tipo | Identifier | Status |
|---|---|---|---|
| ~~`plan_dependencies_section_missing`~~ | ~~HARD~~ | strict golden rule | **RESOLVIDO** — plan v1.1 adicionou section formal. |
| ~~`plan_dep_medium_cve`~~ | ~~HARD~~ | drizzle-kit GHSA-67mh-4wv8-2f99 | **NÃO DISPARA** — allowlisted-active, downgrade LOW. |
| `plan_dep_low_cve` | SOFT | drizzle-kit chain (post-downgrade) | DISPARADO — cap 89 (não bloqueia). |
| `auditor_unavailable_osv-scanner` | SOFT | osv-scanner not installed | Não eleva cap pois npm audit cobre único ecosystem. |

Final cap aplicado: **89** → **PASS_WITH_CAVEATS**.

---

## Recommended next steps

1. **Proceder com `/plan-confidence r1-1-loaders`** — verdict deps-audit PASS_WITH_CAVEATS é suficiente. Expected plan-confidence verdict: SHIPPABLE ou SHIPPABLE_WITH_CAVEATS dependendo de outros checkers (research_coverage, plan_completeness, risco_estrutural).

2. **(Opcional)** Atualizar edge-case report `r1-1-loaders-edge-cases-plan-2026-06-02.md` adicionando nota "EC-3 reverted per deps-audit v2/v3". Mantém audit trail histórico mas evita confusão futura.

3. **(Orthogonal, post-implementação)** Slice futura `deps-cleanup-2026-q3` para:
   - Bump drizzle-kit quando upstream substituir `@esbuild-kit/*` por `tsx` (atual blocker da chain MEDIUM)
   - Major bumps de zod (3→4), TypeScript (5→6), eslint (9→10), @types/node (20→25), openai (4→6)
   - Reavaliar sunset allowlist em 2026-08-23 (revisar se patch upstream disponível)

4. **(Opcional)** Instalar `osv-scanner` localmente — útil quando slices futuras trouxerem Python/Rust/Go manifests.

---

## Audit trail

- Tool runs (idênticos a v2):
  - `npm audit --json` → 4 MODERATE (chain drizzle-kit/esbuild, GHSA-67mh-4wv8-2f99)
  - `npm outdated --json` → 6 MAJOR (informativo, out of scope)
  - `awk '/^## Dependencies/' plan.md` → 1 ocorrência; 3 sub-sections canônicas + 1 bonus context section
  - Per-row validation linha-a-linha das tabelas Existing e New
- Allowlist validation: 4 entries, formato 6-campos `|`-separados, sunset 2026-08-23 < limite 90d MEDIUM (2026-09-01) ✓
- 0 manifests modificados (read-only invariant preservado)
- 0 audits anteriores deletados (prior v2 sobrescrito por este v3 in-place per skill output destination convention)
- Prior reports v1/v2 substituídos por este v3 — diff principal é a resolução do `plan_dependencies_section_missing` via plan promotion v1.0 → v1.1.
