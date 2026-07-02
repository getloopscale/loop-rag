# Discovery Plan: Fail-closed multi-tenant mode (`THEORAG_REQUIRE_CREDENTIAL`) — M13 (edge-integration)

> **Version 1.1** (2026-07-01) — absorbed `/discover-edge-cases`: EC-1 MUST FIX — `parseRequireCredentialEnv`
> is STRICT (`true`/`1` only, copy verbatim), never a loose truthy check. EC-2/EC-3 fold into Q4 (exempt
> paths stay 200 under require; the gate fires on no-config, not present-but-invalid — the 401/503 paths
> unchanged). EC-4 doc'd (no verify-only branch; hoist env at construction + opts override).
>
> **Version 1.0** (2026-07-01) — Investigate theo-memory's fail-closed multi-tenant mode
> (`middleware.ts:116,125,147` — `requireCredential`, `parseRequireCredentialEnv`, the no-credential
> 401-not-default gate), map it to theo-rag's `bearerAuth` (which today collapses to a privileged default
> owner Principal when no verifier + no API key is configured), and decide the minimal correct change so
> `THEORAG_REQUIRE_CREDENTIAL=true` makes every unresolvable/missing-credential path return 401 (never a
> default Principal) — invariant #5.

**Slug:** `edge-fail-closed`
**Owner:** paulohenriquevn
**Created:** 2026-07-01
**Time budget:** 1h (theo-memory requireCredential 0.3h; theo-rag bearerAuth paths 0.4h; env wiring 0.3h)

## Context

ROADMAP-edge-integration.md § M13 (deps M10, merged) is the last theo-rag data-plane invariant before the
integration crosses to theo-cloud (M14 broker). theo-rag's `bearerAuth`
(`packages/api/src/server/middleware/auth.ts`) today has THREE terminal outcomes: (a) when no verifier +
no `THEORAG_API_KEY` → it **collapses to a default owner Principal** (dev/alpha single-tenant mode); (b)
a bad/absent token → 401; (c) a verifier that throws → 503. In multi-tenant (Model B) mode the (a)
collapse is a privileged default that violates invariant #5 (a missing credential must be 401, never a
privileged default). M13 adds `THEORAG_REQUIRE_CREDENTIAL` (net-new env — does not exist yet): truthy →
the (a) path becomes 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer`; (b)/(c) unchanged. Reference:
theo-memory `middleware.ts` (`requireCredential` + `parseRequireCredentialEnv`, EC-4). Boundaries:
`.claude/rules/architecture.md` (auth API-layer), `.claude/rules/error-handling.md` (fail-closed, typed
401/503), `.claude/rules/testing.md` (the fail-closed matrix needs negative-case tests).

## Objective

Let M13's `/to-plan` decide, with cited reference shapes: (a) `parseRequireCredentialEnv` (only `true`/`1`
case-insensitive enable it); (b) exactly WHICH `bearerAuth` path is the privileged-default collapse and how
to gate it (401 not default); (c) how `requireCredential` flows from the env into `bearerAuth` (opts param
+ env default, wired at `app.ts`); (d) that the 503-on-throw + 401-on-null paths already satisfy the DoD
and need no change; (e) the fail-closed test matrix.

- [ ] All research questions answered with citations
- [ ] Cross-cutting comparison (theo-memory verify-only fallback vs theo-rag's always-resolvePrincipal interface)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `theo-memory` (sibling reference) | `packages/api/src/server/auth/middleware.ts` (`requireCredential`, `parseRequireCredentialEnv`, no-credential gate) | The fail-closed mode theo-rag copies |
| (in-repo) theo-rag | `packages/api/src/server/middleware/auth.ts` (`bearerAuth` + the dev-default collapse + 503/401 paths), `app.ts` (bearerAuth wiring), `bearer-verifier.ts` (readApiKey) | The exact integration point M13 changes |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| OIDC / JWT verifiers | Not in theo-rag; theo-memory's OIDC path is out of scope |
| theo-cloud broker / ForwardAuth | M14 (sibling repo) |
| Changing the default (auth-disabled) single-tenant behavior when `REQUIRE_CREDENTIAL` is unset | Backward compat — the collapse stays for single-tenant dev |
| Any project NOT theo-memory or in-repo | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions
**Decision:** theo-memory requireCredential 0.3h; theo-rag bearerAuth paths 0.4h; env wiring 0.3h.
**Stop condition — per question:** reference path unreadable after 2 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Copy theo-memory's `parseRequireCredentialEnv` + gate shape (Rule 9)
**Decision:** copy `parseRequireCredentialEnv` verbatim (`THEMEMORY_`→`THEORAG_`) + the 401-`CREDENTIAL_REQUIRED`-not-default gate; do NOT re-derive the env parsing or the fail-closed semantics.
**Rationale:** production-validated (#77); re-deriving invites drift. The only delta is the env name + gating theo-rag's specific dev-default path.
**Alternatives considered:** a generic feature-flag system (rejected — YAGNI, one flag); making auth always-required (rejected — breaks single-tenant dev backward compat).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is theo-memory's `parseRequireCredentialEnv` + the no-credential 401 gate, mapped to `THEORAG_`? | techniques | `theo-memory` | Read `middleware.ts:116-165` | Capture `parseRequireCredentialEnv` (true/1 only) + the `requireCredential` → 401 `CREDENTIAL_REQUIRED` + `WWW-Authenticate: Bearer` gate | The parse fn + gate, verbatim-with-rename, with citation |
| Q2 | Which theo-rag `bearerAuth` path is the privileged-default collapse, and how is it gated? | techniques | in-repo | Read `middleware/auth.ts` bearerAuth (the `verifier===undefined && apiKey===undefined` branch that sets a default owner Principal) | Decide: add `requireCredential` (opts + env default); when true, that branch returns 401 `CREDENTIAL_REQUIRED` instead of the default Principal; the 401-on-null + 503-on-throw paths are UNCHANGED (already fail-closed) | The exact branch + the gate insertion, with citation |
| Q3 | How does `requireCredential` flow from env into `bearerAuth`, and where is it wired? | techniques | in-repo | Read `app.ts` bearerAuth call + `bearer-verifier.ts` readApiKey | Decide: `bearerAuth(verifier?, opts?: {requireCredential?})`; default `requireCredential = parseRequireCredentialEnv(process.env['THEORAG_REQUIRE_CREDENTIAL'])`; `app.ts` unchanged (env-driven) | The signature + env default + wiring, with citation |
| Q4 | How is the fail-closed matrix tested (no-verifier+require→401; unresolvable→401; throw→503; env parse)? | tests | in-repo, `theo-memory` | Read theo-memory fail-closed tests + theo-rag `middleware/auth.test.ts` (the existing 503 test) | Test set: `bearerAuth(undefined,{requireCredential:true})` + no apiKey → 401 CREDENTIAL_REQUIRED + WWW-Authenticate; a verifier resolving null + require → 401; a verifier throwing → 503; `parseRequireCredentialEnv` truth table (`true`/`1`/`TRUE`→true; `false`/``/`yes`/undefined→false); the dev-default path is UNREACHABLE under require | The test plan, with citations |
| Q5 | New dependencies? (expected: none) | deps | in-repo | Read imports | Confirm zero new deps (env read + a branch) | deps-audit seed: zero new dep |
| Q6 | Is any new tooling / migration needed? (expected: none — env var only) | tools | in-repo | Read app.ts wiring + env docs | Confirm no migration, no new tooling; env var documented in CHANGELOG | the env-only wiring, with citation |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — techniques 3 (parse fn, the gated branch, env wiring), tests 1, deps 1, tools 1. Question count: 6 (≤ 15, ≤ 3 per corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | the cited file exists + is readable | Mark Qx BLOCKED, continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry) |
| Q2 specifically | the EXACT collapse branch is identified (not a guess) | Re-iterate Q2 until the branch is pinned |
| Before promising complete | all 4 corners populated + the gate insertion point identified | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR BLOCKED with reason
- [ ] Every citation resolves (theo-memory sibling paths or in-repo)
- [ ] Blueprint has: parse fn, the gated branch, env wiring, the fail-closed test matrix
- [ ] ≥ 1 ADR (expected: copy-theo-memory; env-driven default; 503/401 paths unchanged)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated `knowledge-base/references/` citations, ≥ 1 ADR.
