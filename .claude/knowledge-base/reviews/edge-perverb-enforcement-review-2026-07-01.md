# Review — edge-perverb-enforcement (M11, ROADMAP-edge-integration)

**Date:** 2026-07-01
**Slug:** edge-perverb-enforcement · **milestone_id:** M11
**Diff:** `f99a57f..HEAD` (4 code commits: T1.1, T2.1/T2.2, T3.1/T3.2, review-fix)
**Verdict:** **READY_TO_MERGE**

## Specialist agents (5, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| architecture | ARCH_CLEAN | 1 LOW (fixed), 2 INFO |
| test-auditor | ~~TESTS_GAPS (1 MEDIUM)~~ → **RESOLVED** | 1 MEDIUM (fixed) |
| wiring + cross-validation | WIRING_XVAL_CLEAN | 1 INFO |
| security / auth | ~~SECURITY_ISSUES (1 MEDIUM)~~ → **RESOLVED** | 1 MEDIUM (fixed), 1 LOW, 2 INFO |
| parsimony + changelog + git | PARSIMONY_CLEAN | 2 INFO |

## Severity matrix (post-fix)

| Sev | Finding | Resolution |
|---|---|---|
| ~~MEDIUM~~ | Completeness net covered only the SCOPE axis — admin surfaces were prefix-allowlisted with no assertion they carry `requireRole`; un-gating an admin verb would pass CI | **FIXED** — added `ROLE_GUARD_MARKER` on `requireRole`; completeness now asserts each role-gated route carries the role marker (not prefix-trusted) + positive/negative role controls. |
| ~~MEDIUM~~ | Matrix proved guard PRESENCE but not verb-CORRECTNESS on the plan's flagged edges (`PUT /file`→write, `answers-stream`→read); a wrong-scope regression would pass both tests | **FIXED** — matrix now asserts read-key 403 on `PUT /file`, read-key not-403 on `answers-stream`, write-key 403 on documents+webhook DELETE. |
| ~~LOW~~ | `requireScopeOnPrincipal(required: string)` — a scope typo compiles (silent 403) | **FIXED** — param typed `RagScope` (`rag:read\|write\|delete\|admin`); a typo now fails compile. |
| LOW | Guards rely on `bearerAuth` mount-ordering for fail-closed (getPrincipal synthesizes a default owner) | Accepted — pre-existing M10 behavior, consistent with `requireRole`; every data route is under `/v1/*` where `bearerAuth` runs first (401/503) and the completeness test pins that. Optional hardening (guards self-401 on missing Principal) noted for a future slice. |
| INFO | Invariant #6 (hermetic ForwardAuth e2e / cross-tenant proof through the REAL edge) not in this repo | By design — owned by **M18** (hermetic e2e KEYSTONE) per ROADMAP-edge-integration. M11 is the application half; #6 is tracked downstream. |
| INFO | `rag:admin` scope carried (M10 parity) but unconsumed — key lifecycle is role-gated | Recorded — the platform credential reaches `/v1/api_keys` via its role axis; `rag:admin` becomes load-bearing when M12 adds the scope-gated mint surface. |

No BLOCKER, no HIGH, no MEDIUM (post-fix).

## Invariant conformance (theo-data/CLAUDE.md)

- **#4 per-verb scope + least privilege (NIST AC-6):** every data route enforces its verb; `platform-admin` → 403 on every data verb (proven, not vacuous — `scopeSatisfies(['rag:platform-admin'],'rag:read')===false`). ✓
- **#3 resolve Principal, never trust body:** guard reads `getPrincipal(c)`, never the request body. ✓
- **#5 fail-closed:** `bearerAuth` at `/v1/*` returns 401/503 before any guard; 401 precedes 403 (no info leak). ✓
- **CWE-441 data half:** all 31 data routes gated; the previously-ungated `/v1/webhook_endpoints` (ZERO authz) now enforces per-verb — a real hole closed. ✓
- **No downgrade (ADR D2):** `/v1/members`, `/v1/api_keys`, `/v1/analytics` stay `requireRole('admin')`; a member-role data key → 403 on all three. ✓

## Coverage Matrix — 6/6 DoD items delivered

Cross-validation agent hand-checked every route against the blueprint table — zero verb mismatches, zero gaps. `requireScopeOnPrincipal`/`SCOPE_GUARD_MARKER`/`ROLE_GUARD_MARKER` all have real callers (no dead exports); no `as any`/`@ts-ignore` bypass. Zero new runtime dependency (Rule 9: guard copied verbatim from theo-memory).

## Gates (final)

- `pnpm --filter @usetheo/rag-api test` — **PASS** (704 total; 32 M11 tests: 14 unit + 8 completeness + 10 matrix)
- `pnpm --filter @usetheo/rag test` — **PASS**
- `pnpm -r typecheck` — **PASS**
- `pnpm -r lint` — **0 errors**
- `run_validation.py edge-perverb-enforcement` — **exit 0** (code_quality PASS, 0 hard caps)
- git: commits on `develop`, none on `main`, no Co-Authored-By, no secrets.

## Verdict

**READY_TO_MERGE** — no BLOCKER, 0 HIGH; both MEDIUMs (role-axis completeness + verb-correctness) and the LOW (typed scope) were fixed in-cycle. The completeness test is now a genuine build-failing guarantee on BOTH the scope and role axes. Ready for `/release`.
