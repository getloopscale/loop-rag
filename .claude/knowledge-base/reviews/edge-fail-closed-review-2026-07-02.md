# Review — edge-fail-closed (M13, ROADMAP-edge-integration)

**Date:** 2026-07-02
**Slug:** edge-fail-closed · **milestone_id:** M13
**Diff:** `edge-fail-closed` plan-commit..HEAD (T1.1 + review test-strengthening)
**Verdict:** **READY_TO_MERGE**

## Specialist agents (4, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| security / auth (adversarial) | **SECURITY_CLEAN** | 1 LOW (out-of-diff), 2 INFO |
| test-auditor | TESTS_CLEAN | 1 LOW (fixed), 2 INFO |
| wiring + cross-validation | WIRING_XVAL_CLEAN | 1 LOW, 2 INFO |
| parsimony + architecture + changelog + git | PARSIMONY_CLEAN | 1 LOW (deliberate), 1 INFO |

No BLOCKER, no HIGH, no MEDIUM across all four agents.

## What the adversarial security review confirmed (invariant #5 closed)

The reviewer traced **every** `bearerAuth` path under `requireCredential=true` and confirmed **none** reaches
the default-owner collapse without a resolved credential:

| Path | Outcome | Fail-closed? |
|---|---|---|
| exempt (healthz/openapi) | next(), no principal (handlers don't read it) | ✓ |
| no verifier + no apiKey + require | 401 `CREDENTIAL_REQUIRED` | ✓ |
| missing / bad-scheme header | 401 `unauthorized` | ✓ |
| `resolvePrincipal` throws | 503, principal unset | ✓ |
| `resolvePrincipal` → null | 401 `Invalid API key` | ✓ |

The default-owner collapse is reachable ONLY when `requireCredential=false`. `parseRequireCredentialEnv` is
strict (`'false'`/`'0'`/`'yes'` never enable; `'1'`/`'true'` always do). The `CREDENTIAL_REQUIRED` 401 is
distinguishable from the invalid-token 401 (distinct `code` vs `error` body). No info leak.

## Findings (all LOW/INFO)

| Sev | Finding | Disposition |
|---|---|---|
| LOW (test) | EC-2 lacked the missing-header negative half under single-key mode | **FIXED** — asserts missing header → 401 `unauthorized` (not CREDENTIAL_REQUIRED), proving the gate is scoped to the no-config branch. |
| LOW (security) | contradictory config (`REQUIRE_CREDENTIAL=true` **and** `THEORAG_API_KEY` set) → single-key collapse to the default workspace | Accepted / carry-forward — NOT an unauthenticated collapse (still requires a valid key); matches theo-memory exactly; a boot-time WARN belongs at the `app.ts` composition root (out of M13's diff). |
| LOW (wiring) | no dedicated runtime signal for the fail-closed 401 (a misconfig floods generic 401s) | Accepted / carry-forward — the plan declared runtime-metric `(none — single-threaded)`; the observability middleware already records the 401 + status; a dedicated counter/log at the gate is a small future hardening (would need a logger injected into `bearerAuth`). |
| LOW (parsimony) | the new 401 uses `{code}` while sibling 401s use `{error}` (two envelopes) | Deliberate — matches theo-memory verbatim (Rule 9) and the test asserts the two shapes differ (operator-vs-client signal). A future slice may converge the whole middleware onto one envelope. |
| INFO | `getPrincipal` default is belt-and-suspenders (safe: every non-exempt route is under `/v1/*` + bearerAuth); the flag is a no-op in the pool-present deployment (expected — it targets the no-pool-no-apiKey misconfig); theo-rag's required `resolvePrincipal` structurally removes theo-memory's verify-only fallback hole. | Noted. |

## Coverage Matrix — 4/4 DoD items delivered

Cross-validation agent mapped each ROADMAP M13 DoD item to code + a passing test; existing suites unbroken
(unit 381, contract 365 — the dev-default path intact when require is OFF, explicitly asserted); M11
router-completeness still 8/8; no `as any`/`@ts-ignore`. Zero new runtime dependency (Rule 9:
`parseRequireCredentialEnv` copied verbatim from theo-memory).

## Gates (final)

- `pnpm --filter @usetheo/rag-api test` — **PASS** (738; 23 in auth.test.ts, +9 M13)
- `pnpm --filter @usetheo/rag test` — **PASS**
- `pnpm -r typecheck` — **PASS** · `pnpm -r lint` — **0 errors**
- `run_validation.py edge-fail-closed` — **exit 0** (code_quality PASS, 0 hard caps)
- git: commits on `develop`, none on `main`, no Co-Authored-By, no secrets.

## Verdict

**READY_TO_MERGE** — the adversarial fail-closed enumeration found no path that collapses to a privileged
default under `REQUIRE_CREDENTIAL`; invariant #5 is closed. All four agents CLEAN; the one actionable LOW
(a missing-header negative half) was fixed in-cycle; the remaining LOWs are deliberate (envelope, matches
reference) or out-of-diff carry-forwards (app.ts WARN, gate metric). This is the last theo-rag data-plane
invariant — the integration now crosses to theo-cloud (M14 broker). Ready for `/release`.
