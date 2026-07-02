# Review — edge-admin-mint (M12, ROADMAP-edge-integration)

**Date:** 2026-07-01
**Slug:** edge-admin-mint · **milestone_id:** M12
**Diff:** `7acd869..HEAD` (5 code commits: T1.1, T2.1, T3.1, T4.1/T4.2, review-fix)
**Verdict:** **READY_TO_MERGE**

## Specialist agents (5, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| architecture | ARCH_ISSUES → **RESOLVED** | 2 MEDIUM (fixed), 2 LOW |
| test-auditor | TESTS_GAPS → **RESOLVED** | 1 HIGH (fixed), 2 MEDIUM (fixed), 1 LOW (fixed) |
| security / auth | **SECURITY_ISSUES → RESOLVED** | 1 BLOCKER (fixed), 1 HIGH (fixed), 2 MEDIUM (fixed), I1–I4 confirmed safe |
| wiring + cross-validation | WIRING_XVAL_CLEAN | 2 INFO |
| parsimony + changelog + git | PARSIMONY_CLEAN | 1 LOW, 1 INFO |

## Severity matrix (post-fix)

| Sev | Finding | Resolution |
|---|---|---|
| ~~BLOCKER~~ | **rotate bypassed anti-escalation** — a `rag:admin` key could rotate a platform-admin-scoped key and receive a `rag:platform-admin` credential (privilege escalation) | **FIXED** — rotate now calls the single `mintForbiddenReason()` gate with the re-minted scopes; a `rag:admin` caller rotating a platform-admin key → 403. Test added (B1). |
| ~~HIGH~~ | **rotate defeated bootstrap single-use** — an unconsumed bootstrap principal could mint unlimited keys via rotate (never flipping `consumed`) | **FIXED** — the bootstrap subject is now MINT-ONLY: `resolveTargetWs` rejects `BOOTSTRAP_SUBJECT` on GET/DELETE/rotate (403). Test added. |
| ~~MEDIUM~~ | bootstrap principal was an over-broad, unconsumed cross-tenant master on GET/DELETE | **FIXED** — same mint-only guard closes it. |
| ~~MEDIUM~~ | `workspace_id` accepted with no length/format validation (unbounded rows in the tenancy table) | **FIXED** — validated `/^[A-Za-z0-9_-]{1,64}$/` (422 otherwise). Test added (M2). |
| ~~MEDIUM~~ (arch) | `BOOTSTRAP_SUBJECT` in the pg-verifier module coupled the handler to the PG driver | **FIXED** — moved to the pure `auth-verifier.ts`; pg-verifier re-exports; handler imports from the pure module. |
| ~~MEDIUM~~ (arch) | foreign-workspace anti-escalation duplicated (DRY on security logic) | **FIXED** — one `mintForbiddenReason()` used by POST + rotate; one `resolveTargetWs` for GET/DELETE/rotate. |
| ~~HIGH~~ (test) | role-pin (user_id=null → member) proven only as two stub-disconnected halves | **FIXED** — env-gated PG integration test mints then resolves through the REAL verifier and asserts `role==='member'`. |
| ~~MEDIUM~~ (test) | "concurrent" double-mint was sequential | **FIXED** — `Promise.all` two racing bootstrap POSTs → exactly one 201, one 403. |
| ~~MEDIUM~~ (test) | EC-2 PG workspace-upsert untested | **FIXED** — env-gated PG integration test mints for a not-yet-seeded workspace, asserts no FK error + the workspace row exists. |
| ~~LOW~~ (test) | DELETE/rotate foreign `?workspace_id` unasserted | **FIXED** — asserted 403 across GET/DELETE/rotate. |
| LOW (arch) | rotate of a null-scopes (legacy) key mints an empty-scope key | Accepted — minted keys always carry scopes; a legacy key rotated → zero-access key (safe, fail-closed). Documented. |
| LOW (parsimony) | consume-first burns the bootstrap on a mint failure (vs theo-memory's atomic tx) | Accepted — documented operator reset; consume-first prevents the double-mint (the security-critical property). |

No BLOCKER, no HIGH, no MEDIUM (post-fix).

## Security invariant conformance — confirmed safe by the adversarial reviewer (I1–I4)

- **Role pin (#3):** minted keys set `user_id=null`; the verifier leftJoin can never match NULL → role `member`; the body cannot inject `user_id` (`MintApiKeyInput` has none). Now also proven end-to-end (PG integration).
- **Anti-escalation (#4):** `scopeSatisfies` honors only `platform-admin ⊇ admin`; a `rag:admin` key satisfies neither the foreign-ws nor the platform-admin-scope gate — on POST **and** rotate.
- **Bootstrap (#5):** compare-and-set single-flip (proven concurrently); constant-time token compare; empty/unset → fail-closed; consumed → 401; mint-only.
- **Tenancy isolation (#2):** every mint/list/revoke/rotate scoped by the resolved target workspace; foreign id → 404, foreign `?workspace_id` → 403.
- **Raw key (#6):** `rag_live_*` returned once; only the SHA-256 hash stored.

## Coverage Matrix — 5/5 DoD items delivered

Wiring agent hand-confirmed all 5 ROADMAP M12 DoD items map to real code; the M11 router-completeness test passes with the new `/v1/admin/keys*` routes (scope-gated, no allowlist change); no dead exports; no `as any`/`@ts-ignore`. Zero new runtime dependency (Rule 9: bootstrap-store copied verbatim from theo-memory).

## Gates (final)

- `pnpm --filter @usetheo/rag-api test` — **PASS** (732 total; M12: bootstrap-store 5, schema 2, store mint 3, bridge 4, contract 16, + env-gated PG integration)
- `pnpm --filter @usetheo/rag test` — **PASS**
- `pnpm -r typecheck` — **PASS** · `pnpm -r lint` — **0 errors**
- `run_validation.py edge-admin-mint` — **exit 0** (code_quality PASS, 0 hard caps)
- git: 5 commits on `develop`, none on `main`, no Co-Authored-By, no secrets (bootstrap token env-only).

## Verdict

**READY_TO_MERGE** — the adversarial security review found a real privilege-escalation path (rotate) and a bootstrap-bypass; both, plus every MEDIUM (bootstrap scope, workspace_id validation, arch coupling/dedup) and the test-completeness gaps (role-pin e2e, concurrency, EC-2), were fixed in-cycle. The mint surface now enforces least-privilege on every route with a single authoritative anti-escalation gate. Ready for `/release`.
