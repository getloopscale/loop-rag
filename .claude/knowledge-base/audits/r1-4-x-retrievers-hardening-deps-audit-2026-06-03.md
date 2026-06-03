# Deps Audit: r1-4-x-retrievers-hardening

**Date:** 2026-06-03
**Mode:** plan-bound (`r1-4-x-retrievers-hardening`)
**Verdict:** **PASS**
**Plan-confidence cap:** none
**Hard caps triggered:** (none)

## Summary

- **Ecosystems detected:** npm (only)
- **Total deps audited:** 462 (direct prod: 10, direct dev: ~10, transitive: 442)
- **Vulnerabilities found:** 0 CRITICAL, 0 HIGH, 4 MEDIUM (npm: "moderate"), 0 LOW
- **Outdated:** 5 MAJOR, 0 MINOR, 0 PATCH (direct only — `npm outdated` does not report transitives)
- **Allowlist hits:** 0 active, 0 expired (allowlist file empty / non-existent)
- **Auditor coverage:**
  - `npm audit`: **ran** (npm 11.12.1)
  - `npm outdated`: **ran**
  - `osv-scanner`: **NOT installed** — gap reported honestly; plan introduces zero new deps so `osv-scanner` cross-check carries no marginal value for THIS plan. Recommended to install before the next plan that introduces deps. Stable identifier `auditor_unavailable_osv-scanner` does NOT cap because no untested HIGH/CRITICAL exposure exists.

## Plan declared dependencies

Per `.claude/knowledge-base/plans/r1-4-x-retrievers-hardening-plan.md § Dependencies`:

- **Existing — use as-is:** "All R0.x + R1.1 + R1.2 + R1.3 + R1.4 subpaths consumed as-is."
- **New — to be introduced:** (none)
- **Removed:** (none)

R1.4.x is a polish slice. Zero new deps, zero removed deps, zero version bumps proposed.

## Vulnerabilities (sorted by severity)

### MODERATE × 4 — all in dev-only transitive chain `drizzle-kit@0.31.10`

**Root cause:** `drizzle-kit@0.31.10` (devDependency, direct) bundles an outdated `@esbuild-kit` chain that drags `esbuild@0.18.20`.

#### GHSA-67mh-4wv8-2f99 — `esbuild` `<=0.24.2` (CVSS 5.3 MODERATE)

- **Affected version:** `esbuild@0.18.20` reachable via `drizzle-kit → @esbuild-kit/esm-loader@2.6.5 → @esbuild-kit/core-utils@3.3.2 → esbuild@0.18.20`
- **Vulnerability:** dev server CORS misconfiguration allows any website to send requests to the dev server and read the response (CWE-346 Origin Validation Error)
- **Reachability:** dev tooling ONLY (`drizzle-kit` runs locally during schema generation; never in production runtime / shipped lib)
- **Fixed in:** `esbuild >= 0.25.0` (upstream); fix requires drizzle-kit to bump its bundled `@esbuild-kit` chain. Multiple newer top-level `esbuild` versions ARE present in the tree (0.25.12, 0.28.0) pulled by vitest + tsx — the vulnerable one is sequestered in `drizzle-kit/node_modules/.../esbuild`.
- **`npm audit` fix-suggestion contradiction:** report suggests `drizzle-kit@0.18.1 (isSemVerMajor)` which would DOWNGRADE us from 0.31.10. This is a known `npm audit` resolver pathology (chooses earliest version without the vuln by walking constraints backward). Ignore the suggestion.
- **Recommended action:** WAIT for drizzle-kit upstream to bump `@esbuild-kit` (tracking: drizzle-team/drizzle-orm issues). Not blocking R1.4.x.
- **Plan reference:** N/A — `drizzle-kit` is NOT declared by R1.4.x as a new or bumped dep.

#### `@esbuild-kit/core-utils` — moderate (carries the esbuild vuln upward)
- Same root cause as above. Same resolution path.

#### `@esbuild-kit/esm-loader@2.6.5` — moderate (carries upward)
- Same root cause. Same path.

#### `drizzle-kit@0.31.10` — moderate (effective root via bundled chain)
- Direct dev dependency in `package.json` (`"drizzle-kit": "^0.31.0"`).
- Vulnerability surfaces because of bundled `@esbuild-kit` — not because of drizzle-kit's own code.
- Dev-only, not in production runtime.

## Outdated (non-vulnerable; informational)

All 5 are direct deps and all MAJOR bumps. NOT proposed by this plan; reported for awareness.

### `@paralleldrive/cuid2` — `2.3.1` → `3.3.0` (MAJOR)
- **Used by:** `IdSchema(prefix)` runtime guard per R0.1 ADR D2 + D10
- **Risk:** MAJOR bump may change ID format / regex; would invalidate every existing collection_id / document_id / chunk_id in the DB
- **Diff suggestion:** OMITTED — MAJOR breaking change deserves its own ADR + migration plan

### `@types/node` — `20.19.41` → `25.9.1` (MAJOR — types package follows Node major)
- **Used by:** TypeScript type resolution
- **Risk:** strict-mode signature changes; could surface new TS errors
- **Recommendation:** bump only when Node runtime bumps; `CLAUDE.md` pins `Node >=20` so 20.x types are correct

### `eslint` — `9.39.4` → `10.4.1` (MAJOR)
- **Used by:** lint stage of `/implement` validation gate
- **Recommendation:** evaluate via separate plan; `typescript-eslint 8` must support ESLint 10 first

### `typescript` — `5.9.3` → `6.0.3` (MAJOR)
- **Used by:** entire codebase
- **Risk:** strict mode changes; possible breaking changes in type inference
- **Recommendation:** out of scope for hardening slice; evaluate separately

### `zod` — `3.25.76` → `4.4.3` (MAJOR)
- **Used by:** ALL contract schemas (`src/core/**`, `RetrieveParamsSchema`, etc.)
- **Risk:** zod 4 has breaking changes to parsing pipeline; very high blast radius
- **Recommendation:** out of scope for hardening slice; project-level ADR required (also `@usetheo/memory` likely pins zod 3 too)

**Stale-density check:** 5 outdated MAJOR / ~20 direct deps = 25% < 50% threshold → `soft_floor_stale_deps_density` does NOT trigger.

## Lockfile observations

- Only `package-lock.json` present; no `yarn.lock` / `pnpm-lock.yaml` → `soft_floor_multiple_lockfiles` does NOT trigger.
- `npm ls` surfaced an `esbuild@0.25.12` invalid-peer warning from `vitest@4.1.8 → vite@8.0.16` (range mismatch). Cosmetic; does NOT introduce a new vulnerability path. Not a `soft_floor_lockfile_drift` trigger (rule targets manifest-vs-lockfile divergence, not transitive peer-range mismatches).

## Plan validation (Mode 2)

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| (none — slice declares zero new/bumped/removed deps) | — | n/a | n/a | n/a | **OK** |

All R0.x → R1.4 existing subpath consumers are already validated by their own deps-audits at slice time. R1.4.x consumes them as-is; nothing to re-audit.

## Stable identifiers triggered

(empty) — no caps fired.

## Recommended next steps

1. **PROCEED** with `/plan-confidence r1-4-x-retrievers-hardening` — no deps-audit blocker.
2. **OUT OF SCOPE for R1.4.x — track separately:**
   - `drizzle-kit` `@esbuild-kit` chain MODERATE — wait for upstream fix; monitor via Renovate/Dependabot.
   - 5 MAJOR outdated deps — each deserves its own ADR + plan (zod 4 + typescript 6 + eslint 10 + @types/node 25 + cuid2 3) when prioritized.
3. **Tooling debt to fix before the NEXT plan that introduces deps:**
   - Install `osv-scanner` locally (`brew install osv-scanner` or `go install github.com/google/osv-scanner/cmd/osv-scanner@latest`) — provides cross-ecosystem second opinion to `npm audit`.

## Audit trail

- Auditor versions: `npm@11.12.1` (Node v20.19.2)
- Run timestamp: 2026-06-03 UTC
- Source manifest: `package.json` @ commit `9562819` (post v1.1 absorption)
- Source lockfile: `package-lock.json` @ same commit
- Plan source: `.claude/knowledge-base/plans/r1-4-x-retrievers-hardening-plan.md` v1.1
