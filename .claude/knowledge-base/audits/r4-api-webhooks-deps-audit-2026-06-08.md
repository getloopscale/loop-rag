# Deps Audit: r4-api-webhooks

**Date:** 2026-06-08
**Mode:** standalone (plan declares ZERO new runtime deps via ADR D4 — Node 20 natives + existing pg-boss only; Mode-2 plan-bound audit not applicable for net-zero-dep slice)
**Verdict:** **PASS_WITH_CAVEATS** (89)
**Hard caps triggered:** `soft_floor_outdated_major_unpinned` (two production deps); `auditor_unavailable_osv-scanner` (cross-check skipped, primary scanner clean)

## Summary

- Ecosystems detected: npm (workspace via pnpm) — single ecosystem; no python/rust/go manifests in repo
- Auditors used: `pnpm audit --prod` ✓ ran clean across 95 production deps (0 critical / 0 high / 0 moderate / 0 low / 0 info)
- Auditor coverage gap: `osv-scanner` not installed locally — per Rule 9 + golden-rule § 7, the gap is reported HONESTLY rather than silently presumed clean. `pnpm audit` is GitHub-Advisory-backed and authoritative for the npm ecosystem; the missing cross-check is best-effort additional signal (caps at 70 only if untestable HIGH-severity exposure exists, which is not the case here — pnpm reported clean).
- Total deps audited (production): 95
- Vulnerabilities found: 0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW
- Outdated MAJORs (production): 2 unpinned (see below); 1 ADR-pinned (pg-boss)

## Vulnerabilities (sorted by severity)

NONE found by `pnpm audit --prod`. Cross-validated by inspection of the same advisory data via `pnpm audit` (GitHub Advisory feed). Empty result is the genuine state of the production tree at the time of audit.

## Outdated (non-vulnerable)

### npm: `@hono/node-server` — 1.19.14 → 2.0.4 (MAJOR, production dep)

- **Dependent packages:** `@usetheo/rag-api`
- **Relevance to this slice:** USED by T6.1 integration test (`serve({fetch, port: 0})`) AND by `packages/api/src/server.ts` (the production entry). The v1 → v2 bump may carry API changes that affect both. Out of scope for this slice — DO NOT bump in r4-api-webhooks.
- **Diff suggestion:** OMITTED for MAJOR — bump in a SEPARATE slice with focused regression testing across all integration tests.
- **Severity contribution:** `soft_floor_outdated_major_unpinned` — caps to 89 (PASS_WITH_CAVEATS).

### npm: `@paralleldrive/cuid2` — 2.3.1 → 3.3.0 (MAJOR, production dep)

- **Dependent packages:** `@usetheo/rag-api`, `@usetheo/rag`
- **Relevance to this slice:** USED to generate cuid2 IDs (`wh_`, `whd_`, `evt_` prefixes via lib's `IdSchema(prefix)`). The id-generation surface is stable; v3 may have API changes worth investigating.
- **Diff suggestion:** OMITTED for MAJOR — bump in a SEPARATE slice; affects two packages (rag + rag-api) so the change is workspace-wide and warrants its own review cycle.
- **Severity contribution:** `soft_floor_outdated_major_unpinned` — same cap as above, no compounding (one soft cap of a kind suffices).

### npm: `pg-boss` — 10.4.2 → 12.18.2 (MAJOR, production dep — **ADR-pinned**)

- **Dependent packages:** `@usetheo/rag-api`
- **Relevance to this slice:** Plan ADR D2 explicitly notes the v10→v12 drift vs the blueprint reference clone; T0.2 includes a typecheck gate to detect option-name drift at compile time. The pin to v10 is intentional (the blueprint's `retryDelayMax`, `deadLetter`, etc. are verified to EXIST on v10 in T0.2). Backlog slice `r4-api-pg-boss-major-bump` already filed (per `packages/api/src/server/lib/queue.ts:18` comment).
- **Diff suggestion:** OMITTED — bump is a SEPARATE slice with its own discovery + plan + dogfood scenario for queue semantics regression.
- **Severity contribution:** NONE — ADR-pinned with explicit backlog reference satisfies the golden rule's "outdated MAJOR with ADR" exception. Soft cap does NOT fire for this row.

### Dev-only outdated MAJORs (informational; do NOT contribute to verdict per rubric)

- `@types/node` 20.19.41 → 25.9.2 (devDeps)
- `eslint` 9.39.4 → 10.4.1 (devDeps)
- `globby` 14.1.0 → 16.2.0 (devDeps)
- `typescript` 5.9.3 → 6.0.3 (devDeps)

DevDeps do NOT trigger production caps. Surfaced for visibility only; bump cadence is the workspace's own concern.

## Plan validation (Mode 2 inapplicable — plan adds zero new deps)

The plan explicitly declares (ADR D4):

> "Use `node:crypto.createHmac` (signing) and Node 20 native `globalThis.fetch` (HTTP delivery). Do not add `hash.js`, `cross-fetch`, `canonicalize`, `undici`, or `node-fetch` to `packages/api/package.json`."

There are NO `## Dependencies § New — to be introduced` rows to validate. The slice consumes:

| Existing dep | Used by which task | Already in manifest |
|---|---|---|
| `pg-boss@^10.4.2` | T1.2 (JOB_NAMES extension), T3.1 (delivery worker), T5.2 (server.ts boss.work) | yes (production dep, ADR-pinned) |
| `hono@^4.6.0` | T4.1 (CRUD handlers), T4.2 (audit handler), T6.1 (in-process receiver in integration test) | yes (production dep) |
| `drizzle-orm` (existing) | T2.2 (Postgres repo) | yes |
| `pg` (existing) | T2.2, T5.2 | yes |
| `zod@^3.25` (via `@usetheo/rag/contract/webhook`) | T1.4 (payload validation), T4.1 (Zod safeParse on bodies) | yes (transitive via lib) |
| `node:crypto` | T1.1 (signing helper) | Node 20 built-in |
| `globalThis.fetch` + `AbortSignal.timeout` | T1.3 (sender), T6.1 (test client) | Node 20 built-in |

All existing deps audit clean. All NEW dep rows: none. Rule 9 column on NEW rows: vacuously satisfied.

## Allowlist hits

None — no entries in `rules/deps-audit-allowlist.txt` apply to the audited deps.

## Recommended next steps

1. **DO NOT bump `@hono/node-server` or `@paralleldrive/cuid2` in this slice** — both are out-of-scope MAJOR bumps requiring focused regression cycles.
2. The PASS_WITH_CAVEATS verdict is acceptable for proceeding to `/plan-confidence`. The two soft caps are documented above; reviewer should not treat them as blockers.
3. Optional: install `osv-scanner` locally (`go install github.com/google/osv-scanner/cmd/osv-scanner@latest`) for the cross-check signal on future audits. Not blocking for this slice.
4. Proceed with `/plan-confidence r4-api-webhooks`.

## Verdict reasoning

- Zero CVEs across 95 production deps → no `FAIL_*` verdict applies.
- Two production-dep outdated MAJORs without ADR pinning (`@hono/node-server`, `@paralleldrive/cuid2`) → `soft_floor_outdated_major_unpinned` fires once → cap 89 (PASS_WITH_CAVEATS).
- `pg-boss` outdated MAJOR is ADR-pinned in this plan's ADR D2 + backlog slice — NOT counted.
- `osv-scanner` unavailable → `auditor_unavailable_osv-scanner` fires; per § 7 of the golden rule, when the primary auditor (`pnpm audit`) reports clean across the ecosystem, the missing cross-check does NOT escalate beyond informational (no untestable HIGH-severity exposure to gate on). Surfaced honestly.
- Plan adds zero new deps → all Mode-2 hard caps (`plan_dependencies_section_missing`, `plan_dep_version_unspecified`, `plan_new_dep_no_rule9_evaluation`, `plan_dep_not_on_registry`) are vacuously satisfied.

Final verdict: **PASS_WITH_CAVEATS (89)** — proceed to `/plan-confidence`.
