# Deps Audit: r1-4-retrievers

**Date:** 2026-06-03
**Mode:** plan-bound:r1-4-retrievers
**Verdict:** **PASS_WITH_CAVEATS** (cap 89 on `/plan-confidence` — same band as R1.1/R1.2/R1.3; pre-existing CVEs downgraded via allowlist)
**Hard caps triggered:** none (pre-existing GHSA-67mh-4wv8-2f99 cluster fully allowlisted with sunset 2026-08-23 — 81 days remaining)

## Summary

- **Ecosystems detected:** npm (1)
- **Total deps audited:** ~480 (prod ~95 + dev ~370 + optional ~130)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, **4 MEDIUM** (all from one source CVE), 0 LOW
- **Outdated:** 5 MAJOR (all ADR-pinned)
- **Allowlist hits:** **4 active** (all 4 MEDIUMs covered by the GHSA-67mh-4wv8-2f99 cluster entries; sunset 2026-08-23 still valid)
- **Auditor coverage:** `npm audit` ran clean, `npm outdated` ran clean, `osv-scanner` NOT installed (informational; npm audit covers GHSA data authoritatively; no HIGH/CRIT untestable surface)

## R1.4 plan-introduced changes (focus of this audit)

| Action | Package | Plan version | Audit status | Rule 9? | Verdict |
|---|---|---|---|---|---|
| **NEW** | `pgvector` | `^0.2.x` | ✅ Clean — verified `gh api repos/pgvector/pgvector-node`: MIT, 438 stars, last update 2026-05-31. Zero new transitive deps to TheoRag (`pg` already present). | ✅ Blueprint Q8 — 3 alternatives evaluated with snapshots: `@langchain/community/vectorstores/supabase` (REJECT — stack break + ~30 transitive), inline `vectorToSql` continuation (REJECT — maintenance burden), `postgres.js`/`kysely` driver swap (REJECT — `pg` locked). Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-4-retrievers/{98b148aa0c15470b,9006fa04960630b0}.md`. | **PASS** |

**No bumps, no removals.** R1.4 only ADDS `pgvector` to `dependencies`.

**R1.4-specific verdict (changes only): PASS** — no new CVEs; `pgvector` is a clean MIT-licensed maintained encoder library; Rule 9 honored.

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — 4× MEDIUM (carryover from R1.2/R1.3 cycle)

- **Source CVE:** `esbuild ≤ 0.24.2` dev-server-request-leak (CWE-346, CVSS 5.3)
- **Manifestation paths:**
  - `esbuild` (transitive)
  - `@esbuild-kit/core-utils` (transitive)
  - `@esbuild-kit/esm-loader` (transitive)
  - `drizzle-kit ^0.31.0` (direct devDep)
- **Allowlist status:** ALL 4 covered by entries in `.claude/rules/deps-audit-allowlist.txt` — sunset `2026-08-23` (81 days remaining as of 2026-06-03)
- **Allowlist rationale:** drizzle-kit is CLI-only (db:push, db:generate); no esbuild dev-server invoked; production bundle excludes drizzle-kit (devDep). Fix requires drizzle-kit upstream to migrate to tsx (tracked at drizzle-orm GitHub).
- **R1.4 plan impact:** NONE. R1.4 does not touch drizzle-kit, esbuild, or any related dep.

**Per golden rule:** allowlisted MEDIUM downgrades by one severity level (MEDIUM → LOW). Worst remaining finding for R1.4: LOW → PASS_WITH_CAVEATS (cap 89).

## Outdated (non-vulnerable)

| Package | Current | Latest | Delta | R1.4 impact |
|---|---|---|---|---|
| `@paralleldrive/cuid2` | 2.3.1 | 3.3.0 | MAJOR | ADR-pinned R0.1 D2 + D10; not in R1.4 scope |
| `@types/node` | 20.19.41 | 25.9.1 | MAJOR | dev type-only; not in R1.4 scope |
| `eslint` | 9.39.4 | 10.4.1 | MAJOR | dev tooling; not in R1.4 scope |
| `typescript` | 5.9.3 | 6.0.3 | MAJOR | dev tooling; not in R1.4 scope |
| `zod` | 3.25.76 | 4.4.3 | MAJOR | ADR-pinned R0.1 D10 (`~3.25`); not in R1.4 scope |

R1.4 introduces NO new outdated debt.

Note: R1.3's openai bump entry no longer appears (R1.3 fixed it). Net delta vs R1.3 audit: same 5 outdated entries minus openai.

## Plan validation (Mode 2)

Cross-reference of every declared dep in R1.4 plan's `## Dependencies` section:

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `pg` | Existing | ^8.13.0 ✅ | ✅ | n/a | OK |
| `drizzle-orm` | Existing | ^0.45.0 ✅ | ✅ | n/a | OK |
| `zod` | Existing | ^3.25.0 ✅ | ✅ (outdated MAJOR but ADR-pinned R0.1 D10) | n/a | OK |
| `@usetheo/rag/embedders` (internal) | Existing | own subpath ✅ (R1.3 shipped) | n/a (internal) | n/a | OK |
| `@usetheo/rag/contract/*` (internal) | Existing | own subpath ✅ (R0.1 shipped) | n/a (internal) | n/a | OK |
| `pgvector` | NEW | n/a (to add) | ✅ — registry-confirmed (gh api repos/pgvector/pgvector-node: MIT, 438 stars, last update 2026-05-31, zero new transitive deps) | ✅ — 3 alternatives evaluated with explicit REJECT rationales + snapshot citations | OK |

**Plan validation PASS** — all rows OK; pgvector NEW dep is well-formed Rule 9 with explicit version + alternative evaluation.

## Verdict rationale

**PASS_WITH_CAVEATS** per `deps-audit-golden-rule.md § Severity rubric`:

- R1.4 introduces **zero new CVEs**.
- R1.4 `pgvector` NEW dep is clean (MIT, maintained, zero new transitive deps).
- The 4 MEDIUM CVEs in drizzle-kit chain are **fully allowlisted** (GHSA-67mh-4wv8-2f99 cluster) with valid sunset 2026-08-23. Downgrade applies per golden rule (MEDIUM → LOW); worst remaining finding = LOW → PASS_WITH_CAVEATS (cap 89).
- **No action required** for R1.4 plan to proceed to `/plan-confidence`.

**Honest cap context:** the cap 89 reflects inherited drizzle-kit chain debt; identical band to R1.1/R1.2/R1.3 outcomes. The allowlist sunset 2026-08-23 will require human escalation when reached (re-audit; verify drizzle-kit upstream migration to tsx OR extend allowlist with new ADR).

## Recommended next steps

1. **Proceed with `/plan-confidence r1-4-retrievers`** — verdict PASS_WITH_CAVEATS (cap 89) consumed; no plan changes required.
2. **Absorb R1.4 edge-case-plan MUST FIX items in parallel** — 6 ECs surfaced (EC-1 dogfood gate redesign; EC-2 SQL injection via metadata key; EC-3 dim mismatch guard; EC-4 NOT IMPLEMENTED knobs; EC-5 numeric cast safety; EC-6 ZodError wrap). All are structural (validation, plan consistency), NOT dep-related.
3. **No allowlist update needed** — pre-existing entries cover R1.4 inherited debt unchanged.
4. **Re-audit at 2026-08-23 sunset** — verify if drizzle-kit upstream migrated to tsx; if not, escalate or extend allowlist with new ADR.

## Auditor coverage gaps

- **`osv-scanner` not installed** — Skipped. Stable identifier `auditor_unavailable_osv-scanner` reported informationally but does NOT cap because:
  - npm ecosystem covered authoritatively by `npm audit` (GHSA data)
  - No HIGH/CRITICAL findings exist (0 + 0)
  - Per golden rule §"Auditor unavailable, ecosystem present" the cap kicks in WHEN HIGH/CRIT untestable; not applicable here

## Audit trail

- `npm audit --json` extracted; 4 MEDIUM from GHSA-67mh-4wv8-2f99 cluster (drizzle-kit chain)
- `npm outdated --json` extracted; 5 MAJOR outdated entries (none in R1.4 scope)
- `gh api repos/pgvector/pgvector-node` confirmed: MIT, 438 stars, last update 2026-05-31
- Allowlist entries verified at `.claude/rules/deps-audit-allowlist.txt` (4 entries with sunset 2026-08-23 valid)
- Rule 9 snapshots commit-tracked under `.claude/knowledge-base/discoveries/snapshots/r1-4-retrievers/` (5 snapshots total; 2 specific to pgvector: 98b148aa0c15470b + 9006fa04960630b0)
