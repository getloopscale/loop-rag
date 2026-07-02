# Discovery Plan: Per-verb scope enforcement on every data route (CWE-441 data half) — M11 (edge-integration)

> **Version 1.1** (2026-07-01) — absorbed `/discover-edge-cases`: EC-1 MUST FIX — verb by SEMANTICS,
> not HTTP method (retrievals/answers/answers-stream are POST but map to `rag:read`); EC-2 MUST FIX —
> the completeness test skips wildcard/`ALL` `app.routes` entries (global `/v1/*` middleware) and uses an
> explicit allowlist {healthz, openapi.json} ∪ role-gated {members, api_keys, analytics}. EC-3/EC-4 fold
> into Q4 (webhook_endpoints guard ADDED not allowlisted; marker positive+negative control). EC-5 doc'd.
>
> **Version 1.0** (2026-07-01) — Investigate how theo-memory (Model-B reference) mounts
> `requireScopeOnPrincipal` per data verb (`middleware.ts:80-97`), enumerate theo-rag's ACTUAL
> route-registration surface (routes live INSIDE `registerXRoutes(app, …)` handler modules, NOT in
> `app.ts` — unlike theo-memory), and design the **router-completeness test** (a theo-rag original —
> theo-memory has no `app.routes`-enumerating test) so M11's `/to-plan` can gate all 12 data
> registrations per verb + prove completeness, with zero ambiguity.

**Slug:** `edge-perverb-enforcement`
**Owner:** paulohenriquevn
**Created:** 2026-07-01
**Time budget:** 1.25h (theo-memory requireScope 0.4h; theo-rag route surface enumeration 0.5h; completeness-test technique 0.35h)

## Context

ROADMAP-edge-integration.md § M11 (deps M10, now merged) is the **application half of CWE-441**: mount
`requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on EVERY data route so a credential can
only do what its scope allows, and PROVE completeness with a router-enumerating test. M10 already
shipped the model (`scopeSatisfies`, `Principal.scopes`, `RAG_DATA_SCOPES`); M11 consumes it. The
reference is theo-memory `auth/middleware.ts:80-97` (`requireScopeOnPrincipal`, 403 `INSUFFICIENT_SCOPE`),
copied (Rule 9, prefix `memory:`→`rag:`). Key structural delta: theo-rag mounts routes INSIDE
per-handler `registerXRoutes(app, …)` functions (verified: `collections.ts:154`, `webhooks.ts:80` — the
latter has ZERO authz today, a real open hole M11 closes), whereas theo-memory mounts them flat in
`app.ts`. So the guard is applied inline per route inside each register function, exactly mirroring the
existing `requireRole('admin')` precedent (`analytics.ts:65`, `api-keys.ts:56`). Boundaries:
`.claude/rules/architecture.md` (auth is API-layer), `.claude/rules/testing.md` (the scope×verb matrix +
completeness invariants need tests).

## Objective

Let M11's `/to-plan` decide, with cited reference shapes: (a) the `requireScopeOnPrincipal` middleware
shape + error body; (b) the EXACT per-route verb assignment across ALL 12 data registrations (every
`app.get/post/patch/put/delete` in the register functions → read/write/delete), incl. the special cases
(`PUT /v1/documents/:id/file` → write; answers-stream → read; webhook_endpoints per verb); (c) the
guard-composition rule (admin surfaces `/v1/members`, `/v1/api_keys`, `/v1/analytics` STAY
`requireRole('admin')`, NOT downgraded); (d) the **router-completeness test** technique — how to
enumerate `app.routes` and FAIL if any `/v1/*` route lacks a scope guard or a role-gate allowlist entry.

- [ ] All research questions answered with citations
- [ ] Cross-cutting comparison (theo-memory flat mount vs theo-rag register-function mount)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `theo-memory` (sibling reference) | `packages/api/src/server/auth/middleware.ts` (`requireScopeOnPrincipal`), `app.ts` (mount pattern) | The per-verb enforcement theo-rag copies |
| (in-repo) theo-rag | `packages/api/src/server/middleware/auth.ts` (`requireRole` precedent), all 12 `handlers/*.ts` register functions, `app.ts` (registration order) | The exact routes M11 gates + the completeness-test seam |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| `POST /v1/admin/keys` mint + anti-escalation | M12 |
| `THEORAG_REQUIRE_CREDENTIAL` fail-closed hardening | M13 |
| theo-cloud broker / edge wiring / MCP proxy | M14–M16 (sibling repos) |
| Any project NOT theo-memory or in-repo | Cross-Project Rule |
| Downgrading `/v1/analytics` to `rag:read` | Explicitly forbidden by the DoD (stays `requireRole('admin')`) |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** theo-memory requireScope 0.4h; theo-rag route enumeration 0.5h; completeness-test technique 0.35h.

**Stop condition — per question:** reference path unreadable after 2 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Copy theo-memory `requireScopeOnPrincipal` verbatim (Rule 9); the completeness test is theo-rag-original

**Decision:** `requireScopeOnPrincipal` is copied with `memory:`→`rag:`; the router-completeness test is designed fresh (theo-memory has none), using a self-identifying guard marker on the returned middleware + an explicit role-gate/exempt allowlist.

**Rationale:** the middleware is production-validated (#77); the completeness test is a theo-rag-specific safeguard demanded by the DoD because theo-rag's routes are spread across 12 register functions where a newly-added ungated route is easy to miss.

**Alternatives considered:** request-probe every route with a no-scope Principal (rejected — slow, and enumerating routes to probe still needs the same reflection); count handlers per path ≥2 heuristic (rejected — brittle, false-negatives when a route legitimately has other middleware).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is theo-memory's exact `requireScopeOnPrincipal` shape + 403 error body, and how does it map to `rag:`? | techniques | `theo-memory` | Read `auth/middleware.ts:80-97` | Capture the middleware signature + `INSUFFICIENT_SCOPE {required, actual}` body; swap `memory:`→`rag:` | The `requireScopeOnPrincipal` proposal, verbatim-with-prefix, with citation |
| Q2 | What are ALL theo-rag data routes across the 12 register functions, and the correct verb (read/write/delete) for each? | techniques | in-repo | Read every `handlers/*.ts` register function's `app.get/post/patch/put/delete` | Enumerate every data route → assign read (GET/retrievals/answers/stream), write (POST/PATCH/PUT incl. `PUT /file`), delete (DELETE); flag webhook_endpoints (currently ungated) + the 3 admin surfaces that STAY requireRole | The full route→verb table, with citations |
| Q3 | How is the router-completeness test built (enumerate `app.routes`, detect a guard, allowlist role/exempt)? | techniques | in-repo, `theo-memory` | Read Hono `app.routes` shape via `createApp`; check theo-memory for any enumeration test | Decide: mark the guard middleware with a detectable property; test enumerates `app.routes`, groups by (method,path), asserts each `/v1/*` non-allowlisted route carries the marker; allowlist = {healthz, openapi.json} ∪ role-gated {members, api_keys, analytics} | The completeness-test technique + guard-marker design, with citation |
| Q4 | How is per-verb enforcement unit/contract-tested (scope×verb matrix + completeness)? | tests | in-repo, `theo-memory` | Read theo-memory scope tests + theo-rag contract test shape (`api-keys.contract.test.ts`) | Test set: read→403 on write/delete; write→200 write/403 delete; platform-admin→403 all data verbs; member-role key→403 every admin surface; completeness enumerates routes | The test plan, with citations |
| Q5 | Are there new dependencies? (expected: none — reuse Hono middleware + M10 scopeSatisfies) | deps | in-repo | Read `middleware/auth.ts` imports | Confirm zero new deps | deps-audit seed: zero new dep |
| Q6 | How does the new completeness test get discovered/run by the suite (vitest), and does `app.routes` need any test-only export? | tools | in-repo | Read vitest config + how contract tests import `createApp` | Confirm the test imports `createApp()` and reads `app.routes` (public Hono field); no new tooling | the test-wiring step, with citation |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — techniques 3 (middleware shape, route→verb map, completeness-test technique), tests 1, deps 1, tools 1. Question count: 6 (≤ 15, ≤ 3 per corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | the cited file exists + is readable | Mark Qx BLOCKED, continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry) |
| Q2 specifically | EVERY register function enumerated (all 12) — none missed | Re-iterate Q2 until the full route table is complete |
| Q3 specifically | the guard-detection mechanism is deterministic (no brittle heuristic) | Re-iterate Q3 to record the marker-based approach |
| Before promising complete | all 4 corners populated + the full route→verb table present | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR BLOCKED with reason
- [ ] Every citation resolves (theo-memory sibling paths or in-repo)
- [ ] Blueprint has: `requireScopeOnPrincipal` shape, the complete route→verb table (all 12 registrations), the guard-composition rule, the completeness-test technique, the test plan
- [ ] ≥ 1 ADR (expected: copy-theo-memory middleware; completeness-test-is-original; no-downgrade-analytics)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated `knowledge-base/references/` citations, ≥ 1 ADR.
