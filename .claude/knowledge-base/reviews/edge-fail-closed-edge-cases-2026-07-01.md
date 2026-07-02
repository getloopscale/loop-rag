# Discover Edge Case Review — edge-fail-closed (M13)

Date: 2026-07-01
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/edge-fail-closed-plan.md
Research questions analyzed: 6
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: `parseRequireCredentialEnv` must be STRICT (`true`/`1` only) — never a loose truthy check
- **Affected question:** Q1
- **Family:** Format / Interpretation
- **Scenario:** A naive `Boolean(env)` or `env !== 'false'` check would enable fail-closed mode on ANY non-empty value — including the string `"false"`, `"0"`, `"no"`, `"off"` — OR, worse, a loose parse could FAIL to enable it when the operator sets `"1"`. Enabling on `"false"` is a confusing footgun; failing to enable on `"1"` is a silent security gap (multi-tenant deployment stays in default-collapse mode). The parse must be EXACTLY `raw.trim().toLowerCase() ∈ {'true','1'}` (copy theo-memory verbatim), everything else (incl. unset/empty/whitespace/`yes`/`on`/`2`) → false.
- **Impact:** Either a confusing enable-on-"false" OR a silent failure to fail-closed (invariant #5 not actually enforced despite the operator setting the flag).
- **Suggested fix:** Q1's answer copies theo-memory's `parseRequireCredentialEnv` verbatim; the test asserts the full truth table incl. `"false"`/`"0"`/`"yes"`/`"2"`/``/undefined → false, `"true"`/`"1"`/`"TRUE"`/`" 1 "` → true.

## SHOULD TEST

### EC-2: exempt paths (healthz / openapi.json) MUST stay reachable under `REQUIRE_CREDENTIAL`
- **Affected question:** Q2, Q4
- **Suggested test:** the `AUTH_EXEMPT_PATHS` check is the FIRST thing in `bearerAuth`, before the credential gate — so `/v1/healthz` and `/v1/openapi.json` must still return 200 even when `requireCredential=true` and no credential is sent. Test: `GET /v1/healthz` under require → 200 (a fail-closed mode that locks out the liveness probe would break orchestration).

### EC-3: the gate must fire on the NO-CREDENTIAL-CONFIG path, not on a present-but-invalid token
- **Affected question:** Q2, Q4
- **Suggested test:** the collapse branch is `verifier===undefined && apiKey===undefined` (no auth configured). The gate turns THAT into 401 `CREDENTIAL_REQUIRED`. A present-but-invalid token already 401s via the `principal===null` path (`invalid_api_key`), and a verifier throwing already 503s — those paths are UNCHANGED. Test all three under require: no-config → 401 `CREDENTIAL_REQUIRED`; bad token → 401 `unauthorized`/`invalid api key`; throwing verifier → 503. Distinguish the two 401 bodies so a regression that merges them is caught.

## DOCUMENT

### EC-4: theo-rag has no verify-only verifier path (interface requires `resolvePrincipal`)
- **Accepted risk / note:** theo-memory's `resolvePrincipalFrom` has a `verify`-only fallback (a migration-window verifier without `resolvePrincipal`) that it rejects under `requireCredential`. theo-rag's `AuthVerifier` interface makes `resolvePrincipal` REQUIRED (`auth-verifier.ts:53`), so there is NO verify-only path to gate — the DoD's "verify-only+require→401" maps to "a verifier whose `resolvePrincipal` returns null → 401", which the existing `principal===null` path already handles. Record this so the implementer does not add a dead verify-only branch (YAGNI). Also: `requireCredential` should be read from env at middleware CONSTRUCTION time (hoisted, like theo-memory) with an `opts.requireCredential` override for deterministic tests (env set after construction would not take effect).

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 1 (EC-1) | 0 | 0 |
| Q2 | 2 | 0 | 2 (EC-2,3) | 1 (EC-4) |
| Q4 | 2 | 0 | 2 (EC-2,3) | 0 |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 1 MUST FIX (EC-1: strict `true`/`1`-only parse, copy verbatim). EC-2/EC-3 fold into the Q4 test matrix; EC-4 documented (no verify-only branch; hoist env at construction + opts override). Plan otherwise sound (4/4 corners, 6 ≤ 15; reference verified: theo-memory `middleware.ts` exists to copy).
