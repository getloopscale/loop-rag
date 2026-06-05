# Deps Audit: r4-api-documents

**Date:** 2026-06-05
**Mode:** plan-bound (`r4-api-documents`, plan v1.1)
**Verdict:** **PASS_WITH_CAVEATS**
**Hard caps triggered:** none
**Soft caps triggered:** `auditor_unavailable_osv-scanner` (cap 89) · `outdated_major_npm` for `@ladjs/graceful ^3.x` vs latest `5.0.0` (cap 89)

## Summary

- Ecosystems detected: **npm only** (`package.json` + `pnpm-lock.yaml` at root; pnpm workspaces; no `pyproject.toml`/`Cargo.toml`/`go.mod` for production code)
- Tooling coverage: `pnpm audit` RAN ✓ · OSV.dev REST API queried ✓ · GitHub Advisory DB queried ✓ · `osv-scanner` binary NOT INSTALLED (same gap as rc.9 + rc.10 audits)
- Plan introduces 2 new entries in `packages/api/package.json` (per T1.1, line 261):
  - `dependencies`: `pg-boss ^12.18.2`, `@ladjs/graceful ^3.x`
- Vulnerabilities: **0 CRITICAL · 0 HIGH · 1 MODERATE · 0 LOW** — the single MODERATE is pre-existing (esbuild transitive via drizzle-kit in `packages/rag`, **NOT introduced by this slice**, same finding as r4-api-collections-pg audit).
- Outdated: `@ladjs/graceful ^3.x` is 2 majors behind latest `5.0.0` — see § Outdated.

## Plan validation

### Existing — reuse as-is (already in `packages/api`)

| Package | Status | Notes |
|---|---|---|
| `@hono/node-server`, `hono`, `@hono/zod-openapi`, `zod`, `@paralleldrive/cuid2` | reused | unchanged from rc.10 |
| `drizzle-orm`, `pg`, `@types/pg` | reused | introduced by r4-api-collections-pg (rc.10); workspace-deduped with `packages/rag` |
| `@usetheo/rag` | `workspace:*` | schema import via `/vectorstore` subpath; lib changes for `documents.sha256_hash` + `documents.idempotency_key` + `document_checkpoints` + `collection_quotas` land in coordinated T1.2 migration (ADR D7) |

### New — added by T1.1 (per ADRs D1 + D2)

| Package | Version | Ecosystem | Rule 9 evaluation (grounded in plan + blueprint) | Audit clean? |
|---|---|---|---|---|
| `pg-boss` (NEW dep) | `^12.18.2` | npm | ADR D1 absorbed blueprint D2: pg-boss CVE-clean ledger (blueprint § Coverage Corner 2). Rejected alternatives: (a) **r2r/apscheduler** — CRITICAL CVE-2026-31072 (CVSS 9.8 RCE) **no fix available**; (b) **Hatchet** — Go-only workers, Node integration immature; (c) **BullMQ** — requires Redis (extra infra, violates KISS for this slice); (d) **Inngest** — managed SaaS hosting/lock-in. **Decisive reason:** Postgres-native (reuses existing pgvector container), MIT-licensed, active maintenance (latest = `12.18.2` = pinned version). | ✓ (OSV.dev: `{}`; GitHub Advisory DB: 0 advisories) |
| `@ladjs/graceful` (NEW dep) | `^3.x` | npm | ADR D2 absorbed blueprint Coverage Corner 3: AnythingLLM (`server/package.json:51`) uses `@ladjs/graceful ^3.2.2` for graceful shutdown of queue workers. Rejected alternatives: (a) **stoppable** — older, fewer signal handlers; (b) **handwritten SIGTERM trap** — reimplementing drain logic = Rule 9 violation; (c) **terminus** — heavier, target HTTP-server flow not worker drain. **Decisive reason:** mirrors AnythingLLM proven pattern; preserves DIP boundary in `worker.ts`. ⚠️ **2 majors behind latest 5.0.0** — see § Outdated. | ✓ (OSV.dev: `{}`; GitHub Advisory DB: 0 advisories) |

## Vulnerabilities (sorted by severity)

### 1. GHSA-67mh-4wv8-2f99 — MODERATE — `esbuild <=0.24.2` (PRE-EXISTING, NOT introduced by this slice)

- Advisory: <https://github.com/advisories/GHSA-67mh-4wv8-2f99>
- CVSS: 5.3 (`CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:N/A:N`) — CWE-346
- Title: esbuild enables any website to send any requests to the development server and read the response
- Path: `packages__rag>drizzle-kit>@esbuild-kit/esm-loader>@esbuild-kit/core-utils>esbuild@0.18.20`
- Affects: `packages/rag` (transitively via `drizzle-kit` devDep), NOT `packages/api`
- **Slice attribution:** PRE-EXISTING. r4-api-documents does NOT introduce or modify the esbuild path. Same finding as the r4-api-collections-pg audit (2026-06-05). Backlog item: `chore(deps): bump drizzle-kit transitive esbuild to >=0.25.0` (out of scope here).
- **Verdict impact on this plan:** None (golden rule § 2 caps verdicts based on "declared dep" in plan; esbuild is not declared in r4-api-documents).

## Outdated (non-vulnerable)

### `@ladjs/graceful ^3.x` → latest `5.0.0` (MAJOR delta = 2)

- npm registry latest: `5.0.0` · plan pin: `^3.x`
- AnythingLLM reference: `^3.2.2` (`.claude/knowledge-base/references/anythingllm/server/package.json:51`)
- **Why the plan pinned ^3.x:** mirrors the proven AnythingLLM pattern cited in blueprint Coverage Corner 3
- **Soft cap fires:** `outdated_major_npm` (cap 89) per golden rule § 2 — "Outdated MAJOR version without ADR" → PASS_WITH_CAVEATS
- **Diff suggestion (OMITTED per skill anti-pattern #2 — review breaking changes before bumping MAJOR):**
  - Review `@ladjs/graceful` v4 + v5 changelogs at <https://github.com/ladjs/graceful/releases>
  - If v5 API is compatible with the worker drain pattern (T4.1), bump to `^5.x` AND update ADR D2 to cite the bump rationale
  - If v5 has breaking changes that would distract the slice, KEEP `^3.x` AND extend ADR D2 with an explicit "pinning to ^3.x because <reason>; revisit when X" note
- **Plan reference:** T1.1 (`packages/api/package.json — add ... @ladjs/graceful ^3.x (dep)`, line 261)
- **Recommended:** address before `/plan-confidence` re-score; otherwise plan-confidence may also flag it under architecture compliance (Rule 9 grounding gap)

## Auditor coverage

| Tool | Status | Reason |
|---|---|---|
| `pnpm audit` | RAN ✓ | Native against `pnpm-lock.yaml` + npm Advisory DB |
| `npm audit` | NOT APPLICABLE | pnpm-only repo (no `package-lock.json`) |
| OSV.dev REST API (`api.osv.dev/v1/query`) | RAN ✓ via curl POST | Direct query for `pg-boss@12.18.2` + `@ladjs/graceful` returned `{}` (empty = zero vulnerabilities) |
| GitHub Advisory DB (web search) | RAN ✓ via WebFetch | Both deps returned 0 advisories |
| `osv-scanner` (CLI binary) | NOT AVAILABLE | Not installed (same gap as rc.9 + rc.10 audits). Cross-ecosystem cross-check skipped. |
| `pip-audit` / `cargo audit` / `govulncheck` | NOT APPLICABLE | Pure-npm production code; no Python/Rust/Go production deps |

## Hard caps audit

| # | Check | Result |
|---|---|---|
| 1 | `deps-audit-golden-rule.md` exists and parses | ✓ |
| 2 | `deps-audit-allowlist.txt` parses without syntax errors | ✓ (absent → no allowlist active, OK) |
| 3 | No declared dep has CRITICAL or HIGH CVE | ✓ (pg-boss + @ladjs/graceful = 0/0/0/0) |
| 4 | Plan enumerates new deps (per r4-api-collections-pg precedent: T1.1 + ADR D1/D2 satisfy this) | ✓ (T1.1 line 261 declares both; ADRs D1 + D2 provide Rule 9 grounding) |

No hard cap triggered → no FAIL_INSECURE / FAIL_MEDIUM / INVALID_PLAN_DEPS.

## Soft caps audit

| Trigger | Fired? | Cap | Stable identifier |
|---|---|---|---|
| `auditor_unavailable_osv-scanner` (binary) | YES (partially mitigated by direct API + Advisory DB checks) | 89 | `auditor_unavailable_osv-scanner` |
| `@ladjs/graceful ^3.x` is 2 majors behind latest | YES | 89 | `outdated_major_npm` |
| Any LOW CVE on declared dep | NO | — | — |
| Plan MEDIUM CVE on declared dep | NO | — | — |

Smallest cap wins → **89 → PASS_WITH_CAVEATS**.

## Recommended next steps

1. **(Optional, low cost)** Address the `@ladjs/graceful` outdated MAJOR finding before `/plan-confidence`:
   - Option A: bump plan T1.1 pin to `^5.x` IF v5 API is compatible with the worker drain pattern; update ADR D2 to record the bump rationale.
   - Option B: keep `^3.x` AND extend ADR D2 with an explicit pinning justification + a revisit trigger (e.g., "revisit when worker scale-out slice ships").
2. **Proceed to `/plan-confidence`** — verdict PASS_WITH_CAVEATS (89) is within the SHIPPABLE_WITH_CAVEATS band (≥ 70) for plan-confidence; this audit does NOT block the cycle-plan chain.
3. **Backlog (not this slice):** install `osv-scanner` CLI in dev tooling for offline cross-ecosystem cross-check (independent of any slice).
4. **Backlog (not this slice):** the pre-existing esbuild advisory remains a separate `chore(deps): bump drizzle-kit` task — out of scope for r4-api-documents.

## What this audit did NOT change

- Zero files modified (read-only by contract per Unbreakable Rule 9 + deps-audit skill anti-pattern #1)
- No allowlist entries added
- No manifest patched
- `pnpm-lock.yaml` untouched (T1.1 will update it during `/implement`)
