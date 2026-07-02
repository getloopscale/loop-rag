---
slug: edge-fail-closed
milestone_id: M13
roadmap: ROADMAP-edge-integration.md
created_at: 2026-07-01
goal: Add LOOPKNOWLEDGE_REQUIRE_CREDENTIAL fail-closed multi-tenant mode so a no-credential-configured bearerAuth returns 401 CREDENTIAL_REQUIRED (never the privileged default owner Principal), with strict true/1 env parsing and the existing 401/503 paths unchanged — verified by a green fail-closed matrix and pnpm -r test/typecheck/lint.
---

# Plan: Fail-closed multi-tenant mode (`LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`) — M13 (edge-integration)

> **v1.1** (2026-07-01) — absorbed `/edge-case-plan` (no MUST FIX): EC-1 SHOULD-TEST — an explicit
> `opts.requireCredential: false` overrides a truthy env (`??` precedence, not `||`); EC-2 SHOULD-TEST — the
> gate fires ONLY on the no-config branch, never the present-`LOOPKNOWLEDGE_API_KEY` single-key path. EC-3 doc'd
> (`requireCredential` hoisted; `apiKey` stays per-request). See
> `.claude/knowledge-base/reviews/edge-fail-closed-plan-edge-cases-2026-07-01.md`.
>
> **v1.0** (2026-07-01) — from blueprint `.claude/knowledge-base/discoveries/blueprints/edge-fail-closed-blueprint.md` (SHIPPABLE 100).

## Goal

Add `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` fail-closed multi-tenant mode: when truthy (strict `true`/`1`), a
`bearerAuth` with no verifier and no `LOOPKNOWLEDGE_API_KEY` returns 401 `CREDENTIAL_REQUIRED` +
`WWW-Authenticate: Bearer` instead of collapsing to the privileged default owner Principal (invariant #5);
the existing present-but-invalid→401 and verifier-throws→503 paths stay unchanged — verified by a green
fail-closed matrix (parse truth table + no-config→401 + invalid→401 + throw→503 + exempt→200 + backward
compat) and `pnpm -r test`/`typecheck`/`lint`.

## Context

ROADMAP-edge-integration.md § M13 (deps M10, merged) closes the last looprag data-plane invariant (#5)
before the integration crosses to loop-console (M14 broker). The DISCOVER cycle produced
`.claude/knowledge-base/discoveries/blueprints/edge-fail-closed-blueprint.md` (SHIPPABLE 100), which
resolved: copy loopmem `parseRequireCredentialEnv` (`middleware.ts:125-129`, Rule 9, strict `true`/`1`);
gate ONLY the no-credential-config collapse branch (`middleware/auth.ts:140-152`) → 401
`CREDENTIAL_REQUIRED`; leave the 401-on-null + 503-on-throw paths unchanged (already fail-closed); no
verify-only branch (looprag's `AuthVerifier` requires `resolvePrincipal`); env-driven default hoisted at
construction with an `opts` override for tests. This plan implements the blueprint's 6 Recommendations.
Decisions resolved upstream (blueprint ADRs D1–D3).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/api/src/server/middleware/auth.ts` | ~190 | Add `parseRequireCredentialEnv` + `opts.requireCredential` to `bearerAuth` + gate the collapse branch |
| `packages/api/src/server/middleware/auth.test.ts` | ~135 | Fail-closed matrix (parse truth table + gated paths) |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Parse fn to copy | `loopmem/packages/api/src/server/auth/middleware.ts:125-129` | `parseRequireCredentialEnv` (strict true/1) |
| No-credential gate to copy | `loopmem/packages/api/src/server/auth/middleware.ts:113-119` | 401 `CREDENTIAL_REQUIRED` + WWW-Authenticate |
| The collapse branch to gate | `packages/api/src/server/middleware/auth.ts:140-152` | the `verifier===undefined && apiKey===undefined` default-owner set |
| The unchanged 401/503 paths | `packages/api/src/server/middleware/auth.ts:171-183` | already fail-closed |

### Current callers / dependents — verified

- `bearerAuth` is mounted once at `app.ts:420` (`app.use('/v1/*', bearerAuth(authVerifier))`). The env-driven default means `app.ts` needs NO change.
- `bearerAuth` is also constructed in tests (`auth.test.ts`, integration `_helpers/auth.ts`) — the new `opts` param is optional, so existing call sites are unaffected.
- `AUTH_EXEMPT_PATHS` (`middleware/auth.ts:22`) is checked first in `bearerAuth`, so exempt paths bypass the gate.

### Domain glossary

| Term | Definition |
|---|---|
| `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` | Env flag; strict `true`/`1` (case-insensitive, trimmed) enables fail-closed multi-tenant mode. |
| fail-closed collapse gate | Under require, the no-credential-config branch returns 401 instead of the default owner Principal. |
| dev-default collapse | The legacy single-tenant path: no verifier + no API key → default owner Principal (stays when require is off). |

### Architecture boundaries affected

- `bearerAuth` is API-layer auth middleware (`.claude/rules/architecture.md`). The change is a pure env-gated branch — no new I/O, no layer inversion. Typed 401/503 per `.claude/rules/error-handling.md`.

## Prior Art & Related Work

- Internal blueprint `.claude/knowledge-base/discoveries/blueprints/edge-fail-closed-blueprint.md` (design source; 4 corners + 3 ADRs).
- Reference: loopmem `middleware.ts` `parseRequireCredentialEnv` + no-credential gate (`:113-129`) — copied (Rule 9).
- In-repo precedent: the existing 503-on-throw fail-closed test (`auth.test.ts:71-85`) is the exact pattern the new fail-closed matrix extends; M10's dev-default (with scopes) is the branch being gated.

## ADRs

### D1 — Copy loopmem's `parseRequireCredentialEnv` verbatim (strict true/1 only)

**Decision:** copy the parse fn (`THEMEMORY_`→`LOOPKNOWLEDGE_`); STRICT `raw.trim().toLowerCase() ∈ {'true','1'}`.

**Rationale:** production-validated (#77); a loose truthy check would enable on `'false'` OR fail to enable on `'1'` (EC-1). Re-deriving invites drift (Rule 9).

**Alternatives considered:** a generic feature-flag system (rejected — YAGNI, one flag); `Boolean(env)` (rejected — enables on `'false'`, a security footgun).

### D2 — Gate ONLY the no-credential-config collapse; 401/503 paths unchanged; no verify-only branch

**Decision:** under `requireCredential`, the `verifier===undefined && apiKey===undefined` branch returns 401 `CREDENTIAL_REQUIRED`; the `principal===null`→401 and throw→503 paths are untouched; no verify-only branch is added.

**Rationale:** the collapse is the ONLY privileged-default path (invariant #5); the other two are already fail-closed. looprag's `AuthVerifier` interface requires `resolvePrincipal` (no verify-only path), so a verify-only rejection would be dead code (YAGNI, EC-4).

**Alternatives considered:** gate all paths (rejected — the others already 401/503); add a verify-only rejection (rejected — no such path exists).

### D3 — Env-driven default, hoisted at construction, with an `opts` override for tests

**Decision:** `bearerAuth(verifier?, opts?: { requireCredential? })` reads `parseRequireCredentialEnv(process.env['LOOPKNOWLEDGE_REQUIRE_CREDENTIAL'])` at construction unless `opts.requireCredential` is given; `app.ts` unchanged.

**Rationale:** hoisting (loopmem pattern) avoids a per-request env read; the `opts` seam makes tests deterministic (env set after `app.use(bearerAuth())` would not take effect, EC-4).

**Alternatives considered:** per-request env read (rejected — perf + non-hoisted); a required constructor arg (rejected — breaks existing `bearerAuth(verifier)` call sites).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| (none) | — | — | An env read + a pure parse fn + one branch in existing `bearerAuth`. No lib. | Zero new runtime dependency. |

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `hono` | (existing) | npm | the `MiddlewareHandler` the gate lives in |

## Dependency Graph

```
Phase 1 (parseRequireCredentialEnv + opts + gate the collapse branch + tests) ──┐ (single cohesive change)
        ↓                                                                        │
Phase 2 (Integration Validation) ────────────────────────────────────────────────┘ (needs P1)
```

M13 is a single focused change; there is no cross-phase dependency beyond validation.

## Phase 1 — `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` fail-closed gate

### T1.1 — Add `parseRequireCredentialEnv` + `opts.requireCredential` + gate the collapse branch

#### Why this step
The no-credential-config collapse is the one path that grants a privileged default without a credential; gating it (401 under require) closes invariant #5 for multi-tenant mode. Reasoning: copying loopmem's strict parse (Rule 9) avoids a loose-truthy footgun; hoisting the env read at construction keeps it perf-neutral and the `opts` seam keeps tests deterministic.

#### Files to edit
- `packages/api/src/server/middleware/auth.ts`; `packages/api/src/server/middleware/auth.test.ts`.

#### Deep file dependency analysis
Add `export function parseRequireCredentialEnv(raw: string | undefined): boolean` (strict `true`/`1`). Change `bearerAuth(verifier?: AuthVerifier)` → `bearerAuth(verifier?: AuthVerifier, opts: { requireCredential?: boolean } = {})`; `const requireCredential = opts.requireCredential ?? parseRequireCredentialEnv(process.env['LOOPKNOWLEDGE_REQUIRE_CREDENTIAL'])` at construction. In the `verifier===undefined && apiKey===undefined` branch (`:140-152`): `if (requireCredential) { c.header('WWW-Authenticate','Bearer'); return c.json({ code:'CREDENTIAL_REQUIRED', message:'A credential is required (multi-tenant mode).' }, 401); }` before the existing default-Principal set. The `principal===null`→401 and throw→503 paths are UNCHANGED. `app.ts` unchanged.

#### TDD
RED (parse): `parse_true_and_1_and_TRUE_and_padded_1_enable`; `parse_false_0_yes_on_2_empty_whitespace_undefined_disable` (strict). RED (gate): `no_credential_config_under_require_401_credential_required` (+ `WWW-Authenticate: Bearer`, body `code:CREDENTIAL_REQUIRED`); `invalid_token_under_require_still_401_invalid_key` (different body); `verifier_throws_under_require_503` (unchanged); `exempt_healthz_under_require_200`; `no_config_without_require_resolves_dev_default_owner` (backward compat); `explicit_opts_false_overrides_truthy_env` (EC-1 — `??` precedence: `{requireCredential:false}` + env `'true'` → dev-default 200, not 401); `single_key_mode_plus_require_valid_token_200` (EC-2 — the gate does not fire on the present-apiKey path). GREEN: add the parse fn + opts + gate. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — a per-request middleware branch reading a hoisted boolean.

#### Acceptance criteria
- `parseRequireCredentialEnv('true'|'1'|'TRUE'|' 1 ')===true`; `('false'|'0'|'yes'|'on'|'2'|''|'  '|undefined)===false`. Under `requireCredential`: no-config → 401 with `code:'CREDENTIAL_REQUIRED'` + `WWW-Authenticate: Bearer`; a `null`-resolving verifier → 401 `unauthorized`; a throwing verifier → 503; `GET /v1/healthz` → 200. With `requireCredential=false`: no-config → the dev-default owner Principal resolves (200).

#### DoD
`pnpm --filter looprag-api test` green for auth middleware; typecheck Done; lint 0.

## Phase 2 — Integration Validation

### T2.1 — Full-chain gates

#### Why this step
Prove the gate compiles, the matrix passes, and no existing suite regressed (the dev-default path must still work when require is off — every contract/integration test relies on it). Reasoning: a change to the auth entry point can accidentally 401 the whole suite; the full run + the backward-compat test catch it.

#### Files to edit
- (none new) — runs `pnpm -r test`/`typecheck`/`lint`.

#### Failure-scenarios chaos pass
(none — no NEW external I/O touched.) M13 adds an env-gated branch in the existing middleware; the only new outcomes are a deterministic 401 (covered by the matrix). The verifier-throw→503 path (real external-I/O failure) is unchanged and already tested.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- `pnpm -r test` + `typecheck` + `lint` green; existing contract/integration suites still pass (dev-default unbroken when require off); `/deps-audit` PASS (0 new dep); CHANGELOG updated; `run_validation.py` exit 0; `/code-quality` ∉ {FAIL_HARD, INVALID}.

#### DoD
Full chain green; CHANGELOG `[Unreleased]` has the M13 entry.

## Coverage Matrix

| DoD item (ROADMAP M13) | Task(s) |
|---|---|
| `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL` (truthy=`true`/`1`) → missing credential = 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer` | T1.1 |
| Auth-backend unavailable → 503, never a default Principal; the dev default path UNREACHABLE when required (asserted) | T1.1 |
| Fail-closed matrix: no-verifier+require→401; verify-only+require→401 (maps to null-resolve→401, EC-4); env parsing (`true`/`1` only) | T1.1 |
| `pnpm -r test`/typecheck/lint green; CHANGELOG; `/review` READY_TO_MERGE | T2.1 |

**Coverage: 4/4 DoD items mapped (100%).**

## Failure scenarios

(none — no NEW external I/O touched.) M13 adds an env-gated branch to the existing `bearerAuth`. The only
new runtime outcome is a deterministic 401 `CREDENTIAL_REQUIRED` (covered by the matrix). The
verifier-throws→503 path — the one real external-I/O failure mode — is UNCHANGED and already covered by the
pre-existing test (`auth.test.ts:71-85`), re-asserted under `requireCredential` in T1.1.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A path collapsing to the dev default under `REQUIRE_CREDENTIAL` (invariant #5 breach) | HIGH | the gate returns 401 on the ONLY collapse branch; T1.1 asserts no-config→401 (not 200) AND that a null-resolve/throw also never yield a default | paulohenriquevn |
| Loose env parse enabling on `'false'` or failing to enable on `'1'` | MEDIUM | strict `true`/`1`-only parse (D1) + a full truth-table test (EC-1) | paulohenriquevn |
| The change 401s the whole existing suite (dev-default broken when require off) | MEDIUM | `requireCredential` defaults OFF; T1.1 backward-compat test + T2.1 full-suite run assert the dev-default still resolves | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time: the strict parse (D1), the single gated branch with the
401/503 paths unchanged (D2), and the env-driven-hoisted wiring (D3) are locked by the blueprint. The
deferred items — the broker (M14) — are named milestones, not open questions.)

## Global Definition of Done

Per `.claude/rules/testing.md` + `.claude/rules/architecture.md` + `.claude/rules/error-handling.md` +
ROADMAP M13 DoD: all 4 Coverage-Matrix items delivered; `pnpm -r test`/`typecheck`/`lint` green;
`/deps-audit` PASS (0 new dep); CHANGELOG updated; the parse truth table + the fail-closed matrix green;
`/code-quality` ∉ {FAIL_HARD, INVALID}; `/review` = READY_TO_MERGE. File-size budget 500 LoC per file.

## Final Phase: Integration Validation

T2.1 is the integration gate — the plan is NOT complete until `pnpm -r test`/`typecheck`/`lint` pass and
the existing suites still green (proving the dev-default path is unbroken when require is off). A regression
that 401s legitimate dev-mode requests means the gate leaked outside the collapse branch.
