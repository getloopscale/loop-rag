# Deps Audit: r1-5-x-pipeline-review-caveats

**Date:** 2026-06-04
**Mode:** plan-bound:r1-5-x-pipeline-review-caveats
**Plan:** `.claude/knowledge-base/plans/r1-5-x-pipeline-review-caveats-plan.md` v1.1
**Verdict:** **PASS** (4 MODERATE allowlisted carry-overs from R1.5; zero new deps)
**Hard caps triggered:** (none)

## Summary

- Ecosystems detected: **npm** (`package.json` + `package-lock.json`)
- Other ecosystems: (none — no Python/Rust/Go manifests in repo)
- Plan declares: 0 NEW deps + 0 version bumps + 0 removals
- Total vulnerabilities found: **4 MODERATE** (all 4 in allowlist with active sunset 2026-08-23)
- Outdated: not surveyed (out of scope for cleanup slice — same dep set as R1.5)
- Allowlist hits: **4 active** (none expired)
- Auditor coverage: { npm-audit: ran, npm-outdated: skipped (no version bumps in slice), osv-scanner: skipped (binary not installed; npm-audit covers GHSA-67mh-4wv8-2f99 authoritatively) }

## Vulnerabilities (sorted by severity)

### GHSA-67mh-4wv8-2f99 — MODERATE × 4 (transitive chain via drizzle-kit)

Same 4-entry chain documented in R1.5 deps audit (`r1-5-pipeline-orchestrator-deps-audit-2026-06-04`) and R1.4.x.2 / R1.4.x.1 / R1.4 precedents. **All 4 in active allowlist** (sunset 2026-08-23):

| Package | Range | CVE ID | Severity (effective after allowlist) |
|---|---|---|---|
| `esbuild` | `<=0.24.2` | GHSA-67mh-4wv8-2f99 | LOW (downgraded from MODERATE per allowlist) |
| `@esbuild-kit/core-utils` | `*` | GHSA-67mh-4wv8-2f99 | LOW |
| `@esbuild-kit/esm-loader` | `*` | GHSA-67mh-4wv8-2f99 | LOW |
| `drizzle-kit` | `^0.31.0` | GHSA-67mh-4wv8-2f99 | LOW |

- **Fixed in:** drizzle-kit ≥ 0.18.1 (MAJOR downgrade — semver-incompatible per `npm audit`'s `isSemVerMajor: true`)
- **Path:** root → drizzle-kit (devDep only) → @esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild
- **Allowlist rationale (active):** drizzle-kit usage is CLI-only (`db:push` / `db:generate`); no dev-server is spun up; production bundle does NOT include esbuild or drizzle-kit (devDep). Fix requires drizzle-kit upstream to migrate to tsx. Sunset 2026-08-23 (~10 weeks).
- **R1.5.x slice impact:** NONE — this slice introduces zero new deps and does not bump drizzle-kit. Carry-over allowlist applies.

## Outdated (non-vulnerable)

Not surveyed — this slice introduces zero version changes by design (ADR D4 from R1.5 still applies per plan `## Dependencies > New: (none)`).

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `pg ^8.13.0` | Existing | yes (matches lockfile) | yes (no CVE on this version) | n/a (existing) | OK |
| `vitest 4.x` | Existing | yes (matches lockfile) | yes | n/a (existing) | OK |
| (all R0.x-R1.5 deps) | Existing — unchanged | yes (no bumps in slice) | 4 MODERATE allowlisted | n/a | OK |
| (none) | New | — | — | — | — |

Plan `## Dependencies` section: present and well-formed (Existing / New / Removed sub-tables all populated honestly).

## Recommended next steps

1. **No diff suggestions to apply** — slice introduces zero new deps; no version bumps; the 4 MODERATE carry-overs are within active allowlist sunset.
2. Verify allowlist sunset (2026-08-23) is still ≥ 30 days away — confirmed (~10 weeks remaining at date of audit).
3. Proceed with `/plan-confidence r1-5-x-pipeline-review-caveats`.

## Cross-cycle context

- R1.5 deps-audit (`r1-5-pipeline-orchestrator-deps-audit-2026-06-04`) returned PASS with the same 4-entry carry-over.
- R1.4.x.2 deps-audit returned PASS with same shape.
- R1.4.x.1 deps-audit returned PASS with same shape.
- This audit is a **continuation** of the established carry-over pattern — no new investigation required.
