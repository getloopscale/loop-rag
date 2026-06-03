# Deps Audit: r1-3-embedders

**Date:** 2026-06-03
**Mode:** plan-bound:r1-3-embedders
**Verdict:** **PASS_WITH_CAVEATS** (cap 89 on `/plan-confidence` — same band as R1.2; pre-existing CVEs downgraded via allowlist)
**Hard caps triggered:** none (pre-existing GHSA-67mh-4wv8-2f99 cluster fully allowlisted with sunset 2026-08-23 — still 81 days remaining)

## Summary

- **Ecosystems detected:** npm (1)
- **Total deps audited:** 482 (prod 92, dev 368, optional 130, peer 0)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, **4 MEDIUM** (all from one source CVE), 0 LOW
- **Outdated:** 6 MAJOR — including `openai` (which this plan EXPLICITLY bumps; the bump IS the fix)
- **Allowlist hits:** **4 active** (all 4 MEDIUMs covered by the GHSA-67mh-4wv8-2f99 cluster entries from v0.1 cycle; sunset 2026-08-23 still valid)
- **Auditor coverage:** `npm audit` ran clean, `npm outdated` ran clean, `osv-scanner` NOT installed (informational only; npm audit covers GHSA data authoritatively for npm; no HIGH/CRIT untestable surface)

## R1.3 plan-introduced changes (focus of this audit)

| Action | Package | Plan version | Audit status | Rule 9? | Verdict |
|---|---|---|---|---|---|
| **BUMP** | `openai` | `^4.77.0` (current) → `^6.41.0` (plan) | ✅ Clean — verified `npm view openai@6.41.0`: Apache-2.0, zero dependencies, latest on registry. **Bump FIXES the outdated entry** for openai (current 4.104.0 → latest 6.41.0). | ✅ Blueprint Q7 — 4 alternatives evaluated with snapshots: `ai` (Vercel multi-provider over-scope), `@ai-sdk/openai` (needs `ai` core), `@langchain/openai` (14+ transitive net cost per Q3), `openai-edge` (DEPRECATED upstream). Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/{76d81d9ca67cb4df,df015eb77f8a6322,d9f365cb552b2831,4fa230f7898db829}.md`. | **PASS** |

**No removals.** No other dep changes proposed by R1.3.

**R1.3-specific verdict (changes only): PASS** — no new CVEs; openai bump FIXES one of the pre-existing outdated entries; Rule 9 honored.

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — 4× MEDIUM (carryover from R1.2 cycle)

- **Source CVE:** `esbuild ≤ 0.24.2` dev-server-request-leak (CWE-346, CVSS 5.3)
- **Manifestation paths:**
  - `esbuild` (transitive)
  - `@esbuild-kit/core-utils` (transitive)
  - `@esbuild-kit/esm-loader` (transitive)
  - `drizzle-kit ^0.31.0` (direct devDep)
- **Allowlist status:** ALL 4 covered by entries in `.claude/rules/deps-audit-allowlist.txt` — sunset `2026-08-23` (81 days remaining as of 2026-06-03)
- **Allowlist rationale:** drizzle-kit is CLI-only (db:push, db:generate); no esbuild dev-server invoked; production bundle excludes drizzle-kit (devDep). Fix requires drizzle-kit upstream to migrate to tsx (tracked at drizzle-orm GitHub).
- **R1.3 plan impact:** NONE. R1.3 does not touch drizzle-kit, esbuild, or any related dep.

**Per golden rule:** allowlisted MEDIUM downgrades by one severity level (MEDIUM → LOW). Worst remaining finding for R1.3: LOW → PASS_WITH_CAVEATS (cap 89).

## Outdated (non-vulnerable)

| Package | Current | Latest | Delta | R1.3 impact |
|---|---|---|---|---|
| `openai` | 4.104.0 | **6.41.0** | MAJOR (4→6) | ✅ **R1.3 fixes this** via T0.4 (declared in plan v1.0 ADR D5) |
| `zod` | 3.25.76 | 4.4.3 | MAJOR | ADR-pinned R0.1 D10 (`~3.25`); not in R1.3 scope |
| `@types/node` | 20.x | 25.x | MAJOR | dev type-only; not in R1.3 scope |
| `eslint` | 9.x | 10.x | MAJOR | dev tooling; not in R1.3 scope |
| `typescript` | 5.9.3 | 6.0.3 | MAJOR | dev tooling; not in R1.3 scope |
| `@paralleldrive/cuid2` | 2.3.1 | 3.3.0 | MAJOR | ADR-pinned R0.1 D2 + D10; not in R1.3 scope |

R1.3 introduces NO new outdated debt and FIXES the `openai` outdated entry as part of T0.4.

## Plan validation (Mode 2)

Cross-reference of every declared dep in R1.3 plan's `## Dependencies` section:

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `tiktoken` | Existing | ^1.0.22 ✅ (R1.2 shipped) | ✅ | n/a | OK |
| `@usetheo/rag/chunkers` (internal) | Existing | own subpath ✅ (R1.2 shipped) | n/a (internal) | n/a | OK |
| `pg` | Existing | ^8.13.0 ✅ | ✅ | n/a | OK |
| `drizzle-orm` | Existing | ^0.45.0 ✅ | ✅ | n/a | OK |
| `pgvector` | Existing | (varies) ✅ | ✅ | n/a | OK |
| `zod` | Existing | ~3.25 ✅ | ✅ (outdated MAJOR but ADR-pinned R0.1 D10) | n/a | OK |
| `openai` | NEW (BUMP) | `^4.77.0` (current) → `^6.41.0` (plan) | ✅ — registry-confirmed; Apache-2.0; zero deps; **FIXES the outdated entry** | ✅ — 4 alternatives evaluated + snapshots | OK |

**Plan validation PASS** — all rows OK; openai bump is well-formed Rule 9 with explicit version + alternative evaluation.

## Verdict rationale

**PASS_WITH_CAVEATS** per `deps-audit-golden-rule.md § Severity rubric`:

- R1.3 introduces **zero new CVEs**.
- R1.3 openai bump (^4.77.0 → ^6.41.0) **fixes one pre-existing outdated entry** + introduces a clean, zero-deps dep.
- The 4 MEDIUM CVEs in drizzle-kit chain are **fully allowlisted** (GHSA-67mh-4wv8-2f99 cluster) with valid sunset 2026-08-23. Downgrade applies per golden rule (MEDIUM → LOW); worst remaining finding = LOW → PASS_WITH_CAVEATS (cap 89).
- **No action required** for R1.3 plan to proceed to `/plan-confidence`.

**Honest cap context:** the cap 89 reflects the inherited drizzle-kit chain debt; identical band to R1.2 outcome. The allowlist sunset 2026-08-23 will require human escalation when reached (re-audit; verify drizzle-kit upstream migration to tsx).

## Recommended next steps

1. **Proceed with `/plan-confidence r1-3-embedders`** — verdict PASS_WITH_CAVEATS (cap 89) consumed; no plan changes required.
2. **Apply EC-1, EC-2, EC-3, EC-4, EC-5, EC-6, EC-7 fixes from `/edge-case-plan`** in parallel — they are structural fixes (validation, plan consistency), NOT dep-related.
3. **No allowlist update needed** — pre-existing entries cover R1.3 inherited debt.
4. **Re-audit at 2026-08-23 sunset** — verify if drizzle-kit upstream migrated to tsx; if not, escalate or extend allowlist with new ADR.

## Auditor coverage gaps

- **`osv-scanner` not installed** — Skipped. Stable identifier `auditor_unavailable_osv-scanner` reported informationally but does NOT cap because:
  - npm ecosystem covered authoritatively by `npm audit` (GHSA data)
  - No HIGH/CRITICAL findings exist (0 + 0)
  - Per golden rule §"Auditor unavailable, ecosystem present" the cap kicks in WHEN HIGH/CRIT untestable; not applicable here

## Audit trail

- `npm audit --json` extracted; 4 MEDIUM from GHSA-67mh-4wv8-2f99 cluster (drizzle-kit chain)
- `npm outdated --json` extracted; 6 MAJOR outdated entries (1 fixed by R1.3 plan via openai bump)
- `npm view openai@6.41.0` confirmed: Apache-2.0, zero deps, current major
- Allowlist entries verified at `.claude/rules/deps-audit-allowlist.txt` (4 entries with sunset 2026-08-23 valid)
- All 8 R1.3 Rule 9 candidate snapshots commit-tracked under `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/`
