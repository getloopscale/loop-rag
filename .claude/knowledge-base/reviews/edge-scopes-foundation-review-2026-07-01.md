# Review — edge-scopes-foundation (M10, ROADMAP-edge-integration)

**Date:** 2026-07-01
**Slug:** edge-scopes-foundation · **milestone_id:** M10
**Diff:** `b7abbeb..HEAD` (5 commits: T1.1, T2.1, T3.1/T3.2, review-fix, TS4111-fix)
**Verdict:** **READY_TO_MERGE**

## Specialist agents (5, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| architecture | ARCH_CLEAN | 2 INFO |
| test-auditor | ~~TESTS_GAPS (1 HIGH)~~ → **RESOLVED** | 1 HIGH (fixed), 1 LOW, 1 INFO |
| wiring + cross-validation | WIRING_XVAL_CLEAN | 2 INFO |
| security / auth | SECURITY_CLEAN | 1 LOW (forward), 4 INFO |
| parsimony + changelog + git | PARSIMONY_CLEAN | 1 LOW (forward), 5 INFO |

## Severity matrix (post-fix)

| Sev | Finding | File | Resolution |
|---|---|---|---|
| ~~HIGH~~ | T3.2 dev-mode + getPrincipal default-site scope tests missing (only legacy site covered) | `middleware/auth.test.ts` | **FIXED** — commit adds both tests (getPrincipal default + dev-mode default → RAG_DATA_SCOPES, none-grants-admin). 10/10 green. |
| LOW | pg row-map `r.scopes → resolveScopes` wiring untested at unit level (needs Postgres/integration) | `api-key-pg-verifier.ts:70` | Accepted — `resolveScopes` itself has 6 unit tests; the 1-line wiring is exercised in the env-gated integration suite. |
| LOW | `resolveScopes` casts array elements unchecked (`as string[]`); `Array.isArray` guards the container only | `scope-hierarchy.ts:42` | **Carry-forward to M12** — not exploitable in M10 (no untrusted writer; a mixed array *denies* every verb via `scopeSatisfies`, never escalates — fails closed). Harden to `raw.every(x => typeof x === 'string')` when M12 opens the mint write path. |
| LOW | `scopeSatisfies` exported with no production caller yet | `scope-hierarchy.ts:50` | Accepted — the M11 (per-verb) consumer arrives next milestone; tested (D1 dead-code won't fire); Rule-9 whole-module copy. Watch for a `soft_cap_orphan_export_ts` in a later `/code-quality` D3. |

No BLOCKER, no HIGH (post-fix), no MEDIUM.

## Invariant conformance (theo-data/CLAUDE.md)

- **Least privilege (NIST AC-6):** `rag:platform-admin ⊇ rag:admin` ONLY; never a data verb. `RAG_DATA_SCOPES` admin-free. ✓ (M11 mounts the guard.)
- **Two axes (ADR D3):** legacy/dev/NULL keys get data scopes, no admin on the scope axis; role gates management. ✓
- **No-widen:** explicit `['rag:read']` and `[]` honored verbatim (M12 limited keys). ✓
- **Fail-closed (#5):** 503-on-throw / 401-on-null / empty-key deny paths unchanged. ✓
- **Non-destructive migration:** `0010` adds nullable jsonb, no default, no backfill SQL, metadata-only. ✓

## Coverage Matrix — 5/5 DoD items delivered

All plan DoD items map to real, matching code (cross-validation agent confirmed each). Zero new runtime dependency (Rule 9: scope-hierarchy copied verbatim from theo-memory). CHANGELOG `[Unreleased]` has the M10 entry + the stale `E0–E10` line corrected to `M10–M20`.

## Gates (final)

- `pnpm --filter @usetheo/rag-api test` — **PASS** (687 tests, +10 M10)
- `pnpm --filter @usetheo/rag test` — **PASS** (529)
- `pnpm -r typecheck` — **PASS** (all 6 construction sites enumerated by the REQUIRED field)
- `pnpm -r lint` — **0 errors**
- `run_validation.py edge-scopes-foundation` — **exit 0** (code_quality PASS, 0 hard caps)
- git: 5 commits on `develop`, none on `main`, no Co-Authored-By, no secrets.

## Verdict

**READY_TO_MERGE** — no BLOCKER, 0 HIGH (the one HIGH was fixed in-cycle), remaining LOWs are forward-looking hardening tracked to M11/M12. Ready for `/release`.
